package com.gajae.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.offset
import androidx.compose.ui.unit.sp

/** The web `InterfaceFontSize`; ids match the values the web stores. */
enum class InterfaceFontSize(val id: String, val label: String, val scale: Float) {
  SMALL("small", "Small", 0.875f),
  MEDIUM("medium", "Medium", 1f),
  LARGE("large", "Large", 1.125f),
}

/** The web `ProjectSortOrder`; ids match the values the web stores. */
enum class ProjectSortOrder(val id: String, val label: String) {
  NAME("name", "Alphabetical"),
  DATE("date", "Latest activity"),
}

/**
 * The web SettingsRow, for use directly inside a GajaeSectionCard, whose 16dp padding and 10dp
 * item spacing it relies on. Separate rows with [SettingsDivider].
 */
@Composable
internal fun SettingsRow(
  title: String,
  subtitle: String? = null,
  modifier: Modifier = Modifier,
  control: (@Composable () -> Unit)? = null,
) {
  Row(
    modifier = modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(16.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    SettingsRowText(title, subtitle, Modifier.weight(1f))
    control?.invoke()
  }
}

/** A row whose control sits below its text at full width, as the web does with `flex-col`. */
@Composable
internal fun SettingsStackedRow(
  title: String,
  subtitle: String? = null,
  modifier: Modifier = Modifier,
  control: @Composable () -> Unit,
) {
  Column(modifier = modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(12.dp)) {
    SettingsRowText(title, subtitle, Modifier.fillMaxWidth())
    control()
  }
}

@Composable
private fun SettingsRowText(title: String, subtitle: String?, modifier: Modifier) {
  val palette = GajaeTheme.palette
  Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
    Text(title, color = palette.foreground, fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.Medium)
    if (!subtitle.isNullOrBlank()) {
      Text(subtitle, color = palette.mutedForeground, fontSize = 14.sp, lineHeight = 20.sp)
    }
  }
}

@Composable
internal fun SettingsSwitchRow(
  title: String,
  subtitle: String? = null,
  checked: Boolean,
  onCheckedChange: (Boolean) -> Unit,
) {
  SettingsRow(title, subtitle) { GajaeToggle(checked, title, onCheckedChange) }
}

@Composable
internal fun <T> SettingsSelectRow(
  title: String,
  subtitle: String? = null,
  options: List<Pair<T, String>>,
  selected: T,
  enabled: Boolean = true,
  onSelect: (T) -> Unit,
) {
  SettingsRow(title, subtitle) {
    SettingsSelect(title, options, selected, Modifier.widthIn(max = 180.dp), enabled, onSelect)
  }
}

/** The web `<select>`: a bordered field showing the current choice, opening a menu. */
@Composable
internal fun <T> SettingsSelect(
  label: String,
  options: List<Pair<T, String>>,
  selected: T,
  modifier: Modifier = Modifier,
  enabled: Boolean = true,
  onSelect: (T) -> Unit,
) {
  val palette = GajaeTheme.palette
  var open by remember { mutableStateOf(false) }
  Box(modifier, propagateMinConstraints = true) {
    Row(
      modifier = Modifier
        .alpha(if (enabled) 1f else 0.5f)
        .clip(RoundedCornerShape(8.dp))
        .background(palette.card)
        .border(1.dp, palette.border, RoundedCornerShape(8.dp))
        .clickable(enabled = enabled, role = Role.DropdownList) { open = true }
        .semantics { contentDescription = label }
        .heightIn(min = 42.dp)
        .padding(horizontal = 10.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        options.firstOrNull { it.first == selected }?.second.orEmpty(),
        color = palette.foreground, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f, fill = false).padding(end = 6.dp),
      )
      GajaeIcon(GajaeGlyph.ChevronDown, size = 14.dp)
    }
    DropdownMenu(expanded = open, onDismissRequest = { open = false }, containerColor = palette.card) {
      options.forEach { (value, text) ->
        DropdownMenuItem(
          text = {
            Text(
              text, color = palette.foreground, fontSize = 14.sp,
              fontWeight = if (value == selected) FontWeight.SemiBold else FontWeight.Normal,
            )
          },
          onClick = {
            open = false
            if (value != selected) onSelect(value)
          },
        )
      }
    }
  }
}

/** Edge-to-edge row separator: undoes the card's 16dp side padding, pads rows to 16dp vertically. */
@Composable
internal fun SettingsDivider() {
  HorizontalDivider(
    color = GajaeTheme.palette.border,
    modifier = Modifier.padding(vertical = 6.dp).layout { measurable, constraints ->
      val bleed = 15.dp.roundToPx() // stops at the card's 1dp border
      val placeable = measurable.measure(constraints.offset(horizontal = bleed * 2))
      layout(placeable.width - bleed * 2, placeable.height) { placeable.place(-bleed, 0) }
    },
  )
}

