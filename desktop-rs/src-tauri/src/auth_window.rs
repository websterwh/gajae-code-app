//! Unprivileged native authentication window shared by desktop entry points.
use std::time::Duration;
use tauri::{Manager, WebviewUrl};

pub(crate) fn open_auth_window(app: &tauri::AppHandle, authorize: url::Url) -> Result<(), String> {
    let handle = app.clone();
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    app.run_on_main_thread(move || {
        let result = (|| -> Result<(), String> {
            if let Some(old) = handle.get_webview_window("desktop-auth") {
                old.close().map_err(|e| e.to_string())?;
            }
            tauri::WebviewWindowBuilder::new(
                &handle,
                "desktop-auth",
                WebviewUrl::External(authorize),
            )
            .title("Sign in to Gajae")
            .inner_size(640., 760.)
            .on_navigation(|url| {
                matches!(url.scheme(), "https" | "http")
                    && url.username().is_empty()
                    && url.password().is_none()
            })
            .build()
            .map_err(|e| e.to_string())?;
            Ok(())
        })();
        let _ = tx.send(result);
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|_| "Could not open the authentication window".to_owned())?
}

pub(crate) fn close_auth_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("desktop-auth") {
        let _ = window.close();
    }
}
