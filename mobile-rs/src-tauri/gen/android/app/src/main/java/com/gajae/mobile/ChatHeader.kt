package com.gajae.mobile

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val ToolOutputDensity.label: String
  get() = when (this) {
    ToolOutputDensity.COMPACT -> "Compact"
    ToolOutputDensity.NORMAL -> "Balanced"
    ToolOutputDensity.VERBOSE -> "Detailed"
  }

internal fun ToolOutputDensity.next() = when (this) {
  ToolOutputDensity.COMPACT -> ToolOutputDensity.NORMAL
  ToolOutputDensity.NORMAL -> ToolOutputDensity.VERBOSE
  ToolOutputDensity.VERBOSE -> ToolOutputDensity.COMPACT
}

@Composable
internal fun ChatHeader(
  connected: Boolean,
  density: ToolOutputDensity,
  onOpenMenu: () -> Unit,
  onCycleDensity: () -> Unit,
  onOpenPanel: () -> Unit,
  content: @Composable () -> Unit,
) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 2.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    IconButton(onClick = onOpenMenu, modifier = Modifier.size(44.dp)) {
      Box {
        GajaeIcon(GajaeGlyph.Menu, 20.dp, contentDescription = "Open menu")
        if (!connected) Box(Modifier.align(Alignment.BottomEnd)) { StatusDot(palette.destructive, 6.dp) }
      }
    }
    Box(Modifier.weight(1f)) { content() }
    IconButton(onClick = onCycleDensity, modifier = Modifier.size(40.dp)) {
      val glyph = when (density) {
        ToolOutputDensity.COMPACT -> GajaeGlyph.Rows4
        ToolOutputDensity.NORMAL -> GajaeGlyph.Rows3
        ToolOutputDensity.VERBOSE -> GajaeGlyph.Rows2
      }
      GajaeIcon(glyph, contentDescription = "Tool output: ${density.label}")
    }
    IconButton(onClick = onOpenPanel, modifier = Modifier.size(40.dp)) {
      GajaeIcon(GajaeGlyph.PanelRight, contentDescription = "Open agent sidebar")
    }
  }
  HorizontalDivider(color = palette.border.copy(alpha = 0.6f))
}

/** The title the web header shows while session tabs are off. */
@Composable
internal fun ChatTitle(title: String?, project: String, provider: String? = null, onRename: () -> Unit) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(6.dp))
      .clickable(enabled = title != null, onClickLabel = "Rename session", role = Role.Button, onClick = onRename)
      .padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (title != null) {
      ProviderLogo(provider, size = 16.dp, modifier = Modifier.padding(horizontal = 2.dp))
    }
    Column(Modifier.weight(1f)) {
      Text(
        title ?: "New Session", color = palette.foreground, fontWeight = FontWeight.SemiBold,
        fontSize = if (title == null) 16.sp else 14.sp, lineHeight = if (title == null) 20.sp else 17.5.sp,
        maxLines = 1, overflow = TextOverflow.Ellipsis,
      )
      if (project.isNotBlank()) {
        Text(
          project, color = palette.mutedForeground, fontSize = 11.sp, lineHeight = 13.75.sp,
          maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}
