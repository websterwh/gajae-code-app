package com.gajae.mobile

import android.accessibilityservice.AccessibilityService
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Point
import android.graphics.Rect
import android.hardware.display.DisplayManager
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.text.InputType
import android.view.Display
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONArray
import org.json.JSONObject

private const val MAX_NODES = 3_000
private const val MAX_ITEMS = 250
private const val MAX_TEXT = 300
/** Longer strings are content, such as a message preview, rather than a button label. */
private const val MAX_BUTTON_LABEL = 100

/** Actions that send, spend, publish, remove or grant something. */
private val SENSITIVE_WORDS = Regex(
  "(?<!\\p{L})(" +
    "send|pay|buy|purchase|place order|order now|check ?out|delete|remove|erase|wipe|reset|install|uninstall|" +
    "confirm|submit|transfer|withdraw|donate|subscribe|publish|post|call|allow|accept|agree|authori[sz]e|approve|grant|" +
    "senden|absenden|bezahlen|zahlen|kaufen|bestellen|löschen|entfernen|bestätigen|installieren|deinstallieren|" +
    "überweisen|veröffentlichen|anrufen|zulassen|akzeptieren|abonnieren|" +
    "envoyer|payer|acheter|commander|supprimer|confirmer|installer|désinstaller|transférer|publier|appeler|autoriser|accepter|" +
    "invia|paga|acquista|compra|ordina|elimina|cancella|conferma|installa|disinstalla|trasferisci|pubblica|chiama|consenti|accetta|" +
    "enviar|pagar|comprar|eliminar|borrar|excluir|confirmar|instalar|desinstalar|transferir|publicar|llamar|permitir|aceptar|" +
    "отправ\\p{L}*|оплат\\p{L}*|купить|заказать|удал\\p{L}*|подтверд\\p{L}*|установить|перевести|опубликовать|позвонить|разреш\\p{L}*|" +
    "gönder|öde|satın al|sipariş ver|sil|onayla|yükle|kaldır|yayınla|izin ver|kabul et" +
    ")(?!\\p{L})" +
    "|보내기|전송|발송|결제|구매|주문하기|송금|이체|삭제|제거|설치|승인|동의|허용|게시|구독|탈퇴|초기화" +
    "|送信|支払|購入|注文|送金|振込|削除|確定|確認|インストール|承認|同意|許可|投稿|発信" +
    "|发送|發送|傳送|付款|支付|购买|購買|下单|下單|转账|轉帳|删除|刪除|确认|安装|安裝|卸载|允许|允許|提交|发布|發佈|订阅|訂閱",
  RegexOption.IGNORE_CASE
)

/** Buttons that only mean something together with the question they answer. */
private val AFFIRMATIVE = Regex(
  "ok|okay|yes|continue|next|done|proceed|ja|weiter|fertig|oui|continuer|terminer|sì|continua|fine|sí|continuar|" +
    "да|ок|далее|продолжить|готово|evet|tamam|devam|네|예|확인|계속|다음|완료|はい|続行|次へ|完了|是|确定|確定|继续|繼續|完成",
  RegexOption.IGNORE_CASE
)

/** Settings page titles that grant power over the phone. Localised names come from Settings itself. */
private val GUARDED_TITLES = Regex(
  "accessibility|(app )?permissions?|permission manager|special (app )?access|install unknown apps|" +
    "(display|appear) (over|on top).*|device admin apps|notification access|usage access|modify system settings|" +
    "bedienungshilfen|accessibilité|accessibilità|accesibilidad|специальные возможности|erişilebilirlik|" +
    "접근성|권한|앱 권한|특별한 앱 액세스|ユーザー補助|権限|无障碍|無障礙|权限|權限",
  RegexOption.IGNORE_CASE
)
private val GUARDED_TITLE_RESOURCES = listOf(
  "accessibility_settings", "accessibility_settings_title", "app_permissions", "special_access",
  "install_other_apps", "manage_external_sources_title", "system_alert_window_settings",
  "manage_device_admin", "manage_notification_access_title", "usage_access", "write_settings"
)

