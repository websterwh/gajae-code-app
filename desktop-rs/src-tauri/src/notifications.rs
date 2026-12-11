//! Authenticated, native OS notifications using Gajae's existing desktop
//! notification WebSocket channel. No browser-supplied Tauri IPC or polling.
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;
use tauri::{AppHandle, Manager};
use tauri_plugin_notification::NotificationExt;
use tokio_tungstenite::{
    connect_async,
    tungstenite::{client::IntoClientRequest, http::HeaderValue, Message},
};
use url::Url;

use crate::{remote, AppState};

const RECONNECT_DELAY: Duration = Duration::from_secs(45);

#[derive(Debug, Deserialize)]
struct NotificationFrame {
    #[serde(rename = "type")]
    kind: String,
    payload: Option<NotificationPayload>,
}

#[derive(Debug, Deserialize)]
struct NotificationPayload {
    title: Option<String>,
    body: Option<String>,
}

fn browser_notification(input: &str) -> Option<(String, String)> {
    if input.len() > 16_384 {
        return None;
    }
    let frame: NotificationFrame = serde_json::from_str(input).ok()?;
    if frame.kind != "notification" {
        return None;
    }
    let payload = frame.payload?;
    let title = payload.title?.trim().chars().take(100).collect::<String>();
    let body = payload.body?.trim().chars().take(600).collect::<String>();
    if title.is_empty() || body.is_empty() {
        return None;
    }
    Some((title, body))
}

fn ws_address(origin: &str) -> Result<Url, String> {
    let mut url = Url::parse(&remote::companion_ws_url(origin)?).map_err(|e| e.to_string())?;
    url.set_path("/desktop-notifications");
    Ok(url)
}

fn endpoint_id(origin: &str, path: &std::path::Path) -> String {
    // Stable on one installed desktop, never a login credential or a provider
    // account id. The server scopes this endpoint to the authenticated user.
    let digest = Sha256::digest(format!("{}:{}", origin, path.display()).as_bytes());
    format!("gajae-rust-desktop-{digest:x}")
}

async fn connect_once(app: &AppHandle, origin: &str, identity: &str) -> Result<(), String> {
    // Read the HttpOnly OIDC cookie from the OS webview inside Rust only.
    // The worker is never granted a credential by the untrusted web page.
    let cookie = remote::authenticated_cookie(app, origin).await?;
    let url = ws_address(origin)?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|e| e.to_string())?;
    request.headers_mut().insert(
        "Cookie",
        HeaderValue::from_str(&format!("gajae_oidc_session={cookie}"))
            .map_err(|_| "Invalid session cookie".to_owned())?,
    );
    let (mut socket, _) = connect_async(request)
        .await
        .map_err(|e| format!("Notification channel connection failed: {e}"))?;
    let hello = serde_json::json!({
        "type": "register", "deviceId": identity, "label": "Gajae Desktop",
        "platform": std::env::consts::OS, "appVersion": env!("CARGO_PKG_VERSION"),
    });
    socket
        .send(Message::Text(hello.to_string().into()))
        .await
        .map_err(|e| e.to_string())?;
    while let Some(frame) = socket.next().await {
        match frame {
            Ok(Message::Text(contents)) => {
                if let Some((title, body)) = browser_notification(contents.as_ref()) {
                    // Notification permission is controlled by the OS and the
                    // user's notification preferences on the Gajae server.
                    let _ = app
                        .notification()
                        .builder()
                        .title(&title)
                        .body(&body)
                        .show();
                }
            }
            Ok(Message::Close(_)) | Err(_) => break,
            _ => {}
        }
    }
    Ok(())
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        loop {
            let state = app.state::<AppState>();
            let server = state
                .settings
                .lock()
                .ok()
                .and_then(|s| s.server_url.clone());
            if let Some(origin) = server {
                let id = endpoint_id(&origin, &state.path);
                // Never log OIDC session cookies, upstream WebSocket response
                // bodies, or device bearer credentials on a failed handshake.
                let _ = connect_once(&app, &origin, &id).await;
            }
            tokio::time::sleep(RECONNECT_DELAY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_constrained_native_notification_events() {
        assert_eq!(
            browser_notification(
                r#"{"type":"notification","payload":{"title":"  Task done  ","body":" Output is ready "}}"#
            ),
            Some(("Task done".into(), "Output is ready".into()))
        );
        assert!(browser_notification(r#"{"type":"registered","deviceId":"abc"}"#).is_none());
        assert!(browser_notification(
            r#"{"type":"notification","payload":{"title":"","body":"hello"}}"#
        )
        .is_none());
        assert!(browser_notification(
            r#"{"type":"notification","payload":{"title":"hello","body":""}}"#
        )
        .is_none());
    }
    #[test]
    fn notification_channel_is_authenticated_and_origin_scoped() {
        assert_eq!(
            ws_address("https://gjc.example.com/").unwrap().as_str(),
            "wss://gjc.example.com/desktop-notifications"
        );
        assert_ne!(
            endpoint_id("https://one.example/", std::path::Path::new("/tmp/a")),
            endpoint_id("https://two.example/", std::path::Path::new("/tmp/a"))
        );
    }
}
