//! Authenticated, pairing-code-free Rust desktop registration.
//!
//! The native credential and its independent renewal proof are stored only in
//! the operating system credential vault. The child companion receives a
//! separate short-lived access-only file with no renewal or browser tokens.
#[path = "credential_vault.rs"]
mod credential_vault;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::OnceLock,
    time::Duration,
};
use tauri::Manager;
use url::Url;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCredential {
    pub device_id: String,
    pub credential: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renewal: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub access_expires_at: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub renewal_expires_at: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProtectedRecord {
    version: u8,
    active: DeviceCredential,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    staged: Option<DeviceCredential>,
    #[serde(default)]
    needs_rotation: bool,
}

impl ProtectedRecord {
    fn single(active: DeviceCredential) -> Self {
        Self {
            version: 1,
            active,
            staged: None,
            needs_rotation: false,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEnrollmentRequest<'a> {
    device_id: &'a str,
    name: String,
    os: &'a str,
    exchange_hash: String,
    access_hash: String,
    renewal_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    legacy_credential_hash: Option<&'a str>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEnrollmentStarted {
    request_id: String,
    authorize_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEnrollmentExchange<'a> {
    request_id: &'a str,
    verifier: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrowserEnrollmentCompleted {
    device: EnrolledDevice,
    access_expires_at: u64,
    renewal_expires_at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenewedCredential {
    access_expires_at: u64,
    renewal_expires_at: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopSessionTicket {
    bootstrap_url: String,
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

fn random_secret() -> String {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

fn digest(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))
}

fn native_endpoint(origin: &str, endpoint: &str) -> Result<Url, String> {
    let normalized = crate::config::server_url(origin)?;
    let mut url = Url::parse(&normalized).map_err(|e| e.to_string())?;
    url.set_path(endpoint);
    Ok(url)
}

fn native_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())
}

fn new_native_device_with_id(
    preferred_device_id: Option<&str>,
) -> Result<DeviceCredential, String> {
    let device_id = match preferred_device_id {
        Some(value) => uuid::Uuid::parse_str(value)
            .map_err(|_| "Saved native device identity is invalid; clear it before re-enrolling.")?
            .to_string(),
        None => uuid::Uuid::new_v4().to_string(),
    };
    Ok(DeviceCredential {
        device_id,
        credential: random_secret(),
        renewal: Some(random_secret()),
        access_expires_at: None,
        renewal_expires_at: None,
    })
}

pub fn credential_path(config_dir: &Path, origin: &str) -> PathBuf {
    // Never reuse a device bearer credential across independent Gajae servers.
    // Hostnames can contain file-unsafe characters; hash their normalized origin.
    let digest = Sha256::digest(origin.as_bytes());
    config_dir.join(format!("remote-device-{digest:x}.json"))
}

fn vault_account(path: &Path) -> String {
    digest(&path.to_string_lossy())
}

fn native_credential_path(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    let Some(digest) = name
        .strip_prefix("remote-device-")
        .and_then(|name| name.strip_suffix(".json"))
    else {
        return false;
    };
    digest.len() == 64 && digest.bytes().all(|value| value.is_ascii_hexdigit())
}

fn pending_revoke_path(path: &Path) -> PathBuf {
    path.with_extension("revoked")
}

fn is_pending_revoke(path: &Path) -> bool {
    pending_revoke_path(path).exists()
}

fn mark_revocation(path: &Path, acknowledged: bool) -> Result<(), String> {
    credential_vault::write_atomic(
        &pending_revoke_path(path),
        if acknowledged {
            b"server-revoked"
        } else {
            b"pending-revocation"
        },
    )
}

fn revoke_acknowledged(path: &Path) -> bool {
    fs::read(pending_revoke_path(path)).is_ok_and(|contents| contents == b"server-revoked")
}

fn remove_revocation_marker(path: &Path) -> Result<(), String> {
    match fs::remove_file(pending_revoke_path(path)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Could not remove desktop revocation marker.".into()),
    }
}

fn complete_local_revocation(path: &Path) -> Result<(), String> {
    credential_vault::delete(&vault_account(path), path)?;
    clear_companion_credential(path)?;
    match fs::remove_file(path) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => return Err("Could not erase legacy desktop authorization.".into()),
    }
    remove_revocation_marker(path)
}

fn credential_is_valid(value: &DeviceCredential) -> bool {
    uuid::Uuid::parse_str(&value.device_id).is_ok()
        && is_native_secret(&value.credential)
        && value
            .renewal
            .as_ref()
            .is_none_or(|value| is_native_secret(value))
}

fn deserialize_record(data: &[u8]) -> Result<ProtectedRecord, String> {
    let record: ProtectedRecord = serde_json::from_slice(data)
        .map_err(|_| "Protected desktop authorization is corrupted.".to_owned())?;
    if record.version != 1
        || !credential_is_valid(&record.active)
        || record.staged.as_ref().is_some_and(|next| {
            !credential_is_valid(next)
                || next.device_id != record.active.device_id
                || next.renewal.is_none()
        })
    {
        return Err("Protected desktop authorization has invalid credentials.".into());
    }
    Ok(record)
}

fn remove_legacy_temporary(path: &Path) -> Result<(), String> {
    // Older versions wrote the native renewal proof to this predictable
    // plaintext temporary filename before atomically renaming it.
    match fs::remove_file(path.with_extension("json.tmp")) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Could not erase obsolete plaintext credential temporary file.".into()),
    }
}

fn store_record(path: &Path, record: &ProtectedRecord) -> Result<(), String> {
    if !native_credential_path(path) {
        return Err("Refusing to store an OS credential under an untrusted file path.".into());
    }
    let contents = serde_json::to_vec(record).map_err(|_| "Invalid protected credential.")?;
    credential_vault::write(&vault_account(path), path, &contents)?;
    // A previous release kept renewal secrets in JSON. Once the protected
    // write succeeds, remove that legacy file. Never fall back to it.
    match fs::remove_file(path) {
        Ok(()) => (),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => (),
        Err(_) => {
            return Err(
                "Credential secured in OS vault, but legacy plaintext file could not be deleted."
                    .into(),
            )
        }
    }
    remove_legacy_temporary(path)
}

fn load_record(path: &Path) -> Result<Option<ProtectedRecord>, String> {
    if !native_credential_path(path) {
        return Ok(None);
    }
    if let Some(contents) = credential_vault::read(&vault_account(path), path)? {
        let record = deserialize_record(&contents)?;
        // Recovery from a partially completed migration. A legacy plaintext
        // file must not survive merely because the app already has vault data.
        if fs::symlink_metadata(path).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return Err("Refusing a redirected legacy credential file.".into());
        }
        if path.exists() {
            fs::remove_file(path)
                .map_err(|_| "Could not erase old plaintext credential file.".to_owned())?;
        }
        remove_legacy_temporary(path)?;
        return Ok(Some(record));
    }
    let metadata = match fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            remove_legacy_temporary(path)?;
            return Ok(None);
        }
        Err(_) => return Err("Could not inspect legacy desktop authorization.".into()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() {
        return Err("Refusing unexpected legacy authorization file.".into());
    }
    let old: DeviceCredential = serde_json::from_slice(
        &fs::read(path).map_err(|_| "Could not read legacy desktop authorization.")?,
    )
    .map_err(|_| "Legacy desktop authorization is corrupted.")?;
    if !credential_is_valid(&old) {
        return Err("Legacy desktop authorization has invalid credentials.".into());
    }
    // Migrating old native JSON must force renewal to invalidate any copies
    // left in filesystem backups; a fail-closed vault refuses the migration.
    let mut record = ProtectedRecord::single(old);
    record.needs_rotation = record.active.renewal.is_some();
    store_record(path, &record)?;
    Ok(Some(record))
}

/// Unlike the legacy Option-only API, this preserves a locked/unavailable OS
/// vault error so callers never initiate enrollment while saved proof exists.
pub fn read_credential_checked(path: &Path) -> Result<Option<DeviceCredential>, String> {
    if is_pending_revoke(path) {
        return Err(
            "This installation is pending server revocation; retry disabling remote control."
                .into(),
        );
    }
    let Some(record) = load_record(path)? else {
        return Ok(None);
    };
    if record.staged.is_some() {
        return Err("A desktop credential renewal is incomplete; reconnect to recover it.".into());
    }
    Ok(Some(record.active))
}

/// A companion only needs the short-lived access bearer. Its --state JSON
/// must not expose the independent renewal proof that can authorize fresh
/// workspace sessions. The file is per-origin and sibling to the private
/// Tauri credential, so existing server switching remains isolated.
pub fn companion_credential_path(secret_path: &Path) -> PathBuf {
    secret_path.with_extension("companion.json")
}

pub fn sync_companion_credential(secret_path: &Path) -> Result<PathBuf, String> {
    let native =
        read_credential_checked(secret_path)?.ok_or("No valid desktop authorization is saved.")?;
    if native.renewal.is_some()
        && native
            .access_expires_at
            .is_none_or(|expiry| expiry <= current_epoch_ms())
    {
        return Err("Desktop access must be renewed before launching the companion.".into());
    }
    let limited = DeviceCredential {
        device_id: native.device_id,
        credential: native.credential,
        renewal: None,
        access_expires_at: None,
        renewal_expires_at: None,
    };
    let path = companion_credential_path(secret_path);
    let bytes = serde_json::to_vec(&limited)
        .map_err(|_| "Cannot encode access-only companion credential.".to_owned())?;
    credential_vault::write_atomic(&path, &bytes)?;
    Ok(path)
}

fn clear_companion_credential(secret_path: &Path) -> Result<(), String> {
    match fs::remove_file(companion_credential_path(secret_path)) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!(
            "Could not erase retired companion authorization: {error}"
        )),
    }
}

