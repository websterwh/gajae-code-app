package com.gajae.mobile

import androidx.compose.animation.core.animateDpAsState
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.util.Locale

internal fun providerBadgeColor(provider: String): Color = when (provider.lowercase()) {
  "gjc" -> Color(0xFFEA580C)
  "claude" -> Color(0xFFD97706)
  "codex" -> Color(0xFF10B981)
  "cursor" -> Color(0xFF3B82F6)
  "opencode" -> Color(0xFF8B5CF6)
  "acp" -> Color(0xFF06B6D4)
  else -> Color(0xFF6B7280)
}

internal fun providerShortLabel(provider: String): String = when (provider.lowercase()) {
  "gjc" -> "GJC"
  "claude" -> "CL"
  "codex" -> "CX"
  "cursor" -> "CR"
  "opencode" -> "OC"
  "acp" -> "ACP"
  else -> provider.take(3).uppercase(Locale.US)
}

@Composable
internal fun ProviderBadge(provider: String, size: Dp = 18.dp) {
  val color = providerBadgeColor(provider)
  Box(
    modifier = Modifier
      .size(size)
      .clip(RoundedCornerShape(4.dp))
      .background(color.copy(alpha = 0.16f))
      .border(1.dp, color.copy(alpha = 0.45f), RoundedCornerShape(4.dp)),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = providerShortLabel(provider).take(2),
      color = color,
      fontSize = (size.value * 0.42f).sp,
      fontWeight = FontWeight.Bold,
      maxLines = 1,
    )
  }
}

/** Section heading above a bordered card, as in the web SettingsSection and SettingsCard. */
@Composable
internal fun GajaeSectionCard(
  title: String? = null,
  trailing: (@Composable () -> Unit)? = null,
  modifier: Modifier = Modifier,
  divided: Boolean = false,
  content: @Composable ColumnScope.() -> Unit,
) {
  val palette = GajaeTheme.palette
  Column(modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (!title.isNullOrBlank() || trailing != null) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (!title.isNullOrBlank()) {
          Text(
            title.uppercase(), color = palette.mutedForeground, fontWeight = FontWeight.SemiBold,
            fontSize = 14.sp, letterSpacing = 0.7.sp, modifier = Modifier.weight(1f, fill = false),
          )
        }
        trailing?.invoke()
      }
    }
    Column(
      modifier = Modifier.fillMaxWidth()
        .background(palette.card.copy(alpha = 0.5f), RoundedCornerShape(12.dp))
        .border(1.dp, palette.border, RoundedCornerShape(12.dp))
        .then(if (divided) Modifier else Modifier.padding(16.dp)),
      verticalArrangement = if (divided) Arrangement.Top else Arrangement.spacedBy(10.dp),
      content = content,
    )
  }
}

/** The web PillBar: a muted track whose active pill is raised to the page colour. */
@Composable
internal fun GajaePillTabs(
  tabs: List<String>,
  selectedIndex: Int,
  modifier: Modifier = Modifier,
  icons: List<GajaeGlyph?>? = null,
  onSelect: (Int) -> Unit,
) {
  val palette = GajaeTheme.palette
  Row(
    modifier = modifier
      .padding(horizontal = 12.dp, vertical = 8.dp)
      .clip(RoundedCornerShape(8.dp))
      .background(palette.muted.copy(alpha = 0.6f))
      .horizontalScroll(rememberScrollState())
      .padding(3.dp)
      .selectableGroup(),
    horizontalArrangement = Arrangement.spacedBy(2.dp),
  ) {
    tabs.forEachIndexed { idx, label ->
      val active = idx == selectedIndex
      val icon = icons?.getOrNull(idx)
      Box(
        modifier = Modifier
          .heightIn(min = 36.dp)
          .then(if (active) Modifier.shadow(1.dp, RoundedCornerShape(6.dp)) else Modifier)
          .clip(RoundedCornerShape(6.dp))
          .background(if (active) palette.background else Color.Transparent)
          .selectable(selected = active, role = Role.Tab) { onSelect(idx) }
          .padding(horizontal = 12.dp),
        contentAlignment = Alignment.Center,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          if (icon != null) {
            GajaeIcon(icon, size = 14.dp, tint = if (active) palette.foreground else palette.mutedForeground)
          }
          Text(
            text = label,
            color = if (active) palette.foreground else palette.mutedForeground,
            fontSize = 14.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
          )
        }
      }
    }
  }
}

/** The web SettingsToggle: a 48x28 track with a 20px thumb. */
@Composable
internal fun GajaeToggle(checked: Boolean, label: String, onCheckedChange: (Boolean) -> Unit) {
  val palette = GajaeTheme.palette
  val offset by animateDpAsState(if (checked) 22.dp else 2.dp, label = "toggle")
  Box(
    modifier = Modifier
      .size(width = 48.dp, height = 28.dp)
      .clip(CircleShape)
      .background(if (checked) palette.primary else palette.muted)
      .border(2.dp, if (checked) palette.primary else palette.border, CircleShape)
      .toggleable(checked, role = Role.Switch, onValueChange = onCheckedChange)
      .semantics { contentDescription = label },
    contentAlignment = Alignment.CenterStart,
  ) {
    Box(
      Modifier.padding(start = 2.dp).offset(x = offset - 2.dp).size(20.dp)
        .background(if (checked) Color.White else palette.foreground.copy(alpha = 0.6f), CircleShape),
    )
  }
}

