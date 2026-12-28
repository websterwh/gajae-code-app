package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class CodeFenceSegment(
  val isCode: Boolean,
  val language: String?,
  val content: String,
)

/**
 * Splits Markdown into plain-text segments and fenced code blocks, preserving
 * the optional language tag on opening fences.
 */
internal fun splitCodeFencesWithLanguage(raw: String): List<CodeFenceSegment> {
  val result = mutableListOf<CodeFenceSegment>()
  val lines = raw.split('\n')
  var inCode = false
  var lang: String? = null
  val buffer = StringBuilder()

  fun flush() {
    if (buffer.isNotEmpty()) {
      result.add(CodeFenceSegment(isCode = inCode, language = lang, content = buffer.toString().trimEnd('\n')))
      buffer.clear()
    }
  }

  for (line in lines) {
    val trimmed = line.trimStart()
    if (trimmed.startsWith("```")) {
      flush()
      if (!inCode) {
        inCode = true
        lang = trimmed.removePrefix("```").trim().ifBlank { null }
      } else {
        inCode = false
        lang = null
      }
      continue
    }
    buffer.append(line).append('\n')
  }
  flush()
  return result
}

internal fun renderRichInlineMarkdown(
  input: String,
  codeBg: Color,
  linkColor: Color,
): AnnotatedString = buildAnnotatedString {
  var i = 0
  while (i < input.length) {
    when {
      // Inline code: `code`
      input[i] == '`' -> {
        val end = input.indexOf('`', i + 1)
        if (end > i + 1) {
          val startIdx = length
          append(input.substring(i + 1, end))
          addStyle(
            SpanStyle(fontFamily = FontFamily.Monospace, background = codeBg, fontSize = 13.sp),
            startIdx,
            length,
          )
          i = end + 1
        } else {
          append(input[i]); i++
        }
      }
      // Markdown link: [label](https://...)
      input[i] == '[' -> {
        val closeBracket = input.indexOf(']', i + 1)
        val openParen = if (closeBracket != -1 && closeBracket + 1 < input.length && input[closeBracket + 1] == '(') closeBracket + 1 else -1
        val closeParen = if (openParen != -1) input.indexOf(')', openParen + 1) else -1
        if (closeBracket > i + 1 && closeParen > openParen + 1) {
          val label = input.substring(i + 1, closeBracket)
          val url = input.substring(openParen + 1, closeParen).trim()
          if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:")) {
            withLink(
              LinkAnnotation.Url(
                url = url,
                styles = TextLinkStyles(
                  style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline),
                ),
              )
            ) {
              append(label)
            }
            i = closeParen + 1
          } else {
            append(input[i]); i++
          }
        } else {
          append(input[i]); i++
        }
      }
      // Bold: **text**
      input.startsWith("**", i) -> {
        val end = input.indexOf("**", i + 2)
        if (end > i + 2) {
          val startIdx = length
          append(input.substring(i + 2, end))
          addStyle(SpanStyle(fontWeight = FontWeight.SemiBold), startIdx, length)
          i = end + 2
        } else {
          append(input[i]); i++
        }
      }
      // Strikethrough: ~~text~~
      input.startsWith("~~", i) -> {
        val end = input.indexOf("~~", i + 2)
        if (end > i + 2) {
          val startIdx = length
          append(input.substring(i + 2, end))
          addStyle(SpanStyle(textDecoration = TextDecoration.LineThrough), startIdx, length)
          i = end + 2
        } else {
          append(input[i]); i++
        }
      }
      // Italic: *text*
      input[i] == '*' && !input.startsWith("**", i) -> {
        val end = input.indexOf('*', i + 1)
        if (end > i + 1) {
          val startIdx = length
          append(input.substring(i + 1, end))
          addStyle(SpanStyle(fontStyle = FontStyle.Italic), startIdx, length)
          i = end + 1
        } else {
          append(input[i]); i++
        }
      }
      // Bare URL: https://...
      input.startsWith("https://", i) || input.startsWith("http://", i) -> {
        var end = i
        while (end < input.length && !input[end].isWhitespace() && input[end] !in setOf(')', ']', '>', '"', '\'')) {
          end++
        }
        val url = input.substring(i, end).trimEnd('.', ',', ';', ':')
        if (url.length > 8) {
          withLink(
            LinkAnnotation.Url(
              url = url,
              styles = TextLinkStyles(
                style = SpanStyle(color = linkColor, textDecoration = TextDecoration.Underline),
              ),
            )
          ) {
            append(url)
          }
          i += url.length
        } else {
          append(input[i]); i++
        }
      }
      else -> {
        append(input[i]); i++
      }
    }
  }
}