pub fn read_credential(path: &Path) -> Option<DeviceCredential> {
    read_credential_checked(path).ok().flatten()
}

fn is_native_secret(value: &str) -> bool {
    value.len() == 43
        && value
            .bytes()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == b'_' || ch == b'-')
}

/// Convert the old companion bearer into a one-time migration proof. The raw
/// bearer is never sent to Gajae, persisted in the native vault, or forwarded
/// to the browser; the server compares this digest with its existing hash and
/// immediately replaces that legacy credential during an approved migration.
pub(crate) fn legacy_credential_hash(value: &str) -> Option<String> {
    is_native_secret(value).then(|| digest(value))
}

/// A real Pocket ID session is approved in the user's system browser. The
/// handshake stores only SHA-256 proofs on the server until the user confirms
/// this exact installation. Fresh bearer credentials never enter browser JS.
async fn enroll_with_browser_for_device(
    origin: &str,
    secret_path: &Path,
    preferred_device_id: Option<&str>,
    legacy_credential_hash: Option<&str>,
) -> Result<DeviceCredential, String> {
    enroll_with_opener_for_device(
        origin,
        secret_path,
        preferred_device_id,
        legacy_credential_hash,
        crate::auth_window::open_system_browser,
    )
    .await
}

// Only the non-secret authorization URL crosses into the system browser,
// keeping OIDC cookies and identity-provider content outside privileged
// workspace WebViews while allowing the same protocol in loopback tests.
#[cfg_attr(test, allow(dead_code))] // Exercised by the standalone session_probe example.
#[allow(dead_code)] // Exercised by the standalone session_probe example.
pub(crate) async fn enroll_with_opener(
    origin: &str,
    secret_path: &Path,
    open: impl FnOnce(Url, Url) -> Result<(), String>,
) -> Result<DeviceCredential, String> {
    enroll_with_opener_for_device(origin, secret_path, None, None, open).await
}