internal fun looksSensitive(label: String): Boolean =
  label.length <= MAX_BUTTON_LABEL && SENSITIVE_WORDS.containsMatchIn(label)

internal fun isAffirmative(label: String): Boolean = AFFIRMATIVE.matches(label.trim())

/** `btnSend_now` reads as `btn Send now`. */
internal fun idWords(id: String): String =
  id.substringAfterLast('/').replace(Regex("(\\p{Ll})(\\p{Lu})"), "$1 $2").replace('_', ' ')

/** An action that must not happen. The message is written for the agent. */
class PhoneRefusal(message: String) : Exception(message)

/** What the phone shows, and which parts of it the agent may use. */
class PhoneScreen(private val service: AccessibilityService) {
  class Target(val label: String, val app: String, val sensitive: Boolean) {
    fun sameAs(other: Target) = label == other.label && app == other.app
  }

  val size: Point
    get() = Point().also {
      val display = service.getSystemService(DisplayManager::class.java).getDisplay(Display.DEFAULT_DISPLAY)
      @Suppress("DEPRECATION")
      display.getRealSize(it)
    }

  val foreground: String?
    get() = windows().let { all ->
      all.firstOrNull { it.isFocused && it.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD }
        ?: all.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }
    }?.root?.packageName?.toString()

  fun requireUnlocked() {
    if (!service.getSystemService(PowerManager::class.java).isInteractive) {
      throw PhoneRefusal("The phone's screen is off. Ask the user to wake and unlock it.")
    }
    if (service.getSystemService(KeyguardManager::class.java).isKeyguardLocked) {
      throw PhoneRefusal("The phone is locked. Ask the user to unlock it.")
    }
  }

  fun requireOpenToAgent() {
    val settings = settingsPackages()
    for (window in windows()) {
      val root = window.root ?: continue
      val app = root.packageName?.toString() ?: continue
      val guarded = app.contains("permission") || app.contains("accessibility") || app == "com.lbe.security.miui" ||
        (app in settings && isGuardedSettingsPage(window, root, app))
      if (guarded) {
        throw PhoneRefusal(
          "This is a permission or accessibility screen, which only the user may operate. Use back or home, or ask the user."
        )
      }
    }
  }

  /** Visible text and controls, topmost window first. */
  fun describe(): JSONObject {
    val size = size
    val items = JSONArray()
    for (window in windows()) {
      val keyboard = window.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD
      val shown = keyboard || window.type == AccessibilityWindowInfo.TYPE_APPLICATION ||
        (window.type == AccessibilityWindowInfo.TYPE_SYSTEM && (window.isFocused || window.isActive))
      if (shown) window.root?.let { Reader(size, items, keyboard).read(it, false) }
    }
    return JSONObject()
      .put("package", foreground ?: JSONObject.NULL)
      .put("width", size.x)
      .put("height", size.y)
      .put("items", items)
      .put("truncated", items.length() >= MAX_ITEMS)
  }

  /** The control a tap would hit. */
  fun target(x: Int, y: Int): Target {
    val (window, root) = windowAt(x, y)
    val app = root.packageName?.toString().orEmpty()
    if (app == service.packageName) {
      throw PhoneRefusal("The Gajae app is in front. Tapping and typing inside it are blocked; open another app first.")
    }
    val bounds = Rect()
    val hits = nodes(root).filter { node ->
      node.getBoundsInScreen(bounds)
      bounds.contains(x, y)
    }
    val control = hits.filter(::isControl).minByOrNull { node ->
      node.getBoundsInScreen(bounds)
      bounds.width().toLong() * bounds.height()
    }
    val touched = listOfNotNull(control) + hits.filter { it.childCount == 0 && it != control }
    val labels = (control?.let(::nodes).orEmpty() + touched).mapNotNull(::label).distinct()
    val ids = touched.mapNotNull { it.viewIdResourceName }.map(::idWords)
    val sensitive = (labels + ids).any(::looksSensitive) ||
      (labels.any(::isAffirmative) && nodes(root).mapNotNull(::label).any(::looksSensitive)) ||
      // The keyboard's action key can send a message, and not every keyboard names its keys.
      (window.type == AccessibilityWindowInfo.TYPE_INPUT_METHOD && labels.isEmpty())
    return Target((labels.firstOrNull() ?: ids.firstOrNull()).orEmpty().take(60), app, sensitive)
  }

  /** Keyboard gestures reach the focused field, so they follow the same rule as typing. */
  fun requireKeyboardAllowed(x: Int, y: Int) {
    if (windowAt(x, y).first.type != AccessibilityWindowInfo.TYPE_INPUT_METHOD) return
    service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let(::requireTypingAllowed)
  }

  fun textField(at: Point?): AccessibilityNodeInfo {
    val field = if (at == null) {
      service.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)
        ?: throw PhoneRefusal("No text field is focused. Tap one first.")
    } else {
      val bounds = Rect()
      nodes(windowAt(at.x, at.y).second).lastOrNull { node ->
        node.getBoundsInScreen(bounds)
        bounds.contains(at.x, at.y) && (node.isEditable || isSecret(node))
      } ?: throw PhoneRefusal("There is no text field at that position.")
    }
    requireTypingAllowed(field)
    if (!field.isEditable) throw PhoneRefusal("No text field is focused. Tap one first.")
    return field
  }

  private fun requireTypingAllowed(field: AccessibilityNodeInfo) {
    if (isSecret(field)) throw PhoneRefusal("This is a password field. Ask the user to fill it in.")
    if (field.packageName?.toString() == service.packageName) {
      throw PhoneRefusal("The Gajae app is in front. Tapping and typing inside it are blocked; open another app first.")
    }
  }

  private fun windows(): List<AccessibilityWindowInfo> {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) service.clearCache()
    return service.windows.filterNot { window ->
      window.type == AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY &&
        window.root.let { it == null || it.packageName?.toString() == service.packageName }
    }
  }

  private fun windowAt(x: Int, y: Int): Pair<AccessibilityWindowInfo, AccessibilityNodeInfo> {
    val bounds = Rect()
    val window = windows().firstOrNull {
      it.getBoundsInScreen(bounds)
      bounds.contains(x, y)
    }
    val root = window?.root
      ?: throw PhoneRefusal("Android does not show what is at that position. Read the screen and try again.")
    return window to root
  }

  private fun settingsPackages(): Set<String> {
    val handler = service.packageManager.resolveActivity(
      Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS), PackageManager.MATCH_DEFAULT_ONLY
    )
    return setOfNotNull("com.android.settings", handler?.activityInfo?.packageName)
  }

  /** Settings shows most pages in one activity, so the page is recognised by its title. */
  private fun isGuardedSettingsPage(window: AccessibilityWindowInfo, root: AccessibilityNodeInfo, app: String): Boolean {
    val resources = service.packageManager.getResourcesForApplication(app)
    val titles = GUARDED_TITLE_RESOURCES.mapNotNull { name ->
      @Suppress("DiscouragedApi")
      val id = resources.getIdentifier(name, "string", app)
      if (id == 0) null else resources.getString(id)
    }
    val services = service.getSystemService(AccessibilityManager::class.java).installedAccessibilityServiceList
      .map { it.resolveInfo.loadLabel(service.packageManager).toString() }
      .plus(service.getString(R.string.app_name))
      .filter { it.length >= 4 }
    // Rows that lead to a page are clickable; the title of the current page is not.
    return (listOfNotNull(window.title?.toString()) + headings(root)).any { text ->
      GUARDED_TITLES.matches(text) || titles.any { it.equals(text, ignoreCase = true) } ||
        services.any { text.contains(it, ignoreCase = true) }
    }
  }

  private fun headings(root: AccessibilityNodeInfo): List<String> {
    val found = mutableListOf<String>()
    var left = MAX_NODES
    fun visit(node: AccessibilityNodeInfo) {
      if (left-- <= 0 || !node.isVisibleToUser || isControl(node)) return
      label(node)?.let(found::add)
      node.paneTitle?.let { found += it.toString() }
      children(node).forEach(::visit)
    }
    visit(root)
    return found
  }

  private fun nodes(root: AccessibilityNodeInfo): List<AccessibilityNodeInfo> {
    val found = mutableListOf<AccessibilityNodeInfo>()
    fun visit(node: AccessibilityNodeInfo) {
      if (found.size >= MAX_NODES || !node.isVisibleToUser) return
      found += node
      children(node).forEach(::visit)
    }
    visit(root)
    return found
  }

  private fun children(node: AccessibilityNodeInfo) =
    (0 until node.childCount).asSequence().mapNotNull(node::getChild)

  private fun isControl(node: AccessibilityNodeInfo) =
    (node.isClickable || node.isLongClickable || node.isCheckable || node.isEditable) &&
      node.className?.toString() != "android.webkit.WebView"

  /** A revealed password loses its flag, but the field keeps its input type. */
  private fun isSecret(node: AccessibilityNodeInfo): Boolean {
    if (node.isPassword) return true
    val variation = node.inputType and InputType.TYPE_MASK_VARIATION
    return when (node.inputType and InputType.TYPE_MASK_CLASS) {
      InputType.TYPE_CLASS_TEXT -> variation == InputType.TYPE_TEXT_VARIATION_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD ||
        variation == InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD
      InputType.TYPE_CLASS_NUMBER -> variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD
      else -> false
    }
  }

  private fun label(node: AccessibilityNodeInfo): String? {
    if (isSecret(node)) return null
    return sequenceOf(node.text, node.contentDescription, node.hintText)
      .mapNotNull { it?.toString()?.replace(Regex("\\s+"), " ")?.trim() }
      .firstOrNull(String::isNotEmpty)
  }

  private inner class Reader(size: Point, private val items: JSONArray, private val keyboard: Boolean) {
    private val screen = Rect(0, 0, size.x, size.y)
    private var left = MAX_NODES

    /** [labelled] is set below a control that already carries its children's text. */
    fun read(node: AccessibilityNodeInfo, labelled: Boolean) {
      if (left-- <= 0 || items.length() >= MAX_ITEMS || !node.isVisibleToUser) return
      if (isSecret(node)) {
        add(node, "password", null)
        return
      }
      val control = isControl(node)
      if (control) {
        add(node, kind(node), label(node) ?: innerText(node))
      } else if (!labelled) {
        label(node)?.let { add(node, "text", it) }
      }
      children(node).forEach { read(it, labelled || control) }
    }

    private fun innerText(control: AccessibilityNodeInfo): String? {
      val parts = mutableListOf<String>()
      fun visit(node: AccessibilityNodeInfo) {
        if (parts.sumOf(String::length) > MAX_TEXT || !node.isVisibleToUser || isControl(node)) return
        label(node)?.let(parts::add)
        children(node).forEach(::visit)
      }
      children(control).forEach(::visit)
      return parts.distinct().joinToString(" | ").ifEmpty { null }
    }

    private fun kind(node: AccessibilityNodeInfo) = when {
      node.isEditable -> "field"
      node.isCheckable -> "toggle"
      else -> "button"
    }

    private fun add(node: AccessibilityNodeInfo, type: String, text: String?) {
      // Letter keys are noise: the agent types through the field instead.
      if (keyboard && (text == null || text.length < 2)) return
      val bounds = Rect()
      node.getBoundsInScreen(bounds)
      if (!bounds.intersect(screen)) return
      val item = JSONObject().put("type", type).put("x", bounds.centerX()).put("y", bounds.centerY())
      val name = text ?: node.viewIdResourceName?.takeIf { type != "password" }?.let(::idWords)
      if (name != null) item.put("text", name.take(MAX_TEXT))
      if (node.isCheckable) {
        @Suppress("DEPRECATION")
        item.put("checked", node.isChecked)
      }
      if (node.isSelected) item.put("selected", true)
      if (node.isFocused) item.put("focused", true)
      if (!node.isEnabled) item.put("disabled", true)
      items.put(item)
    }
  }
}
