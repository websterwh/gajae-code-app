//! Authenticated, native OS notifications using Gajae's existing desktop
//! notification WebSocket channel. No browser-supplied Tauri IPC or polling.
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::{fs, path::Path, time::Duration};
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

fn endpoint_id(settings_file: &Path) -> Result<String, String> {
    // This must be random per installation, not a hash of the username and
    // settings path: two laptops can share that path and must both receive
    // notifications instead of replacing one another's endpoint.
    let parent = settings_file.parent().ok_or("Invalid settings path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let state_path = parent.join("desktop-notification-id");
    let stored = fs::read_to_string(&state_path)
        .ok()
        .and_then(|text| uuid::Uuid::parse_str(text.trim()).ok());
    let id = if let Some(value) = stored {
        value
    } else {
        let created = uuid::Uuid::new_v4();
        fs::write(&state_path, created.to_string()).map_err(|e| e.to_string())?;
        created
    };
    Ok(format!("gajae-rust-desktop-{id}"))
}

async fn connection_cookie(app: &AppHandle, origin: &str, local: bool) -> Result<String, String> {
    let state = app.state::<AppState>();
    if state.active_connection().as_ref() != Some(&(origin.to_owned(), local)) {
        return Err("Connection changed".into());
    }
    if local {
        let guard = state
            .local
            .lock()
            .map_err(|_| "Local runtime unavailable")?;
        let runtime = guard
            .as_ref()
            .filter(|r| r.origin == origin)
            .ok_or("Local runtime unavailable")?;
        return Ok(format!("gajae_desktop_api_key={}", runtime.key));
    }
    Ok(format!(
        "gajae_oidc_session={}",
        remote::authenticated_cookie(app, origin).await?
    ))
}

async fn connect_once(
    app: &AppHandle,
    origin: &str,
    local: bool,
    identity: &str,
) -> Result<(), String> {
    // Read the HttpOnly OIDC cookie from the OS webview inside Rust only.
    // The worker is never granted a credential by the untrusted web page.
    let cookie = connection_cookie(app, origin, local).await?;
    let url = ws_address(origin)?;
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|e| e.to_string())?;
    request.headers_mut().insert(
        "Cookie",
        HeaderValue::from_str(&cookie).map_err(|_| "Invalid session cookie".to_owned())?,
    );
    request.headers_mut().insert(
        "Origin",
        HeaderValue::from_str(
            &Url::parse(origin)
                .map_err(|e| e.to_string())?
                .origin()
                .ascii_serialization(),
        )
        .map_err(|_| "Invalid origin")?,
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
    // An idle socket may outlive a logout, cookie rotation or server change.
    // Check before delivery as well as while idle, including after reconnect.
    loop {
        let next = tokio::time::timeout(Duration::from_secs(30), socket.next()).await;
        let current = app.state::<AppState>().active_connection();
        if current.as_ref() != Some(&(origin.to_owned(), local)) {
            break;
        }
        let frame = match next {
            Ok(Some(frame)) => frame,
            Ok(None) => break,
            Err(_) => {
                if connection_cookie(app, origin, local).await.as_deref() != Ok(cookie.as_str()) {
                    break;
                }
                continue;
            }
        };
        match frame {
            Ok(Message::Text(contents)) => {
                if let Some((title, body)) = browser_notification(contents.as_ref()) {
                    if connection_cookie(app, origin, local).await.as_deref() != Ok(cookie.as_str())
                    {
                        break;
                    }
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
            if let Some((origin, local)) = state.active_connection() {
                if let Ok(id) = endpoint_id(&state.path) {
                    // Never log session cookies, upstream WebSocket responses,
                    // or device bearer credentials on a failed handshake.
                    let _ = connect_once(&app, &origin, local, &id).await;
                }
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
    fn notification_channel_is_authenticated_and_endpoints_are_per_install() {
        assert_eq!(
            ws_address("https://gjc.example.com/").unwrap().as_str(),
            "wss://gjc.example.com/desktop-notifications"
        );
        let first = std::env::temp_dir().join(format!("gajae-notify-a-{}", uuid::Uuid::new_v4()));
        let second = std::env::temp_dir().join(format!("gajae-notify-b-{}", uuid::Uuid::new_v4()));
        let a = endpoint_id(&first.join("settings.json")).unwrap();
        assert_eq!(
            a,
            endpoint_id(&first.join("settings.json")).unwrap(),
            "same installation keeps a stable notification endpoint"
        );
        assert_ne!(
            a,
            endpoint_id(&second.join("settings.json")).unwrap(),
            "different installations cannot replace each other"
        );
        fs::remove_dir_all(first).unwrap();
        fs::remove_dir_all(second).unwrap();
    }
}