async fn enroll_with_opener_for_device(
    origin: &str,
    secret_path: &Path,
    preferred_device_id: Option<&str>,
    legacy_credential_hash: Option<&str>,
    open: impl FnOnce(Url, Url) -> Result<(), String>,
) -> Result<DeviceCredential, String> {
    let device = new_native_device_with_id(preferred_device_id)?;
    let verifier = random_secret();
    let client = native_client()?;
    let started = client
        .post(native_endpoint(origin, "/api/auth/oidc/desktop/start")?)
        .header("X-Gajae-Desktop-Client", "1")
        .json(&BrowserEnrollmentRequest {
            device_id: &device.device_id,
            name: companion_name(),
            os: std::env::consts::OS,
            exchange_hash: digest(&verifier),
            access_hash: digest(&device.credential),
            renewal_hash: digest(
                device
                    .renewal
                    .as_deref()
                    .ok_or("Missing native renewal secret")?,
            ),
            legacy_credential_hash,
        })
        .send()
        .await
        .map_err(|e| format!("Could not start Pocket ID sign-in: {e}"))?;
    let response = browser_exchange(origin, started, &verifier, open).await?;
    let completed: BrowserEnrollmentCompleted = response
        .json()
        .await
        .map_err(|_| "Gajae returned an invalid desktop authorization result.".to_owned())?;
    if completed.device.id != device.device_id || !completed.device.enabled {
        return Err("Gajae returned a mismatched desktop authorization.".into());
    }
    let mut ready = device;
    ready.access_expires_at = Some(completed.access_expires_at);
    ready.renewal_expires_at = Some(completed.renewal_expires_at);
    write_credential(secret_path, &ready)?;
    Ok(ready)
}

pub(crate) async fn sign_in_with_opener(
    origin: &str,
    open: impl FnOnce(Url, Url) -> Result<(), String>,
) -> Result<Url, String> {
    let verifier = random_secret();
    let started = native_client()?
        .post(native_endpoint(origin, "/api/auth/oidc/desktop/sign-in")?)
        .header("X-Gajae-Desktop-Client", "1")
        .json(&serde_json::json!({
            "name": companion_name(), "os": std::env::consts::OS, "exchangeHash": digest(&verifier)
        }))
        .send()
        .await
        .map_err(|_| "Could not reach the Gajae sign-in service.")?;
    let ticket: DesktopSessionTicket = browser_exchange(origin, started, &verifier, open)
        .await?
        .json()
        .await
        .map_err(|_| "Invalid desktop sign-in ticket.")?;
    // Only the configured server may receive the single-use ticket.
    if !ticket
        .bootstrap_url
        .starts_with("/api/auth/oidc/desktop/bootstrap?ticket=")
    {
        return Err("Unexpected desktop sign-in destination.".into());
    }
    Url::parse(&crate::config::server_url(origin)?)
        .and_then(|base| base.join(&ticket.bootstrap_url))
        .map_err(|_| "Invalid desktop sign-in destination.".to_owned())
}

