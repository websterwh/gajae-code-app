//! Authenticated, pairing-code-free Rust desktop registration.
//!
//! The authorization for enrollment is a live HttpOnly Gajae OIDC session
//! cookie from the dedicated workspace WebView. A random native device key
//! is registered only over HTTPS. Neither secret enters the React/web UI.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    time::Duration,
};
use tauri::Manager;
use url::Url;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCredential {
    pub device_id: String,
    pub credential: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnrollmentRequest {
    device_id: String,
    name: String,
    os: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EnrollmentResponse {
    device: EnrolledDevice,
}

#[derive(Deserialize)]
struct EnrolledDevice {
    id: String,
    enabled: bool,
}

pub fn companion_ws_url(origin: &str) -> Result<String, String> {
    let mut url = Url::parse(origin).map_err(|e| e.to_string())?;
    match url.scheme() {
        "https" => url
            .set_scheme("wss")
            .map_err(|_| "Unsupported HTTPS URL".to_string())?,
        "http"
            if matches!(
                url.host_str(),
                Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
            ) =>
        {
            url.set_scheme("ws")
                .map_err(|_| "Unsupported local URL".to_string())?
        }
        _ => return Err("Remote companion requires HTTPS.".into()),
    }
    url.set_path("/remote");
    url.set_query(None);
    url.set_fragment(None);
    Ok(url.to_string())
}

pub fn companion_name() -> String {
    std::env::var("COMPUTERNAME")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            Command::new("hostname")
                .output()
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "Gajae Desktop".to_owned())
        .chars()
        .take(100)
        .collect()
}

pub fn credential_path(config_dir: &Path, origin: &str) -> PathBuf {
    // Never reuse a device bearer credential across independent Gajae servers.
    // Hostnames can contain file-unsafe characters; hash their normalized origin.
    let digest = Sha256::digest(origin.as_bytes());
    config_dir.join(format!("remote-device-{digest:x}.json"))
}

pub fn read_credential(path: &Path) -> Option<DeviceCredential> {
    let saved: DeviceCredential = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if saved.device_id.is_empty() || saved.credential.len() < 32 {
        return None;
    }
    Some(saved)
}

pub fn write_credential(path: &Path, device: &DeviceCredential) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid device credential path")?;
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let bytes = serde_json::to_vec(device).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::{
            io::Write,
            os::unix::fs::{OpenOptionsExt, PermissionsExt},
        };
        let mut file = fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)
            .map_err(|e| e.to_string())?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
        file.write_all(&bytes).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())
}

/// Read HttpOnly cookies in Rust; cookie getters must not run synchronously in
/// a Tauri command on Windows, where WebView2 can deadlock the UI thread.
pub(crate) async fn authenticated_cookie(
    app: &tauri::AppHandle,
    origin: &str,
) -> Result<String, String> {
    let workspace = app
        .get_webview_window("workspace")
        .ok_or("Open your Gajae workspace and sign in first.")?;
    let url = Url::parse(origin).map_err(|e| e.to_string())?;
    let cookies = tauri::async_runtime::spawn_blocking(move || workspace.cookies_for_url(url))
        .await
        .map_err(|e| format!("Cannot read desktop sign-in session: {e}"))?
        .map_err(|e| format!("Cannot read desktop sign-in session: {e}"))?;
    let token = cookies
        .iter()
        .find(|cookie| cookie.name() == "gajae_oidc_session")
        .map(|cookie| cookie.value().to_string())
        .ok_or("Sign in to Gajae with Pocket ID before enabling remote control.")?;
    // Gajae session credentials are 32-byte random tokens encoded as base64url.
    if token.len() != 43
        || !token
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'-')
    {
        return Err("Unexpected Gajae sign-in cookie format.".into());
    }
    Ok(token)
}

pub async fn enroll(
    app: &tauri::AppHandle,
    origin: &str,
    secret_path: &Path,
) -> Result<DeviceCredential, String> {
    let safe_origin = crate::config::server_url(origin)?;
    let cookie = authenticated_cookie(app, &safe_origin).await?;
    let credential = read_credential(secret_path).unwrap_or_else(|| {
        // Two independently generated v4 UUID byte arrays supply 244 bits
        // of entropy and a 43-character base64url bearer credential.
        let mut bytes = [0u8; 32];
        bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        DeviceCredential {
            device_id: uuid::Uuid::new_v4().to_string(),
            credential: URL_SAFE_NO_PAD.encode(bytes),
        }
    });
    let mut url = Url::parse(&safe_origin).map_err(|e| e.to_string())?;
    url.set_path("/api/automation/remote-computers/enroll");
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .post(url)
        .header("Cookie", format!("gajae_oidc_session={cookie}"))
        .header("X-Gajae-Desktop-Enrollment", "1")
        .header("X-Gajae-Device-Credential", &credential.credential)
        .json(&EnrollmentRequest {
            device_id: credential.device_id.clone(),
            name: companion_name(),
            os: std::env::consts::OS.to_owned(),
        })
        .send()
        .await
        .map_err(|e| format!("Could not contact Gajae server: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Desktop enrollment refused by Gajae (HTTP {}). Ensure OIDC sign-in is active.",
            response.status()
        ));
    }
    let body: EnrollmentResponse = response
        .json()
        .await
        .map_err(|_| "Invalid device-enrollment response from Gajae".to_owned())?;
    if !body.device.enabled || body.device.id != credential.device_id {
        return Err("Gajae returned an invalid desktop device authorization.".into());
    }
    write_credential(secret_path, &credential)?;
    Ok(credential)
}

/// Revoke the device on the server whenever possible. If offline, the caller
/// must still stop the local companion first so no remote command can run.
pub async fn revoke(
    app: &tauri::AppHandle,
    origin: &str,
    secret_path: &Path,
) -> Result<(), String> {
    let Some(device) = read_credential(secret_path) else {
        return Ok(());
    };
    let server = crate::config::server_url(origin)?;
    let cookie = authenticated_cookie(app, &server).await?;
    let mut url = Url::parse(&server).map_err(|e| e.to_string())?;
    url.set_path(&format!(
        "/api/automation/remote-computers/{}",
        device.device_id
    ));
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let response = client
        .delete(url)
        .header("Cookie", format!("gajae_oidc_session={cookie}"))
        .send()
        .await
        .map_err(|e| format!("Cannot revoke remote access while disconnected: {e}"))?;
    if response.status() != reqwest::StatusCode::NO_CONTENT {
        return Err(format!("Remote control stopped locally, but server revocation returned HTTP {}. Revoke this computer in Gajae Settings when online.", response.status()));
    }
    fs::remove_file(secret_path).map_err(|e| {
        format!("Server access revoked, but local device credential could not be removed: {e}")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_urls_become_scoped_outbound_websocket_urls() {
        assert_eq!(
            companion_ws_url("https://gjc.example.com/").unwrap(),
            "wss://gjc.example.com/remote"
        );
        assert_eq!(
            companion_ws_url("http://localhost:3005/").unwrap(),
            "ws://localhost:3005/remote"
        );
        assert!(companion_ws_url("http://example.com/").is_err());
    }
    #[test]
    fn invalid_bearer_state_is_never_reused() {
        let filename =
            std::env::temp_dir().join(format!("gajae-invalid-device-{}.json", std::process::id()));
        fs::write(
            &filename,
            br#"{"deviceId":"some-id","credential":"not-secure"}"#,
        )
        .unwrap();
        assert!(read_credential(&filename).is_none());
        fs::remove_file(filename).unwrap();
    }
}