/** The web SettingsSection with its optional description between the heading and the card. */
@Composable
internal fun SettingsSection(title: String, description: String? = null, content: @Composable ColumnScope.() -> Unit) {
  if (description == null) {
    GajaeSectionCard(title = title, content = content)
    return
  }
  val palette = GajaeTheme.palette
  Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(
        title.uppercase(), color = palette.mutedForeground, fontWeight = FontWeight.SemiBold,
        fontSize = 14.sp, letterSpacing = 0.7.sp,
      )
      SettingsNote(description)
    }
    GajaeSectionCard(content = content)
  }
}

/** Muted text; [small] is the web's `text-xs` help line. */
@Composable
internal fun SettingsNote(text: String, modifier: Modifier = Modifier, small: Boolean = false) {
  Text(
    text, color = GajaeTheme.palette.mutedForeground, modifier = modifier,
    fontSize = if (small) 12.sp else 14.sp, lineHeight = if (small) 16.sp else 20.sp,
  )
}

/** The web `text-destructive` line shown next to the control that failed. */
@Composable
internal fun SettingsError(text: String) {
  Text(text, color = GajaeTheme.palette.destructive, fontSize = 14.sp, lineHeight = 20.sp)
}

/** The web compact PillBar radio group used for the theme and the tool output density. */
@Composable
internal fun <T> SettingsSegmented(
  options: List<Pair<T, String>>,
  selected: T,
  glyph: ((T) -> GajaeGlyph)? = null,
  onSelect: (T) -> Unit,
) {
  val palette = GajaeTheme.palette
  Row(
    modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(palette.muted.copy(alpha = 0.6f))
      .padding(3.dp).selectableGroup(),
    horizontalArrangement = Arrangement.spacedBy(2.dp),
  ) {
    options.forEach { (value, text) ->
      val active = value == selected
      val color = if (active) palette.foreground else palette.mutedForeground
      Row(
        modifier = Modifier
          .then(if (active) Modifier.shadow(1.dp, RoundedCornerShape(6.dp)) else Modifier)
          .clip(RoundedCornerShape(6.dp))
          .background(if (active) palette.background else Color.Transparent)
          .selectable(selected = active, role = Role.RadioButton) { onSelect(value) }
          .heightIn(min = 32.dp)
          .padding(horizontal = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        glyph?.let { GajaeIcon(it(value), size = 14.dp, tint = color) }
        Text(text, color = color, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
      }
    }
  }
}

@Composable
internal fun SettingsTextField(
  value: String,
  label: String,
  placeholder: String = "",
  modifier: Modifier = Modifier,
  password: Boolean = false,
  enabled: Boolean = true,
  keyboardType: KeyboardType = if (password) KeyboardType.Password else KeyboardType.Text,
  onValueChange: (String) -> Unit,
) {
  val palette = GajaeTheme.palette
  BasicTextField(
    value = value,
    onValueChange = onValueChange,
    enabled = enabled,
    singleLine = true,
    textStyle = MaterialTheme.typography.bodyMedium.copy(color = palette.foreground, fontSize = 14.sp),
    cursorBrush = SolidColor(palette.primary),
    visualTransformation = if (password) PasswordVisualTransformation() else VisualTransformation.None,
    keyboardOptions = KeyboardOptions(autoCorrectEnabled = false, keyboardType = keyboardType),
    modifier = modifier.fillMaxWidth().alpha(if (enabled) 1f else 0.5f).semantics { contentDescription = label },
    decorationBox = { field ->
      Box(
        modifier = Modifier.fillMaxWidth()
          .background(palette.card, RoundedCornerShape(8.dp))
          .border(1.dp, palette.border, RoundedCornerShape(8.dp))
          .heightIn(min = 42.dp)
          .padding(horizontal = 10.dp, vertical = 10.dp),
        contentAlignment = Alignment.CenterStart,
      ) {
        if (value.isEmpty()) {
          Text(placeholder, color = palette.mutedForeground, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        field()
      }
    },
  )
}

/** The web Button: filled for the main action, `outline` otherwise. */
@Composable
internal fun SettingsButton(
  label: String,
  outline: Boolean = false,
  destructive: Boolean = false,
  enabled: Boolean = true,
  busy: Boolean = false,
  onClick: () -> Unit,
) {
  val palette = GajaeTheme.palette
  val shape = RoundedCornerShape(8.dp)
  val color = when {
    destructive -> palette.destructive
    outline -> palette.foreground
    else -> palette.primaryForeground
  }
  Row(
    modifier = Modifier
      .alpha(if (enabled) 1f else 0.5f)
      .clip(shape)
      .background(
        when {
          destructive -> palette.destructive.copy(alpha = 0.1f)
          outline -> palette.background
          else -> palette.primary
        },
      )
      .then(if (outline) Modifier.border(1.dp, palette.border, shape) else Modifier)
      .clickable(enabled = enabled && !busy, role = Role.Button, onClick = onClick)
      .heightIn(min = 38.dp)
      .padding(horizontal = 14.dp, vertical = 8.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    if (busy) CircularProgressIndicator(Modifier.size(14.dp), color = color, strokeWidth = 2.dp)
    Text(label, color = color, fontSize = 14.sp, fontWeight = FontWeight.Medium)
  }
}