async fn browser_exchange(
    origin: &str,
    started: reqwest::Response,
    verifier: &str,
    open: impl FnOnce(Url, Url) -> Result<(), String>,
) -> Result<reqwest::Response, String> {
    let client = native_client()?;
    if started.status() != reqwest::StatusCode::CREATED {
        return Err(format!(
            "Gajae could not start desktop authorization (HTTP {}).",
            started.status()
        ));
    }
    let flow: BrowserEnrollmentStarted = started
        .json()
        .await
        .map_err(|_| "Gajae returned an invalid desktop sign-in request.".to_owned())?;
    let expected = Url::parse(&crate::config::server_url(origin)?).map_err(|e| e.to_string())?;
    if !flow
        .authorize_url
        .starts_with("/api/auth/oidc/desktop/authorize?id=")
    {
        return Err("Gajae returned an invalid browser authorization URL.".into());
    }
    let authorize = expected
        .join(&flow.authorize_url)
        .map_err(|_| "Gajae returned an invalid browser authorization URL.")?;
    if authorize.fragment().is_some()
        || authorize.origin() != expected.origin()
        || authorize.path() != "/api/auth/oidc/desktop/authorize"
        || authorize.query_pairs().count() != 1
        || !authorize
            .query_pairs()
            .any(|(name, value)| name == "id" && value == flow.request_id)
    {
        return Err("Gajae returned a browser authorization URL on an unexpected origin.".into());
    }
    // The browser launcher independently enforces this configured origin.
    // Do not rely solely on the URL construction and validation above: the
    // final OS handoff is its own security boundary.
    open(expected, authorize)?;
    let exchange_url = native_endpoint(origin, "/api/auth/oidc/desktop/exchange")?;
    for _ in 0..290 {
        let response = client
            .post(exchange_url.clone())
            .header("X-Gajae-Desktop-Client", "1")
            .json(&BrowserEnrollmentExchange {
                request_id: &flow.request_id,
                verifier,
            })
            .send()
            .await
            .map_err(|e| format!("Could not finish desktop sign-in: {e}"))?;
        if response.status() == reqwest::StatusCode::ACCEPTED {
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        if response.status() != reqwest::StatusCode::CREATED {
            return Err(format!(
                "Gajae desktop authorization expired or was denied (HTTP {}).",
                response.status()
            ));
        }
        return Ok(response);
    }
    Err("Pocket ID sign-in expired. Start desktop authorization again.".into())
}

/// The renewal proof is separate from the companion's access token. Replacing
/// both hashes on the server invalidates a copied old access or renewal bearer
/// immediately; the new pair is persisted only after an acknowledged update.
pub async fn renew_credential(
    origin: &str,
    secret_path: &Path,
) -> Result<DeviceCredential, String> {
    static ROTATION: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    let _guard = ROTATION
        .get_or_init(|| tokio::sync::Mutex::new(()))
        .lock()
        .await;
    if is_pending_revoke(secret_path) {
        return Err("This installation is pending revocation; cannot renew it.".into());
    }
    let mut record = load_record(secret_path)?.ok_or("No desktop authorization is saved.")?;
    if record.staged.is_some() {
        recover_staged_renewal(origin, secret_path, &mut record).await?;
        // The proof is live but the old bearer may already be expired.
        // Rotate again to obtain authoritative access and renewal deadlines.
    }
    let existing = &record.active;
    let old_renewal = existing
        .renewal
        .as_deref()
        .ok_or("This desktop credential predates renewal. Sign in with Pocket ID again.")?;
    let updated = DeviceCredential {
        credential: random_secret(),
        renewal: Some(random_secret()),
        access_expires_at: None,
        renewal_expires_at: None,
        ..existing.clone()
    };
    record.staged = Some(updated.clone());
    store_record(secret_path, &record)?;
    // The staged *new* secret must be durable before the server invalidates
    // the previous secret. Ambiguous network errors retain both in the vault.
    let client = native_client()?;
    let response = client
        .post(native_endpoint(origin, "/api/auth/oidc/desktop/renew")?)
        .header("X-Gajae-Desktop-Client", "1")
        .header("X-Gajae-Desktop-Renewal", old_renewal)
        .json(&serde_json::json!({
            "deviceId": updated.device_id,
            "accessHash": digest(&updated.credential),
            "renewalHash": digest(updated.renewal.as_deref().unwrap_or_default()),
        }))
        .send()
        .await
        .map_err(|e| format!("Could not renew desktop authorization: {e}"))?;
    if !response.status().is_success() {
        if matches!(
            response.status(),
            reqwest::StatusCode::BAD_REQUEST
                | reqwest::StatusCode::UNAUTHORIZED
                | reqwest::StatusCode::FORBIDDEN
        ) {
            record.staged = None;
            record.needs_rotation = true;
            record.active.access_expires_at = None;
            store_record(secret_path, &record)?;
        }
        return Err(format!(
            "Desktop renewal refused (HTTP {}). Reauthorize this installation in Pocket ID.",
            response.status()
        ));
    }
    let renewed: RenewedCredential = response
        .json()
        .await
        .map_err(|_| "Gajae returned an invalid desktop renewal.".to_owned())?;
    let updated = DeviceCredential {
        access_expires_at: Some(renewed.access_expires_at),
        renewal_expires_at: Some(renewed.renewal_expires_at),
        ..updated
    };
    record.active = updated.clone();
    record.staged = None;
    record.needs_rotation = false;
    store_record(secret_path, &record)?;
    Ok(updated)
}

async fn renewal_is_live(origin: &str, device: &DeviceCredential) -> Result<bool, String> {
    let renewal = device
        .renewal
        .as_deref()
        .ok_or("This installation has no renewal credential.")?;
    let response = native_client()?
        .post(native_endpoint(origin, "/api/auth/oidc/desktop/session")?)
        .header("X-Gajae-Desktop-Client", "1")
        .header("X-Gajae-Desktop-Renewal", renewal)
        .json(&serde_json::json!({ "deviceId": device.device_id }))
        .send()
        .await
        .map_err(|_| {
            "Could not determine whether desktop renewal completed; try again online.".to_owned()
        })?;
    match response.status() {
        reqwest::StatusCode::OK => Ok(true),
        reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN => Ok(false),
        _ => Err("Could not verify pending desktop renewal with Gajae.".into()),
    }
}

async fn recover_staged_renewal(
    origin: &str,
    path: &Path,
    record: &mut ProtectedRecord,
) -> Result<(), String> {
    let staged = record
        .staged
        .as_ref()
        .ok_or("No staged desktop renewal to recover.")?;
    if renewal_is_live(origin, staged).await? {
        record.active = staged.clone();
    } else if !renewal_is_live(origin, &record.active).await? {
        return Err(
            "Neither credential can restore this installation. Sign in with Pocket ID again."
                .into(),
        );
    }
    // An accepted session request only proves the independent renewal
    // secret. Never reconstruct a 24-hour access lease from recovery time.
    record.active.access_expires_at = None;
    record.needs_rotation = true;
    record.staged = None;
    store_record(path, record)
}

/// A short-lived, one-use URL sets the normal HttpOnly workspace session
/// cookie in the WebView after the native app proves this installation's
/// renewal secret. No session token is exposed to the remote React page.
pub async fn workspace_bootstrap_url(
    origin: &str,
    secret_path: &Path,
) -> Result<Option<Url>, String> {
    let Some(device) = read_credential_checked(secret_path)? else {
        return Ok(None);
    };
    let Some(renewal) = device.renewal else {
        return Ok(None);
    };
    let response = native_client()?
        .post(native_endpoint(origin, "/api/auth/oidc/desktop/session")?)
        .header("X-Gajae-Desktop-Client", "1")
        .header("X-Gajae-Desktop-Renewal", renewal)
        .json(&serde_json::json!({ "deviceId": device.device_id }))
        .send()
        .await
        .map_err(|e| format!("Could not restore desktop session: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Gajae refused the saved desktop session (HTTP {}).",
            response.status()
        ));
    }
    let ticket: DesktopSessionTicket = response
        .json()
        .await
        .map_err(|_| "Gajae returned an invalid desktop session ticket.".to_owned())?;
    if !ticket
        .bootstrap_url
        .starts_with("/api/auth/oidc/desktop/bootstrap?ticket=")
        || ticket.bootstrap_url.contains('#')
    {
        return Err("Gajae returned an unsafe desktop session URL.".into());
    }
    let result = Url::parse(origin)
        .and_then(|base| base.join(&ticket.bootstrap_url))
        .map_err(|e| e.to_string())?;
    Ok(Some(result))
}