@Composable
internal fun GajaeFilterChip(
  label: String,
  selected: Boolean,
  onClick: () -> Unit,
) {
  val palette = GajaeTheme.palette
  Box(
    modifier = Modifier
      .clip(RoundedCornerShape(8.dp))
      .background(if (selected) palette.primary.copy(alpha = 0.16f) else palette.muted.copy(alpha = 0.6f))
      .border(
        1.dp,
        if (selected) palette.primary else palette.border,
        RoundedCornerShape(8.dp),
      )
      .clickable(onClick = onClick)
      .padding(horizontal = 10.dp, vertical = 5.dp),
  ) {
    Text(
      text = label,
      color = if (selected) palette.primary else palette.mutedForeground,
      fontSize = 11.sp,
      fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
      maxLines = 1,
    )
  }
}

@Composable
internal fun GajaeErrorBanner(message: String, onDismiss: (() -> Unit)? = null) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(palette.destructive.copy(alpha = 0.12f))
      .border(1.dp, palette.destructive.copy(alpha = 0.4f), RoundedCornerShape(8.dp))
      .padding(horizontal = 12.dp, vertical = 8.dp),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = message,
      color = palette.destructive,
      fontSize = 12.sp,
      modifier = Modifier.weight(1f),
    )
    if (onDismiss != null) {
      Text(
        text = "Dismiss",
        color = palette.destructive,
        fontSize = 11.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier
          .clickable(onClick = onDismiss)
          .padding(start = 8.dp),
      )
    }
  }
}

@Composable
internal fun GajaeNoticeBanner(message: String) {
  val palette = GajaeTheme.palette
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .clip(RoundedCornerShape(8.dp))
      .background(palette.success.copy(alpha = 0.12f))
      .border(1.dp, palette.success.copy(alpha = 0.35f), RoundedCornerShape(8.dp))
      .padding(horizontal = 12.dp, vertical = 8.dp),
  ) {
    Text(message, color = palette.success, fontSize = 12.sp)
  }
}

@Composable
internal fun GajaeEmptyState(title: String, subtitle: String? = null) {
  val palette = GajaeTheme.palette
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(vertical = 24.dp, horizontal = 16.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    Text(title, color = palette.foreground, fontSize = 14.sp, fontWeight = FontWeight.Medium)
    if (!subtitle.isNullOrBlank()) {
      Text(subtitle, color = palette.mutedForeground, fontSize = 12.sp)
    }
  }
}

@Composable
internal fun GajaeLoadingRow(label: String = "Loading…") {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(vertical = 12.dp),
    horizontalArrangement = Arrangement.Center,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = palette.primary)
    Spacer(Modifier.width(8.dp))
    Text(label, color = palette.mutedForeground, fontSize = 12.sp)
  }
}

@Composable
internal fun GajaeProgressRing(
  percent: Double,
  size: Dp = 20.dp,
  strokeWidth: Dp = 2.5.dp,
  label: String? = null,
) {
  val palette = GajaeTheme.palette
  val clamped = (percent / 100.0).coerceIn(0.0, 1.0).toFloat()
  val arcColor = when {
    clamped >= 0.85f -> palette.destructive
    clamped >= 0.65f -> Color(0xFFF59E0B)
    else -> palette.primary
  }
  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    Box(contentAlignment = Alignment.Center, modifier = Modifier.size(size)) {
      Canvas(modifier = Modifier.size(size)) {
        val stroke = Stroke(width = strokeWidth.toPx(), cap = StrokeCap.Round)
        drawArc(palette.border, 0f, 360f, false, style = stroke)
        drawArc(arcColor, -90f, 360f * clamped, false, style = stroke)
      }
    }
    if (!label.isNullOrBlank()) {
      Text(
        text = label,
        color = palette.mutedForeground,
        fontSize = 10.sp,
        fontFamily = FontFamily.Monospace,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
internal fun GajaeConfirmDialog(
  title: String,
  body: String,
  confirmLabel: String = "Confirm",
  destructive: Boolean = false,
  onConfirm: () -> Unit,
  onDismiss: () -> Unit,
) {
  val palette = GajaeTheme.palette
  AlertDialog(
    onDismissRequest = onDismiss,
    containerColor = palette.card,
    title = { Text(title, color = palette.foreground, fontWeight = FontWeight.SemiBold) },
    text = { Text(body, color = palette.mutedForeground, fontSize = 13.sp) },
    confirmButton = {
      Button(
        onClick = onConfirm,
        colors = ButtonDefaults.buttonColors(
          containerColor = if (destructive) palette.destructive else palette.primary,
        ),
      ) { Text(confirmLabel, color = Color.White) }
    },
    dismissButton = {
      TextButton(onClick = onDismiss) { Text("Cancel", color = palette.mutedForeground) }
    },
  )
}

@Composable
internal fun StatusDot(color: Color, size: Dp = 7.dp) {
  Box(modifier = Modifier.size(size).clip(CircleShape).background(color))
}

internal fun formatTokens(count: Long): String = when {
  count >= 1_000_000 -> String.format(Locale.US, "%.1fM", count / 1_000_000.0)
  count >= 1_000 -> String.format(Locale.US, "%.1fk", count / 1_000.0)
  else -> count.toString()
}

internal fun formatUsd(cost: Double): String =
  if (cost < 0.01 && cost > 0.0) String.format(Locale.US, "$%.4f", cost)
  else String.format(Locale.US, "$%.2f", cost)