@Composable
internal fun RichMarkdownText(
  text: String,
  modifier: Modifier = Modifier,
) {
  val palette = GajaeTheme.palette
  val clipboard = LocalClipboardManager.current
  val segments = remember(text) { splitCodeFencesWithLanguage(text) }

  Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
    segments.forEach { seg ->
      if (seg.isCode) {
        var copied by remember(seg.content) { mutableStateOf(false) }
        Surface(
          color = palette.muted,
          shape = RoundedCornerShape(10.dp),
          modifier = Modifier
            .fillMaxWidth()
            .border(1.dp, palette.border, RoundedCornerShape(10.dp)),
        ) {
          Column {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .background(palette.sidebar)
                .padding(horizontal = 10.dp, vertical = 5.dp),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = seg.language ?: "code",
                color = palette.mutedForeground,
                fontSize = 11.sp,
                fontFamily = FontFamily.Monospace,
              )
              Text(
                text = if (copied) "Copied" else "Copy",
                color = if (copied) palette.success else palette.primary,
                fontSize = 11.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                  .clip(RoundedCornerShape(4.dp))
                  .clickable {
                    clipboard.setText(AnnotatedString(seg.content))
                    copied = true
                  }
                  .padding(horizontal = 4.dp, vertical = 2.dp),
              )
            }
            Box(
              modifier = Modifier
                .fillMaxWidth()
                .horizontalScroll(rememberScrollState())
                .padding(10.dp),
            ) {
              Text(
                text = seg.content,
                color = palette.foreground,
                fontFamily = FontFamily.Monospace,
                fontSize = 12.sp,
                lineHeight = 17.sp,
              )
            }
          }
        }
      } else {
        val lines = remember(seg.content) { seg.content.split('\n') }
        Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
          lines.forEach { line ->
            val trimmed = line.trimStart()
            when {
              trimmed.isEmpty() -> Spacer(Modifier.height(3.dp))
              trimmed == "---" || trimmed == "***" -> {
                HorizontalDivider(
                  color = palette.border,
                  modifier = Modifier.padding(vertical = 4.dp),
                )
              }
              trimmed.startsWith("### ") -> {
                Text(
                  text = renderRichInlineMarkdown(trimmed.removePrefix("### "), palette.muted, palette.primary),
                  color = palette.foreground,
                  fontSize = 20.sp,
                  fontWeight = FontWeight.SemiBold,
                  lineHeight = 32.sp,
                )
              }
              trimmed.startsWith("## ") -> {
                Text(
                  text = renderRichInlineMarkdown(trimmed.removePrefix("## "), palette.muted, palette.primary),
                  color = palette.foreground,
                  fontSize = 24.sp,
                  fontWeight = FontWeight.Bold,
                  lineHeight = 32.sp,
                )
              }
              trimmed.startsWith("# ") -> {
                Text(
                  text = renderRichInlineMarkdown(trimmed.removePrefix("# "), palette.muted, palette.primary),
                  color = palette.foreground,
                  fontSize = 36.sp,
                  fontWeight = FontWeight.Bold,
                  lineHeight = 40.sp,
                )
              }
              trimmed.startsWith("> ") -> {
                Row(modifier = Modifier.fillMaxWidth()) {
                  Box(
                    modifier = Modifier
                      .width(3.dp)
                      .height(18.dp)
                      .background(palette.primary.copy(alpha = 0.5f), RoundedCornerShape(2.dp)),
                  )
                  Spacer(Modifier.width(8.dp))
                  Text(
                    text = renderRichInlineMarkdown(trimmed.removePrefix("> "), palette.muted, palette.primary),
                    color = palette.mutedForeground,
                    fontSize = 16.sp,
                    lineHeight = 28.sp,
                    fontStyle = FontStyle.Italic,
                  )
                }
              }
              trimmed.startsWith("- ") || trimmed.startsWith("* ") -> {
                Row {
                  Text("• ", color = palette.mutedForeground, fontSize = 16.sp, lineHeight = 28.sp)
                  Text(
                    text = renderRichInlineMarkdown(trimmed.substring(2), palette.muted, palette.primary),
                    color = palette.prose,
                    fontSize = 16.sp,
                    lineHeight = 28.sp,
                  )
                }
              }
              Regex("^\\d+\\.\\s").containsMatchIn(trimmed) -> {
                val marker = trimmed.substringBefore(". ")
                val body = trimmed.substringAfter(". ")
                Row {
                  Text("$marker. ", color = palette.mutedForeground, fontSize = 16.sp, lineHeight = 28.sp)
                  Text(
                    text = renderRichInlineMarkdown(body, palette.muted, palette.primary),
                    color = palette.prose,
                    fontSize = 16.sp,
                    lineHeight = 28.sp,
                  )
                }
              }
              else -> {
                Text(
                  text = renderRichInlineMarkdown(line, palette.muted, palette.primary),
                  color = palette.prose,
                  fontSize = 16.sp,
                  lineHeight = 28.sp,
                )
              }
            }
          }
        }
      }
    }
  }
}
