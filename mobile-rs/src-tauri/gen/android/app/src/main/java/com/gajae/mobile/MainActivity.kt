package com.gajae.mobile

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

private const val PAGE = "gajae.page"

class MainActivity : TauriActivity() {
  private var webView: WebView? = null
  private var page: String? = null

  /**
   * The intent to act on. Android repeats the one that first opened the app when it
   * brings a discarded app back, which would reopen a notification tapped long ago.
   */
  var freshIntent: Intent? = null
    private set

  /** The page that was open when Android discarded the app, once. Null after the user closed it. */
  fun takePage(): String? = page.also { page = null }

  override fun onCreate(savedInstanceState: Bundle?) {
    page = savedInstanceState?.getString(PAGE)
    if (savedInstanceState == null) freshIntent = intent
    // Back leaves an app opened from the launcher running, but would finish one opened from
    // a notification and lose its page. Added first, so going back in the page comes before it.
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(!intent.hasCategory(Intent.CATEGORY_LAUNCHER)) {
      override fun handleOnBackPressed() {
        moveTaskToBack(true)
      }
    })
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Keep the page clear of the system bars, cutouts and the keyboard.
    ViewCompat.setOnApplyWindowInsetsListener(findViewById<View>(android.R.id.content)) { view, insets ->
      val area = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      view.setPadding(area.left, area.top, area.right, area.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onWebViewCreate(webView: WebView) {
    this.webView = webView
  }

  override fun onSaveInstanceState(outState: Bundle) {
    super.onSaveInstanceState(outState)
    // Until the server's page has loaded, the page still to be reopened is the current one.
    outState.putString(PAGE, page ?: webView?.url?.let(Uri::parse)?.takeIf { it.host != "tauri.localhost" }?.path)
  }

  override fun onNewIntent(intent: Intent) {
    freshIntent = intent
    super.onNewIntent(intent)
  }

  override fun onResume() {
    super.onResume()
    SessionNotifications.isForeground = true
  }

  override fun onPause() {
    SessionNotifications.isForeground = false
    super.onPause()
  }
}