pub fn write_credential(path: &Path, device: &DeviceCredential) -> Result<(), String> {
    if !credential_is_valid(device) {
        return Err("Refusing to store an invalid desktop credential.".into());
    }
    store_record(path, &ProtectedRecord::single(device.clone()))
}

/// Read HttpOnly cookies in Rust; cookie getters must not run synchronously in
/// a Tauri command on Windows, where WebView2 can deadlock the UI thread.
pub(crate) async fn authenticated_cookie(
    app: &tauri::AppHandle,
    origin: &str,
) -> Result<String, String> {
    let workspace = app
        .get_webview("workspace")
        .ok_or("Open your Gajae workspace and sign in first.")?;
    let url = Url::parse(origin).map_err(|e| e.to_string())?;
    let cookies = tauri::async_runtime::spawn_blocking(move || {
        // Wry 0.58 on WKWebView compares cookie.domain() to URL.domain(),
        // which is None for IP literals. Restrict the workaround to exact IP
        // matches within the trusted workspace store. Never forward Secure
        // cookies to a plain HTTP development endpoint.
        #[cfg(target_os = "macos")]
        if let Some(host) = url.host_str().filter(|_| url.domain().is_none()) {
            return workspace.cookies().map(|cookies| {
                cookies
                    .into_iter()
                    .filter(|cookie| {
                        cookie.domain() == Some(host)
                            && (url.scheme() == "https" || !cookie.secure().unwrap_or(false))
                    })
                    .collect()
            });
        }
        workspace.cookies_for_url(url)
    })
    .await
    .map_err(|e| format!("Cannot read desktop sign-in session: {e}"))?
    .map_err(|e| format!("Cannot read desktop sign-in session: {e}"))?;
    let token = cookies
        .iter()
        .find(|cookie| {
            cookie.name() == "gajae_oidc_session"
                && cookie.http_only() == Some(true)
                && cookie.path() == Some("/")
        })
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
    preferred_device_id: Option<&str>,
    legacy_credential_hash: Option<&str>,
) -> Result<DeviceCredential, String> {
    let safe_origin = crate::config::server_url(origin)?;
    let mut stable_device_id = preferred_device_id.map(str::to_owned);
    if is_pending_revoke(secret_path) {
        revoke(app, &safe_origin, secret_path).await?;
        // A completed explicit revocation is terminal for that identity.
        // Re-enabling remote control must register a fresh device ID.
        stable_device_id = None;
    }
    if let Some(saved) = load_record(secret_path)? {
        if saved.staged.is_some() {
            return renew_credential(&safe_origin, secret_path).await;
        }
        let needs_rotation = saved.needs_rotation;
        let saved = saved.active;
        stable_device_id = Some(saved.device_id.clone());
        if saved.renewal.is_some() {
            // Only an explicit enable action may start new browser consent.
            // A network error is not permission to replace a stored grant.
            if !renewal_is_live(&safe_origin, &saved).await? {
                return enroll_with_browser_for_device(
                    &safe_origin,
                    secret_path,
                    stable_device_id.as_deref(),
                    None,
                )
                .await;
            }
            if saved
                .access_expires_at
                .is_some_and(|expiry| expiry > current_epoch_ms().saturating_add(60 * 60 * 1000))
                && !needs_rotation
            {
                return Ok(saved);
            }
            // Native credentials must never fall back to the legacy cookie
            // enrollment path after a denied or ambiguous rotation.
            return renew_credential(&safe_origin, secret_path).await;
        }
    } else {
        // Fresh installations use the durable native approval grant from the
        // outset. A previously saved device ID lets an installation recover
        // the same server registration even if its OS-vault proof was lost.
        return enroll_with_browser_for_device(
            &safe_origin,
            secret_path,
            stable_device_id.as_deref(),
            legacy_credential_hash,
        )
        .await;
    }
    let cookie = match authenticated_cookie(app, &safe_origin).await {
        Ok(cookie) => cookie,
        // Embedded workspace WebViews may be rejected by the identity
        // provider's passkey/browser policy. Complete OIDC in the user's
        // system browser, which owns the identity-provider session.
        Err(_) => {
            return enroll_with_browser_for_device(
                &safe_origin,
                secret_path,
                stable_device_id.as_deref(),
                None,
            )
            .await
        }
    };
    let credential = read_credential(secret_path).unwrap_or_else(|| {
        // Two independently generated v4 UUID byte arrays supply 244 bits
        // of entropy and a 43-character base64url bearer credential.
        let mut bytes = [0u8; 32];
        bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
        DeviceCredential {
            device_id: uuid::Uuid::new_v4().to_string(),
            credential: URL_SAFE_NO_PAD.encode(bytes),
            renewal: None,
            access_expires_at: None,
            renewal_expires_at: None,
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
        if matches!(
            response.status(),
            reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN
        ) {
            return enroll_with_browser_for_device(
                &safe_origin,
                secret_path,
                stable_device_id.as_deref(),
                None,
            )
            .await;
        }
        return Err(format!(
            "Desktop enrollment refused by Gajae (HTTP {}).",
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

fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// Call on startup and before re-launching the companion. The expiry is a
/// server-signed deadline; rotation is required before a stale bearer is used
/// by a long-lived sidecar.
pub async fn prepare_companion_credential(
    origin: &str,
    secret_path: &Path,
) -> Result<DeviceCredential, String> {
    if is_pending_revoke(secret_path) {
        return Err(
            "This installation is pending revocation and cannot start its companion.".into(),
        );
    }
    let record = load_record(secret_path)?.ok_or("This device is not enrolled.")?;
    if record.staged.is_some() {
        return renew_credential(origin, secret_path).await;
    }
    let saved = record.active;
    if saved.renewal.is_some()
        && (record.needs_rotation
            || saved
                .access_expires_at
                .is_none_or(|expires| expires <= current_epoch_ms().saturating_add(60 * 60 * 1000)))
    {
        return renew_credential(origin, secret_path).await;
    }
    Ok(saved)
}

/// Revoke the device on the server whenever possible. If offline, the caller
/// must still stop the local companion first so no remote command can run.
pub async fn revoke(
    app: &tauri::AppHandle,
    origin: &str,
    secret_path: &Path,
) -> Result<(), String> {
    if revoke_acknowledged(secret_path) {
        return complete_local_revocation(secret_path);
    }
    let Some(record) = load_record(secret_path)? else {
        clear_companion_credential(secret_path)?;
        return remove_revocation_marker(secret_path);
    };
    let server = crate::config::server_url(origin)?;
    // Durable local revocation prevents a later restart from relaunching the
    // companion while the server is offline. Marker is not a secret.
    mark_revocation(secret_path, false)?;
    clear_companion_credential(secret_path)?;
    if record.active.renewal.is_some() {
        let mut status = reqwest::StatusCode::UNAUTHORIZED;
        let mut attempts = Vec::new();
        if let Some(staged) = record.staged.as_ref() {
            if staged.renewal.is_some() {
                attempts.push(staged);
            }
        }
        attempts.push(&record.active);
        for device in attempts {
            let Some(renewal) = device.renewal.as_deref() else {
                continue;
            };
            status = native_client()?
                .post(native_endpoint(&server, "/api/auth/oidc/desktop/revoke")?)
                .header("X-Gajae-Desktop-Client", "1")
                .header("X-Gajae-Desktop-Renewal", renewal)
                .json(&serde_json::json!({ "deviceId": device.device_id }))
                .send()
                .await
                .map_err(|_| "Remote control stopped locally. Server revocation is pending; retry when online.".to_owned())?
                .status();
            if status == reqwest::StatusCode::NO_CONTENT {
                break;
            }
            if status != reqwest::StatusCode::UNAUTHORIZED {
                break;
            }
        }
        if status != reqwest::StatusCode::NO_CONTENT {
            return Err(format!("Remote control stopped locally, but server revocation is pending (HTTP {status}). Retry when online."));
        }
        mark_revocation(secret_path, true)?;
        return complete_local_revocation(secret_path);
    }
    let device = record.active;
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
    mark_revocation(secret_path, true)?;
    complete_local_revocation(secret_path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_native_device() -> DeviceCredential {
        new_native_device_with_id(None).expect("new native device ID is always valid")
    }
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
    #[test]
    fn native_reenrollment_preserves_device_identity_but_rotates_both_proofs() {
        let preferred = uuid::Uuid::new_v4().to_string();
        let first = new_native_device_with_id(Some(&preferred)).unwrap();
        let second = new_native_device_with_id(Some(&preferred)).unwrap();
        assert_eq!(first.device_id, preferred);
        assert_eq!(second.device_id, first.device_id);
        assert_ne!(second.credential, first.credential);
        assert_ne!(second.renewal, first.renewal);
        assert!(new_native_device_with_id(Some("not-a-uuid")).is_err());
    }
    #[test]
    fn legacy_companion_migration_sends_only_a_valid_hash_proof() {
        let legacy = "A".repeat(43);
        let proof = legacy_credential_hash(&legacy).expect("valid legacy bearer has a proof");
        assert_eq!(proof, digest(&legacy));
        assert_ne!(proof, legacy);
        assert!(legacy_credential_hash("not-a-bearer").is_none());

        let request = BrowserEnrollmentRequest {
            device_id: "1515bd46-f59e-4d3e-94d4-31f270958055",
            name: "MacBook".to_owned(),
            os: "macos",
            exchange_hash: "a".repeat(64),
            access_hash: "b".repeat(64),
            renewal_hash: "c".repeat(64),
            legacy_credential_hash: Some(&proof),
        };
        let serialized = serde_json::to_value(&request).unwrap();
        assert_eq!(serialized["legacyCredentialHash"], proof);
        assert!(!serialized.to_string().contains(&legacy));
        let fresh = BrowserEnrollmentRequest {
            legacy_credential_hash: None,
            ..request
        };
        assert!(serde_json::to_value(fresh)
            .unwrap()
            .get("legacyCredentialHash")
            .is_none());
    }
    #[test]
    fn companion_state_excludes_independent_renewal_proof() {
        let directory =
            std::env::temp_dir().join(format!("gajae-remote-credential-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let native_path = credential_path(&directory, "https://example.test/");
        let mut native = new_native_device();
        write_credential(&native_path, &native).unwrap();
        assert!(sync_companion_credential(&native_path).is_err());
        native.access_expires_at = Some(current_epoch_ms() - 1);
        write_credential(&native_path, &native).unwrap();
        assert!(sync_companion_credential(&native_path).is_err());
        assert!(!companion_credential_path(&native_path).exists());
        native.access_expires_at = Some(current_epoch_ms() + 60_000);
        let renewal = native.renewal.clone().unwrap();
        write_credential(&native_path, &native).unwrap();
        let companion_path = sync_companion_credential(&native_path).unwrap();
        assert_eq!(companion_path, companion_credential_path(&native_path));
        assert_ne!(native_path, companion_path);
        let companion_json = fs::read_to_string(&companion_path).unwrap();
        let sidecar: DeviceCredential = serde_json::from_str(&companion_json).unwrap();
        assert_eq!(sidecar.device_id, native.device_id);
        assert!(sidecar.renewal.is_none());
        assert!(
            read_credential(&companion_path).is_none(),
            "a companion file is not a native vault record"
        );
        assert!(companion_json.contains(&native.credential));
        assert!(!companion_json.contains(&renewal));
        assert!(!companion_json.contains("renewal"));
        assert_eq!(
            read_credential(&native_path).unwrap().renewal,
            Some(renewal)
        );
        assert!(
            !native_path.exists(),
            "native renewal proof is held only in the OS credential vault"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&companion_path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        clear_companion_credential(&native_path).unwrap();
        assert!(!companion_path.exists());
        assert!(!native_path.exists());
        credential_vault::delete(&vault_account(&native_path), &native_path).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn legacy_native_json_is_migrated_out_of_plaintext_into_protected_store() {
        let directory =
            std::env::temp_dir().join(format!("gajae-migrate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let path = credential_path(&directory, "https://legacy.example.test/");
        let old = new_native_device();
        fs::write(&path, serde_json::to_vec(&old).unwrap()).unwrap();
        fs::write(
            path.with_extension("json.tmp"),
            serde_json::to_vec(&old).unwrap(),
        )
        .unwrap();
        let recovered = read_credential_checked(&path).unwrap().unwrap();
        assert_eq!(recovered.renewal, old.renewal);
        assert!(
            !path.exists(),
            "plaintext legacy JSON is removed after successful vault write"
        );
        assert!(
            !path.with_extension("json.tmp").exists(),
            "old crash leftovers are erased"
        );
        let record = load_record(&path).unwrap().unwrap();
        assert!(
            record.needs_rotation,
            "migration forces fresh proof on next connection"
        );
        credential_vault::delete(&vault_account(&path), &path).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn locked_native_vault_cannot_fall_back_to_plaintext_or_sidecar_state() {
        let directory =
            std::env::temp_dir().join(format!("gajae-vault-lock-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let path = credential_path(&directory, "https://secure.example.test/");
        let mut device = new_native_device();
        device.access_expires_at = Some(current_epoch_ms() + 60_000);
        write_credential(&path, &device).unwrap();
        sync_companion_credential(&path).unwrap();
        credential_vault::test_set_unavailable(&vault_account(&path), true);
        assert!(read_credential_checked(&path)
            .unwrap_err()
            .contains("OS vault is locked"));
        assert!(read_credential(&path).is_none());
        assert!(
            sync_companion_credential(&path).is_err(),
            "sidecar bearer cannot restore native grant"
        );
        assert!(write_credential(&path, &new_native_device()).is_err());
        credential_vault::test_set_unavailable(&vault_account(&path), false);
        assert_eq!(
            read_credential_checked(&path).unwrap().unwrap().device_id,
            device.device_id
        );
        clear_companion_credential(&path).unwrap();
        credential_vault::delete(&vault_account(&path), &path).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn interrupted_rotation_fails_closed_until_server_confirms_staged_proof() {
        let directory = std::env::temp_dir().join(format!("gajae-rotate-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let path = credential_path(&directory, "https://rotation.example.test/");
        let old = new_native_device();
        let next = DeviceCredential {
            device_id: old.device_id.clone(),
            credential: random_secret(),
            renewal: Some(random_secret()),
            access_expires_at: None,
            renewal_expires_at: None,
        };
        store_record(
            &path,
            &ProtectedRecord {
                version: 1,
                active: old,
                staged: Some(next.clone()),
                needs_rotation: false,
            },
        )
        .unwrap();
        assert!(read_credential_checked(&path)
            .unwrap_err()
            .contains("incomplete"));
        assert!(sync_companion_credential(&path).is_err());
        let staged = load_record(&path).unwrap().unwrap();
        assert_eq!(staged.staged.unwrap().renewal, next.renewal);
        assert!(
            !path.exists(),
            "even the pending renewal secret remains in the OS vault"
        );
        credential_vault::delete(&vault_account(&path), &path).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn offline_revocation_marker_prevents_restart_and_can_finish_locally_after_acknowledgment() {
        let directory = std::env::temp_dir().join(format!("gajae-revoke-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let path = credential_path(&directory, "https://revocation.example.test/");
        let mut device = new_native_device();
        device.access_expires_at = Some(current_epoch_ms() + 60_000);
        write_credential(&path, &device).unwrap();
        sync_companion_credential(&path).unwrap();
        mark_revocation(&path, false).unwrap();
        assert!(read_credential_checked(&path)
            .unwrap_err()
            .contains("pending"));
        assert!(sync_companion_credential(&path).is_err());
        mark_revocation(&path, true).unwrap();
        complete_local_revocation(&path).unwrap();
        assert!(load_record(&path).unwrap().is_none());
        assert!(!is_pending_revoke(&path));
        assert!(!companion_credential_path(&path).exists());
        fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn staged_rotation_recovers_after_lost_server_acknowledgment() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
            thread,
        };
        let directory =
            std::env::temp_dir().join(format!("gajae-renew-recovery-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&directory).unwrap();
        let path = credential_path(&directory, "http://localhost/");
        let active = new_native_device();
        let staged = DeviceCredential {
            device_id: active.device_id.clone(),
            credential: random_secret(),
            renewal: Some(random_secret()),
            access_expires_at: None,
            renewal_expires_at: None,
        };
        let mut record = ProtectedRecord {
            version: 1,
            active,
            staged: Some(staged.clone()),
            needs_rotation: false,
        };
        store_record(&path, &record).unwrap();
        let server = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin = format!("http://127.0.0.1:{}/", server.local_addr().unwrap().port());
        let responder = thread::spawn(move || {
            let (mut client, _) = server.accept().unwrap();
            client
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut request = [0u8; 4096];
            let length = client.read(&mut request).unwrap();
            let header = String::from_utf8_lossy(&request[..length]);
            assert!(header.starts_with("POST /api/auth/oidc/desktop/session "));
            client.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        tauri::async_runtime::block_on(recover_staged_renewal(&origin, &path, &mut record))
            .expect("the staged credential is restored after a confirmed server rotation");
        responder.join().unwrap();
        assert!(record.staged.is_none());
        assert_eq!(record.active.credential, staged.credential);
        assert!(record.active.access_expires_at.is_none());
        assert!(record.needs_rotation);
        assert_eq!(
            read_credential_checked(&path).unwrap().unwrap().renewal,
            staged.renewal
        );
        assert!(
            !path.exists(),
            "the recovered renewal proof is only in the OS vault"
        );
        credential_vault::delete(&vault_account(&path), &path).unwrap();
        fs::remove_dir_all(directory).unwrap();
    }
}
