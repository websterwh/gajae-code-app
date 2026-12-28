package com.gajae.mobile

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.ExperimentalTextApi
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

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
  val prose: Color, // @tailwindcss/typography body text
)

// Mirrors src/index.css :root and .dark HSL tokens.
private val LightPalette = GajaePalette(
  background = Color(0xFFF7F6F3),
  sidebar = Color(0xFFF1EFEA),
  card = Color(0xFFFFFFFF),
  foreground = Color(0xFF0D0B08),
  muted = Color(0xFFEBEAE5),
  mutedForeground = Color(0xFF6B6861),
  primary = Color(0xFFC6370C),
  primaryForeground = Color(0xFFFFFFFF),
  chatBubble = Color(0xFFCA380C),
  chatBubbleForeground = Color(0xFFFFFFFF),
  border = Color(0xFFE2E0D9),
  destructive = Color(0xFFC52020),
  success = Color(0xFF1A753B),
  prose = Color(0xFF364153),
)

private val DarkPalette = GajaePalette(
  background = Color(0xFF141414),
  sidebar = Color(0xFF0F0F0F),
  card = Color(0xFF1F1F1F),
  foreground = Color(0xFFEFEEEC),
  muted = Color(0xFF2B2B2B),
  mutedForeground = Color(0xFF999999),
  primary = Color(0xFFF4632F),
  primaryForeground = Color(0xFF141414),
  chatBubble = Color(0xFFC23B0A),
  chatBubbleForeground = Color(0xFFFFFFFF),
  border = Color(0xFF2B2B2B),
  destructive = Color(0xFFFF4D5E),
  success = Color(0xFF4DCB7B),
  prose = Color(0xFFD1D5DC),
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

// The web app's sans face, from the same `pretendard` package.
@OptIn(ExperimentalTextApi::class)
private val Pretendard = FontFamily(
  listOf(FontWeight.Normal, FontWeight.Medium, FontWeight.SemiBold, FontWeight.Bold).map {
    Font(R.font.pretendard_variable, it, variationSettings = FontVariation.Settings(FontVariation.weight(it.weight)))
  },
)

// Material's default tracking is wider than the web app's, which sets none.
private val GajaeTypography = Typography().run {
  fun TextStyle.web() = copy(fontFamily = Pretendard, letterSpacing = 0.sp)
  Typography(
    displayLarge.web(), displayMedium.web(), displaySmall.web(),
    headlineLarge.web(), headlineMedium.web(), headlineSmall.web(),
    titleLarge.web(), titleMedium.web(), titleSmall.web(),
    bodyLarge.web(), bodyMedium.web(), bodySmall.web(),
    labelLarge.web(), labelMedium.web(), labelSmall.web(),
  )
}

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
    MaterialTheme(colorScheme = colors, typography = GajaeTypography, content = content)
  }
}
