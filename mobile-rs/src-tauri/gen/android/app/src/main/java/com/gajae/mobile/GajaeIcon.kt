package com.gajae.mobile

import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/*
 * Vector data converted from lucide-react 0.515.0 (dist/esm/icons).
 * SVG primitives become paths; each starts in its own 24×24 coordinate space.
 *
 * ISC License
 *
 * Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2022 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2022.
 *
 * Permission to use, copy, modify, and/or distribute this software for any
 * purpose with or without fee is hereby granted, provided that the above
 * copyright notice and this permission notice appear in all copies.
 *
 * THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
 * WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
 * MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
 * ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
 * WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
 * ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
 * OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
 */
internal enum class GajaeGlyph(vararg paths: String) {
  Menu(
    "M4 12h16",
    "M4 18h16",
    "M4 6h16",
  ),
  Rows2(
    "M5 3H19a2 2 0 0 1 2 2V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z",
    "M3 12h18",
  ),
  Rows3(
    "M5 3H19a2 2 0 0 1 2 2V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z",
    "M21 9H3",
    "M21 15H3",
  ),
  Rows4(
    "M5 3H19a2 2 0 0 1 2 2V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z",
    "M21 7.5H3",
    "M21 12H3",
    "M21 16.5H3",
  ),
  PanelRight(
    "M5 3H19a2 2 0 0 1 2 2V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z",
    "M15 3v18",
  ),
  Command(
    "M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3",
  ),
  Search(
    "m21 21-4.34-4.34",
    "M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0Z",
  ),
  Plus(
    "M5 12h14",
    "M12 5v14",
  ),
  Mic(
    "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z",
    "M19 10v2a7 7 0 0 1-14 0v-2",
    "M12 19L12 22",
  ),
  ChevronDown(
    "m6 9 6 6 6-6",
  ),
  ShieldQuestion(
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
    "M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3",
    "M12 17h.01",
  ),
  ShieldHalf(
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
    "M12 22V2",
  ),
  ShieldOff(
    "m2 2 20 20",
    "M5 5a1 1 0 0 0-1 1v7c0 5 3.5 7.5 7.67 8.94a1 1 0 0 0 .67 .01c2.35-.82 4.48-1.97 5.9-3.71",
    "M9.309 3.652A12.252 12.252 0 0 0 11.24 2.28a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1v7a9.784 9.784 0 0 1-.08 1.264",
  ),
  Sparkles(
    "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5 .5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5 .5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5 .5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5 .5 0 0 1-.963 0z",
    "M20 3v4",
    "M22 5h-4",
    "M4 17v2",
    "M5 18H3",
  ),
  CalendarClock(
    "M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5",
    "M16 2v4",
    "M8 2v4",
    "M3 10h5",
    "M17.5 17.5 16 16.3V14",
    "M10 16a6 6 0 1 0 12 0a6 6 0 1 0 -12 0Z",
  ),
  ArrowUp(
    "m5 12 7-7 7 7",
    "M12 19V5",
  ),
  Square(
    "M5 3H19a2 2 0 0 1 2 2V19a2 2 0 0 1 -2 2H5a2 2 0 0 1 -2 -2V5a2 2 0 0 1 2 -2Z",
  ),
  Forward(
    "m15 17 5-5-5-5",
    "M4 18v-2a4 4 0 0 1 4-4h12",
  ),
  X(
    "M18 6 6 18",
    "m6 6 12 12",
  ),
  Ellipsis(
    "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
  ),
  Copy(
    "M10 8H20a2 2 0 0 1 2 2V20a2 2 0 0 1 -2 2H10a2 2 0 0 1 -2 -2V10a2 2 0 0 1 2 -2Z",
    "M4 16c-1.1 0-2-.9-2-2V4c0-1.1 .9-2 2-2h10c1.1 0 2 .9 2 2",
  ),
  ChevronRight(
    "m9 18 6-6-6-6",
  ),
  Pin(
    "M12 17v5",
    "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78 .9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  ),
  MoreVertical(
    "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M11 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
    "M11 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
  ),
  GitBranch(
    "M6 3L6 15",
    "M15 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
    "M3 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
    "M18 9a9 9 0 0 1-9 9",
  ),
  Volume2(
    "M11 4.702a.705 .705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997 .413l3.383 3.384A.705 .705 0 0 0 11 19.298z",
    "M16 9a5 5 0 0 1 0 6",
    "M19.364 18.364a9 9 0 0 0 0-12.728",
  ),
  Bot(
    "M12 8V4H8",
    "M6 8H18a2 2 0 0 1 2 2V18a2 2 0 0 1 -2 2H6a2 2 0 0 1 -2 -2V10a2 2 0 0 1 2 -2Z",
    "M2 14h2",
    "M20 14h2",
    "M15 13v2",
    "M9 13v2",
  ),
  Settings(
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43 .25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73 .73l-.22 .38a2 2 0 0 0 .73 2.73l.15 .1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15 .09a2 2 0 0 0-.73 2.73l.22 .38a2 2 0 0 0 2.73 .73l.15-.08a2 2 0 0 1 2 0l.43 .25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15 .08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15 .08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    "M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
  ),
  Archive(
    "M3 3H21a1 1 0 0 1 1 1V7a1 1 0 0 1 -1 1H3a1 1 0 0 1 -1 -1V4a1 1 0 0 1 1 -1Z",
    "M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8",
    "M10 12h4",
  ),
  RefreshCw(
    "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8",
    "M21 3v5h-5",
    "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16",
    "M8 16H3v5",
  ),
  Bug(
    "m8 2 1.88 1.88",
    "M14.12 3.88 16 2",
    "M9 7.13v-1a3.003 3.003 0 1 1 6 0v1",
    "M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6",
    "M12 20v-9",
    "M6.53 9C4.6 8.8 3 7.1 3 5",
    "M6 13H2",
    "M3 21c0-2.1 1.7-3.9 3.8-4",
    "M20.97 5c0 2.1-1.6 3.8-3.5 4",
    "M22 13h-4",
    "M17.2 17c2.1 .1 3.8 1.9 3.8 4",
  ),
  SquarePen(
    "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",
    "M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853 .505l-2.873 .84a.5 .5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",
  ),
  Zap(
    "M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5 .5 0 0 1 .86 .46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5 .5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z",
  ),
  Folder(
    "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z",
  ),
  ShieldCheck(
    "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
    "m9 12 2 2 4-4",
  ),
  CircleUser(
    "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z",
    "M9 10a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
    "M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662",
  ),
  ArrowLeft(
    "m12 19-7-7 7-7",
    "M19 12H5",
  ),
  RotateCcw(
    "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8",
    "M3 3v5h5",
  ),
  Trash2(
    "M3 6h18",
    "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6",
    "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",
    "M10 11L10 17",
    "M14 11L14 17",
  ),
  /** A pinned row's marker: lucide's pin with the web's `fill-current`. */
  PinFilled(
    "M12 17v5",
    "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78 .9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
  ),
  Terminal(
    "M12 19h8",
    "m4 17 6-6-6-6",
  ),
  Smartphone(
    "M7 2H17a2 2 0 0 1 2 2V20a2 2 0 0 1 -2 2H7a2 2 0 0 1 -2 -2V4a2 2 0 0 1 2 -2Z",
    "M12 18h.01",
  ),
  Palette(
    "M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3 .4a1.75 1.75 0 0 1-1.4 2.8z",
    "M13.5 6.5a.5 .5 0 1 0 0 1 .5 .5 0 1 0 0-1Z",
    "M17.5 10.5a.5 .5 0 1 0 0 1 .5 .5 0 1 0 0-1Z",
    "M6.5 12.5a.5 .5 0 1 0 0 1 .5 .5 0 1 0 0-1Z",
    "M8.5 7.5a.5 .5 0 1 0 0 1 .5 .5 0 1 0 0-1Z",
  ),
  Bell(
    "M10.268 21a2 2 0 0 0 3.464 0",
    "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
  ),
  Info(
    "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0Z",
    "M12 16v-4",
    "M12 8h.01",
  ),
  KeyRound(
    "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z",
    "M14.5 7.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z",
  ),
  Download(
    "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4",
    "M7 10l5 5 5-5",
    "M12 15V3",
  ),
  MonitorCog(
    "M12 17v4",
    "m14.305 7.53.923-.382",
    "m15.228 4.852-.923-.383",
    "m16.852 3.228-.383-.924",
    "m16.852 8.772-.383.923",
    "m19.148 3.228.383-.924",
    "m19.53 9.696-.382-.924",
    "m20.772 4.852.924-.383",
    "m20.772 7.148.924.383",
    "M22 13v2a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7",
    "M8 21h8",
    "M15 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0Z",
  ),
  Brain(
    "M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z",
    "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z",
    "M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4",
    "M17.599 6.5a3 3 0 0 0 .399-1.375",
    "M6.003 5.125A3 3 0 0 0 6.401 6.5",
    "M3.477 10.896a4 4 0 0 1 .585-.396",
    "M19.938 10.5a4 4 0 0 1 .585.396",
    "M6 18a4 4 0 0 1-1.967-.516",
    "M19.967 17.484A4 4 0 0 1 18 18",
  ),
  Blocks(
    "M15 3H20a1 1 0 0 1 1 1V9a1 1 0 0 1 -1 1H15a1 1 0 0 1 -1 -1V4a1 1 0 0 1 1 -1Z",
    "M10 21V8a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v12a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-5a1 1 0 0 0-1-1H3",
  ),
  Package(
    "M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z",
    "M12 22V12",
    "M3.29 7 12 12 20.71 7",
    "m7.5 4.27 9 5.15",
  );

  val vector: ImageVector by lazy {
    ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
      for (path in paths) {
        addPath(
          pathData = PathParser().parsePathString(path).toNodes(),
          stroke = SolidColor(Color.Black),
          strokeLineWidth = 2f,
          strokeLineCap = StrokeCap.Round,
          strokeLineJoin = StrokeJoin.Round,
          fill = if (this@GajaeGlyph == Square || this@GajaeGlyph == PinFilled) SolidColor(Color.Black) else null,
        )
      }
    }.build()
  }
}

@Composable
internal fun GajaeIcon(
  glyph: GajaeGlyph,
  size: Dp = 16.dp,
  tint: Color = GajaeTheme.palette.mutedForeground,
  contentDescription: String? = null,
  modifier: Modifier = Modifier,
) {
  Icon(glyph.vector, contentDescription, modifier.size(size), tint)
}
