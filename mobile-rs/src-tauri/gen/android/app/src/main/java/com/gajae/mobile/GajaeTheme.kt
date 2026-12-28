package com.gajae.mobile

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

@Immutable
data class GajaePalette(
  val background: Color,
  val sidebar: Color,
  val card: Color,
  val foreground: Color,
  val muted: Color,
  val mutedForeground: Color,
  val primary: Color,
  val primaryForeground: Color,
  val chatBubble: Color,
  val chatBubbleForeground: Color,
  val border: Color,
  val destructive: Color,
  val success: Color,
)

// Mirrors src/index.css :root and .dark HSL tokens.
private val LightPalette = GajaePalette(
  background = Color(0xFFF7F5F0),
  sidebar = Color(0xFFF1EEE8),
  card = Color(0xFFFFFFFF),
  foreground = Color(0xFF0D0A07),
  muted = Color(0xFFECEAE3),
  mutedForeground = Color(0xFF6B6761),
  primary = Color(0xFFC63A0B),
  primaryForeground = Color(0xFFFFFFFF),
  chatBubble = Color(0xFFCB3B0B),
  chatBubbleForeground = Color(0xFFFFFFFF),
  border = Color(0xFFE3DFD6),
  destructive = Color(0xFFC52020),
  success = Color(0xFF1A753B),
)

private val DarkPalette = GajaePalette(
  background = Color(0xFF141414),
  sidebar = Color(0xFF0F0F0F),
  card = Color(0xFF1F1F1F),
  foreground = Color(0xFFEEEDE9),
  muted = Color(0xFF2B2B2B),
  mutedForeground = Color(0xFF999999),
  primary = Color(0xFFF4622D),
  primaryForeground = Color(0xFF141414),
  chatBubble = Color(0xFFC23D0A),
  chatBubbleForeground = Color(0xFFFFFFFF),
  border = Color(0xFF2B2B2B),
  destructive = Color(0xFFFF4D5E),
  success = Color(0xFF4FC978),
)

enum class ThemeMode(val id: String, val label: String) {
  SYSTEM("system", "System"),
  LIGHT("light", "Light"),
  DARK("dark", "Dark");

  companion object {
    fun fromId(value: String?): ThemeMode = entries.firstOrNull { it.id == value } ?: SYSTEM
  }
}

val LocalGajaePalette = staticCompositionLocalOf { LightPalette }

object GajaeTheme {
  val palette: GajaePalette
    @Composable get() = LocalGajaePalette.current
}

@Composable
fun GajaeComposeTheme(
  themeMode: ThemeMode = ThemeMode.SYSTEM,
  darkTheme: Boolean = when (themeMode) {
    ThemeMode.SYSTEM -> isSystemInDarkTheme()
    ThemeMode.LIGHT -> false
    ThemeMode.DARK -> true
  },
  content: @Composable () -> Unit,
) {
  val palette = if (darkTheme) DarkPalette else LightPalette
  val colors = if (darkTheme) {
    darkColorScheme(
      primary = palette.primary,
      onPrimary = palette.primaryForeground,
      secondary = palette.muted,
      onSecondary = palette.foreground,
      background = palette.background,
      onBackground = palette.foreground,
      surface = palette.card,
      onSurface = palette.foreground,
      surfaceVariant = palette.muted,
      onSurfaceVariant = palette.mutedForeground,
      outline = palette.border,
      error = palette.destructive,
    )
  } else {
    lightColorScheme(
      primary = palette.primary,
      onPrimary = palette.primaryForeground,
      secondary = palette.muted,
      onSecondary = palette.foreground,
      background = palette.background,
      onBackground = palette.foreground,
      surface = palette.card,
      onSurface = palette.foreground,
      surfaceVariant = palette.muted,
      onSurfaceVariant = palette.mutedForeground,
      outline = palette.border,
      error = palette.destructive,
    )
  }

  CompositionLocalProvider(LocalGajaePalette provides palette) {
    MaterialTheme(colorScheme = colors, content = content)
  }
}
