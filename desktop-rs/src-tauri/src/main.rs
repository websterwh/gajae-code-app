#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth_window;
mod browser;
use auth_window::open_system_browser;
mod config;
mod local_runtime;
mod notifications;
mod remote;

use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    webview::WebviewBuilder,
    window::WindowBuilder,
    LogicalPosition, Manager, State, WebviewUrl,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_shell::{process::CommandChild, ShellExt};

struct AppState {
    path: PathBuf,
    local: Mutex<Option<local_runtime::LocalRuntime>>,
    settings: Mutex<config::Settings>,
    companion: Mutex<Option<CommandChild>>,
    // Serializes local shutdown, folder-grant changes and renewed-token
    // sidecar restarts, preventing a timer from re-enabling a disabled agent.
    companion_gate: Mutex<()>,
    // Serialize vault mutations without blocking the UI or local stop.
    authorization: tokio::sync::Mutex<()>,
    showing_settings: std::sync::atomic::AtomicBool,
    shutting_down: std::sync::atomic::AtomicBool,
    revocations: std::sync::atomic::AtomicU64,
    pending_browser_opens: Mutex<Vec<String>>,
}

impl AppState {
    fn active_connection(&self) -> Option<(String, bool)> {
        let settings = self.settings.lock().ok()?.clone();
        if settings.local_mode {
            let mut local = self.local.lock().ok()?;
            let runtime = local.as_mut()?;
            return runtime.alive().then(|| (runtime.origin.clone(), true));
        }
        settings.server_url.map(|origin| (origin, false))
    }
}

// A Settings/tray browser launch can arrive before the remote React app is
// ready. Queue the target in the trusted document and dispatch an event for
// already-mounted listeners. The React panel drains the queue at mount.
fn flush_pending_browser_opens(app: &tauri::AppHandle, origin: &str) -> Result<(), String> {
    let Some(workspace) = app.get_webview("workspace") else {
        return Ok(());
    };
    let allowed = url::Url::parse(&config::server_url(origin)?)
        .map_err(|e| e.to_string())?
        .origin()
        .ascii_serialization();
    if !workspace
        .url()
        .is_ok_and(|url| browser::trusted_workspace_origin(&url, &allowed))
    {
        return Ok(());
    }
    let state = app.state::<AppState>();
    let requests = {
        let mut pending = state
            .pending_browser_opens
            .lock()
            .map_err(|e| e.to_string())?;
        if pending.is_empty() {
            return Ok(());
        }
        std::mem::take(&mut *pending)
    };
    let payloads = requests
        .iter()
        .map(|url| serde_json::json!({ "url": url }))
        .collect::<Vec<_>>();
    let origins_js = serde_json::to_string(&allowed).map_err(|e| e.to_string())?;
    let payloads_js = serde_json::to_string(&payloads).map_err(|e| e.to_string())?;
    let script = format!(
        "if (window === window.top && location.origin === {origins_js}) {{ \
         const q = window.__GAJAE_DESKTOP_PENDING_BROWSER_OPENS__ || (window.__GAJAE_DESKTOP_PENDING_BROWSER_OPENS__ = []); \
         q.push(...{payloads_js}); window.dispatchEvent(new CustomEvent('gajae-desktop-open-browser')); }}"
    );
    if let Err(error) = workspace.eval(&script) {
        // Keep the URL if the trusted webview has not initialized yet.
        state
            .pending_browser_opens
            .lock()
            .map_err(|e| e.to_string())?
            .splice(0..0, requests);
        return Err(format!(
            "Could not deliver browser request to Gajae: {error}"
        ));
    }
    Ok(())
}

fn open_workspace_at(
    app: &tauri::AppHandle,
    origin: &str,
    bootstrap: Option<url::Url>,
) -> Result<(), String> {
    let url = config::server_url(origin)?;
    let local = app
        .state::<AppState>()
        .local
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .is_some_and(|runtime| runtime.origin == url);
    let destination = match bootstrap {
        Some(ticket) => {
            // A native renewal ticket is single-use, origin-bound and must never
            // become a general-purpose workspace navigation capability.
            let expected = url::Url::parse(&url).map_err(|e| e.to_string())?;
            if local
                && ticket.origin() == expected.origin()
                && ticket.path() == "/desktop/bootstrap"
            {
                ticket.to_string()
            } else {
                if ticket.origin() != expected.origin()
                    || ticket.path() != "/api/auth/oidc/desktop/bootstrap"
                    || ticket.fragment().is_some()
                    || ticket.query_pairs().count() != 1
                    || !ticket.query_pairs().any(|(key, value)| {
                        key == "ticket"
                            && value.len() == 43
                            && value.bytes().all(|byte| {
                                byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-'
                            })
                    })
                {
                    return Err("Invalid desktop session restore address".into());
                }
                ticket.to_string()
            }
        }
        None => url.clone(),
    };
    let window = app
        .get_window("workspace")
        .ok_or("Desktop window unavailable")?;
    if let Some(existing) = app.get_webview("workspace") {
        if destination != url {
            existing
                .navigate(
                    destination
                        .parse()
                        .map_err(|e: url::ParseError| e.to_string())?,
                )
                .map_err(|e| e.to_string())?;
        }
        return present_workspace(app);
    }
    // A remote webpage is deliberately not listed in any Tauri capabilities.
    // Navigation outside this origin is allowed for OIDC redirects; it does
    // not inherit filesystem, shell, or settings permissions.
    // The trusted Gajae origin can request child-webview operations using its
    // ephemeral token, without receiving Tauri IPC capabilities.
    let expected_origin = url::Url::parse(&url)
        .map_err(|e| e.to_string())?
        .origin()
        .ascii_serialization();
    let expected_origin_js = serde_json::to_string(&expected_origin).map_err(|e| e.to_string())?;
    // This token is injected only at the configured origin. A redirected
    // identity-provider page cannot send browser requests to the desktop.
    let browser_token = uuid::Uuid::new_v4().to_string();
    let browser_token_js = serde_json::to_string(&browser_token).map_err(|e| e.to_string())?;
    let script = format!("if (window === window.top && location.origin === {expected_origin_js} && (['/', '/stats', '/acp', '/index.html'].includes(location.pathname) || location.pathname.startsWith('/session/'))) {{ Object.defineProperty(window, '__GAJAE_LOCAL_NATIVE__', {{ value: {local}, configurable: false }}); Object.defineProperty(window, '__GAJAE_REMOTE_NATIVE__', {{ value: true, configurable: false }}); Object.defineProperty(window, '__GAJAE_NATIVE_BROWSER_TOKEN__', {{ value: {browser_token_js}, configurable: false }}); }}");
    let handle = app.clone();
    let load_handle = app.clone();
    let load_origin = expected_origin.clone();
    let browser_origin = expected_origin.clone();
    let builder = WebviewBuilder::new(
        "workspace",
        WebviewUrl::External(
            destination
                .parse()
                .map_err(|e: url::ParseError| e.to_string())?,
        ),
    )
    .initialization_script(&script)
    .on_page_load(move |_webview, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Finished
            && payload.url().origin().ascii_serialization() == load_origin
        {
            if let Err(error) = flush_pending_browser_opens(&load_handle, &load_origin) {
                eprintln!("Could not complete queued native browser launch: {error}");
            }
        }
    })
    .on_navigation(move |navigation| {
        // Keep passkeys in the user's system browser, never inside the
        // privileged workspace webview. Never pass a
        // navigation-supplied URL to the OS or begin enrollment from a
        // webview event.
        if navigation.origin().ascii_serialization() == browser_origin
            && navigation.path() == "/api/auth/oidc/start"
        {
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                show_settings(&app);
                if let Some(settings) = app.get_webview("settings") {
                    let _ =
                        settings.eval("window.dispatchEvent(new Event('gajae-sign-in-required'))");
                }
            });
            return false;
        }
        if navigation.scheme() != "gajae-desktop" {
            // OIDC callbacks, login and external identity-provider pages must
            // never remain covered by a live third-party browser child.
            // Hiding retains the separate native tab histories for a safe
            // return to the authenticated Gajae workspace.
            if !browser::trusted_workspace_origin(navigation, &browser_origin) {
                handle.state::<browser::Controller>().hide_all(&handle);
            }
            return true;
        }
        if navigation.host_str() == Some("panel") {
            handle.state::<browser::Controller>().handle(
                &handle,
                navigation,
                &browser_origin,
                &browser_token,
            );
            return false;
        }
        // All unsigned custom navigations are rejected, including requests
        // from an external authentication provider.
        false
    })
    .auto_resize();
    window
        .add_child(
            builder,
            LogicalPosition::new(0., 0.),
            window.inner_size().map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
    present_workspace(app)
}

// Keep the bundled settings and unprivileged workspace in separate webviews
// inside one native window. Never navigate the privileged view to a server.
fn present_workspace(app: &tauri::AppHandle) -> Result<(), String> {
    let view = app
        .get_webview("workspace")
        .ok_or("Workspace unavailable")?;
    let window = view.window();
    if let Some(settings) = app.get_webview("settings") {
        settings.hide().map_err(|e| e.to_string())?;
    }
    app.state::<AppState>()
        .showing_settings
        .store(false, std::sync::atomic::Ordering::SeqCst);
    view.show().map_err(|e| e.to_string())?;
    let _ = window.set_title("Gajae Desktop");
    window.show().map_err(|e| e.to_string())?;
    let _ = window.set_focus();
    let _ = view.set_focus();
    Ok(())
}

fn open_workspace(app: &tauri::AppHandle, origin: &str) -> Result<(), String> {
    open_workspace_at(app, origin, None)
}

fn erase_companion_access_state(state: &AppState) -> Result<(), String> {
    let origin = state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .server_url
        .clone();
    let Some(origin) = origin else {
        return Ok(());
    };
    let secret =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
    let access_state = remote::companion_credential_path(&secret);
    match std::fs::remove_file(&access_state) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Could not erase the stopped companion's access-only credential".into()),
    }
}

fn stop_companion(state: &AppState) -> Result<(), String> {
    let stopped = if let Some(child) = state.companion.lock().map_err(|e| e.to_string())?.take() {
        child.kill().map_err(|e| e.to_string())
    } else {
        Ok(())
    };
    // No persistent sidecar bearer remains after disabling access or quitting.
    // The independent renewal proof is held in the OS vault, not this file.
    let erased = erase_companion_access_state(state);
    stopped?;
    erased
}

fn start_companion(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let server = settings.server_url.ok_or("Connect to Gajae first")?;
    let secret_path =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &server);
    if !credential_has_time_left(&secret_path)? {
        return Err(
            "Desktop access expired or is not enrolled; renew with Pocket ID before reconnecting."
                .into(),
        );
    }
    // The child receives only its short-lived access bearer, never the
    // per-installation renewal proof used for OIDC session restoration.
    let companion_path = remote::sync_companion_credential(&secret_path)?;
    let mut arguments = vec![
        format!("--server={}", remote::companion_ws_url(&server)?),
        format!("--state={}", companion_path.display()),
        format!("--name={}", remote::companion_name()),
        "--no-auto-update".to_owned(),
    ];
    // Only picked folders are shared. Never pass --shell: arbitrary host
    // commands are a separate, more privileged authorization.
    arguments.extend(
        settings
            .shared_directories
            .iter()
            .map(|folder| format!("--folder={folder}")),
    );
    let (mut receiver, child) = app
        .shell()
        .sidecar("agent-desktop-companion")
        .map_err(|e| format!("Rust companion is not included in this build: {e}"))?
        .args(arguments)
        .spawn()
        .map_err(|e| format!("Could not start Rust companion: {e}"))?;
    // Drain child output without exposing secrets in the main UI/logs.
    let pid = child.pid();
    *state.companion.lock().map_err(|e| e.to_string())? = Some(child);
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while receiver.recv().await.is_some() {}
        // An exited child must not look alive to the renewal timer. A delayed
        // exit from the previous process cannot clear its replacement.
        let state = handle.state::<AppState>();
        if let Ok(_gate) = state.companion_gate.lock() {
            if let Ok(mut active) = state.companion.lock() {
                if active.as_ref().is_some_and(|child| child.pid() == pid) {
                    active.take();
                    let _ = erase_companion_access_state(&state);
                }
            }
        };
    });
    Ok(())
}

fn restart_companion(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    stop_companion(state)?;
    start_companion(app, state)
}

/// Recover short-lived native tokens before reconnecting. A rotated bearer
/// forces the old sidecar to close so stale connections cannot retain access.
/// Fail closed on revoked/expired credentials; retry when connectivity returns.
async fn maintain_companion(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let _authorization = state.authorization.lock().await;
    let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
    if settings.local_mode || !settings.remote_control_enabled {
        return Ok(());
    }
    let origin = settings.server_url.ok_or("No configured Gajae server")?;
    let secret_path =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
    // An interrupted renewal intentionally leaves the OS vault in staged
    // state, which ordinary checked reads refuse. The recovery API must run
    // even when no old active bearer can be read safely.
    let previous = remote::read_credential_checked(&secret_path).ok().flatten();
    let refreshed = remote::prepare_companion_credential(&origin, &secret_path).await?;
    let _gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
    let latest = state.settings.lock().map_err(|e| e.to_string())?.clone();
    if !latest.remote_control_enabled || latest.server_url.as_deref() != Some(&origin) {
        return Ok(());
    }
    let running = state.companion.lock().map_err(|e| e.to_string())?.is_some();
    if !running
        || previous
            .as_ref()
            .is_none_or(|old| old.credential != refreshed.credential)
    {
        restart_companion(app, &state)?;
    }
    Ok(())
}

fn credential_has_time_left(path: &std::path::Path) -> Result<bool, String> {
    let Some(saved) = remote::read_credential_checked(path)? else {
        return Ok(false);
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64;
    Ok(saved.renewal.is_none()
        || saved
            .access_expires_at
            .is_some_and(|expires| expires > now + 60_000))
}

/// The existing Rust companion implements verified SHA-256 download/install
/// of the native agent-desktop automation driver. Run it only after the user
/// explicitly enables desktop control, and never grant shell privileges.
async fn ensure_desktop_driver(app: &tauri::AppHandle) -> Result<(), String> {
    let filename = if cfg!(windows) {
        "agent-desktop.exe"
    } else {
        "agent-desktop"
    };
    let path = app
        .path()
        .config_dir()
        .map_err(|e| e.to_string())?
        .join("gajae-agent-desktop-companion")
        .join("agent-desktop")
        .join(filename);
    if path.is_file() {
        return Ok(());
    }
    let output = app
        .shell()
        .sidecar("agent-desktop-companion")
        .map_err(|e| format!("Native companion missing: {e}"))?
        .arg("--install-agent-desktop")
        .output()
        .await
        .map_err(|e| format!("Desktop control driver installer failed: {e}"))?;
    if !output.status.success() {
        return Err("Desktop control driver could not be installed. Remote folder tools remain available, but desktop automation requires the agent-desktop driver.".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoteControlResult {
    settings: config::Settings,
    driver_warning: Option<String>,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanionDeviceIdentity {
    device_id: String,
    credential: Option<String>,
}

struct CompanionDeviceIdentityProof {
    device_id: String,
    legacy_credential_hash: Option<String>,
}

fn companion_device_identity_from_path(
    path: &std::path::Path,
) -> Option<CompanionDeviceIdentityProof> {
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return None;
    }
    let parent = path.parent()?;
    let parent_metadata = std::fs::symlink_metadata(parent).ok()?;
    if !parent_metadata.is_dir()
        || parent_metadata.file_type().is_symlink()
        || parent.file_name()?.to_str()? != "gajae-agent-desktop-companion"
    {
        return None;
    }
    // Legacy companion versions created this bearer file with the process
    // umask. Tighten the dedicated directory and file before reading it.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700)).ok()?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600)).ok()?;
    }
    let bytes = std::fs::read(path).ok()?;
    let identity: CompanionDeviceIdentity = serde_json::from_slice(&bytes).ok()?;
    let id = uuid::Uuid::parse_str(&identity.device_id).ok()?;
    if id.get_version_num() != 4 {
        return None;
    }
    Some(CompanionDeviceIdentityProof {
        device_id: id.to_string(),
        // Hash the old companion bearer in memory. The raw value is never
        // copied into the native vault, logs, browser URL, or enrollment body.
        legacy_credential_hash: identity
            .credential
            .as_deref()
            .and_then(remote::legacy_credential_hash),
    })
}

fn existing_companion_device_identity(
    app: &tauri::AppHandle,
) -> Option<CompanionDeviceIdentityProof> {
    let path = app
        .path()
        .config_dir()
        .ok()?
        .join("gajae-agent-desktop-companion")
        .join("device.json");
    companion_device_identity_from_path(&path)
}

fn clear_companion_device_identity(path: &std::path::Path) -> Result<(), String> {
    // Once the server has rotated the legacy bearer and the new native
    // companion is running, the old file is no longer a valid rollback
    // credential. Remove it so a later re-enable cannot resurrect a revoked
    // device ID. Keep unexpected files/symlinks untouched and fail closed.
    if companion_device_identity_from_path(path).is_none() {
        return Ok(());
    }
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("Could not erase the retired legacy companion identity.".into()),
    }
}

fn clear_legacy_companion_device_identity(app: &tauri::AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .config_dir()
        .map_err(|e| e.to_string())?
        .join("gajae-agent-desktop-companion")
        .join("device.json");
    clear_companion_device_identity(&path)
}

#[tauri::command]
async fn toggle_remote_control(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<RemoteControlResult, String> {
    use std::sync::atomic::Ordering;
    if enabled && state.settings.lock().map_err(|e| e.to_string())?.local_mode {
        return Err("Remote control is unavailable in standalone mode".into());
    }
    let generation = state.revocations.load(Ordering::SeqCst);
    if !enabled {
        // Stop local execution first. Remote peers cannot run commands while
        // the outbound companion is disconnected, even if the server is down.
        // The gate also prevents a concurrent token refresh from relaunching
        // the sidecar after remote control was explicitly switched off.
        let gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
        state.revocations.fetch_add(1, Ordering::SeqCst);
        let stopped = stop_companion(&state);
        let (mut updated, server) = {
            let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
            settings.remote_control_enabled = false;
            config::save(&state.path, &settings)?;
            (settings.clone(), settings.server_url.clone())
        };
        drop(gate);
        let _authorization = state.authorization.lock().await;
        if let Some(origin) = server {
            let secret_path =
                remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
            remote::revoke(&app, &origin, &secret_path).await?;
            // Server revocation permanently retires this device ID. A later
            // explicit re-enable should create a new registration, not reuse
            // a revoked identity.
            let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
            settings.remote_device_id = None;
            settings.remote_device_origin = None;
            config::save(&state.path, &settings)?;
            updated = settings.clone();
        }
        stopped?;
        return Ok(RemoteControlResult {
            settings: updated,
            driver_warning: None,
        });
    }
    let _authorization = state
        .authorization
        .try_lock()
        .map_err(|_| "Desktop authorization is busy. Try again shortly.")?;
    let (origin, preferred_device_id, may_reuse_companion_identity) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        let origin = settings
            .server_url
            .clone()
            .ok_or("Connect to Gajae and sign in before enabling remote control.")?;
        let preferred_device_id = (settings.remote_device_origin.as_deref()
            == Some(origin.as_str()))
        .then(|| settings.remote_device_id.clone())
        .flatten();
        (
            origin,
            preferred_device_id,
            settings.remote_device_origin.is_none(),
        )
    };
    // The older Agent Desktop companion stored its stable UUID and bearer in
    // a sibling state file. Reuse the UUID and derive a one-time SHA-256 proof
    // of the old bearer when this app has no server-bound identity. The raw
    // bearer never leaves this process; after Pocket ID approval the server
    // rotates it in place, preserving the existing registration without
    // silently adopting disabled, revoked, or differently owned OIDC devices.
    let companion_identity = (may_reuse_companion_identity && preferred_device_id.is_none())
        .then(|| existing_companion_device_identity(&app))
        .flatten();
    let preferred_device_id = preferred_device_id.or_else(|| {
        companion_identity
            .as_ref()
            .map(|identity| identity.device_id.clone())
    });
    let legacy_credential_hash = companion_identity
        .as_ref()
        .and_then(|identity| identity.legacy_credential_hash.as_deref());
    let secret_path =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
    let credential = remote::enroll(
        &app,
        &origin,
        &secret_path,
        preferred_device_id.as_deref(),
        legacy_credential_hash,
    )
    .await?;
    if state.revocations.load(Ordering::SeqCst) != generation {
        return Err("Desktop enrollment cancelled".into());
    }
    {
        let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
        settings.remote_device_id = Some(credential.device_id.clone());
        settings.remote_device_origin = Some(origin.clone());
        config::save(&state.path, &settings)?;
    }
    let restored_workspace = remote::workspace_bootstrap_url(&origin, &secret_path).await?;
    // The system-browser consent returns a one-shot ticket. Validate its
    // origin and format even on the first connection.
    open_workspace_at(&app, &origin, restored_workspace)?;
    let driver_warning = ensure_desktop_driver(&app).await.err();
    // The gate only covers synchronous local state mutation and sidecar
    // creation. No std::sync guard may cross a network/driver await.
    let result = {
        let _gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
        {
            let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
            if state.revocations.load(Ordering::SeqCst) != generation
                || settings.server_url.as_deref() != Some(&origin)
            {
                return Err("Desktop enrollment cancelled".into());
            }
            settings.remote_control_enabled = true;
            config::save(&state.path, &settings)?;
        }
        if let Err(error) = restart_companion(&app, &state) {
            let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
            settings.remote_control_enabled = false;
            config::save(&state.path, &settings)?;
            return Err(error);
        }
        if companion_identity.is_some() {
            if let Err(error) = clear_legacy_companion_device_identity(&app) {
                eprintln!("Legacy companion identity cleanup deferred: {error}");
            }
        }
        state.settings.lock().map_err(|e| e.to_string())?.clone()
    };
    Ok(RemoteControlResult {
        settings: result,
        driver_warning,
    })
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Result<config::Settings, String> {
    Ok(state.settings.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
async fn start_local(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    start_local_inner(app, state, false).await
}

async fn start_local_inner(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    recovery: bool,
) -> Result<(), String> {
    let _authorization = state
        .authorization
        .try_lock()
        .map_err(|_| "Another connection operation is pending")?;
    if state
        .shutting_down
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err("Desktop is shutting down".into());
    }
    if recovery && !state.settings.lock().map_err(|e| e.to_string())?.local_mode {
        return Ok(());
    }
    if state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .remote_control_enabled
    {
        return Err("Disable remote control before switching to local mode.".into());
    }
    let existing = {
        let mut local = state.local.lock().map_err(|e| e.to_string())?;
        local.as_mut().and_then(|r| {
            if r.alive() {
                Some(r.origin.clone())
            } else {
                None
            }
        })
    };
    if let Some(origin) = existing {
        return open_workspace(&app, &origin);
    }
    let payload = app
        .path()
        .resource_dir()
        .map_err(|e| e.to_string())?
        .join("server-payload");
    let data = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("local-runtime");
    let home = app.path().home_dir().map_err(|e| e.to_string())?;
    let runtime = tauri::async_runtime::spawn_blocking(move || {
        local_runtime::LocalRuntime::start(&payload, &data, &home)
    })
    .await
    .map_err(|e| e.to_string())??;
    if state
        .shutting_down
        .load(std::sync::atomic::Ordering::Acquire)
    {
        return Err("Desktop is shutting down".into());
    }
    let origin = runtime.origin.clone();
    let bootstrap = runtime.bootstrap.clone();
    if let Some(view) = app.get_webview("workspace") {
        view.close().map_err(|e| e.to_string())?;
    }
    app.state::<browser::Controller>().reset(&app);
    state
        .pending_browser_opens
        .lock()
        .map_err(|e| e.to_string())?
        .clear();
    *state.local.lock().map_err(|e| e.to_string())? = Some(runtime);
    {
        let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
        settings.local_mode = true;
        config::save(&state.path, &settings)?;
    }
    open_workspace_at(&app, &origin, Some(bootstrap))
}

#[tauri::command]
async fn connect_server(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
    configure_only: Option<bool>,
) -> Result<(), String> {
    let _authorization = state
        .authorization
        .try_lock()
        .map_err(|_| "Wait for desktop authorization to finish before changing servers.")?;
    let origin = config::server_url(&url)?;
    let (previous, enabled) = {
        let settings = state.settings.lock().map_err(|e| e.to_string())?;
        (settings.server_url.clone(), settings.remote_control_enabled)
    };
    let was_local = state.settings.lock().map_err(|e| e.to_string())?.local_mode;
    let changed = was_local || previous.as_deref() != Some(&origin);
    if changed && enabled {
        return Err("Disable remote control before switching Gajae servers.".into());
    }
    if changed {
        if let Some(existing) = app.get_webview("workspace") {
            // A new configured server needs a new origin-scoped browser token
            // and initialization script, rather than carrying the old server's
            // injection into an unrelated origin.
            existing.close().map_err(|e| e.to_string())?;
        }
        app.state::<browser::Controller>().reset(&app);
        app.state::<AppState>()
            .pending_browser_opens
            .lock()
            .map_err(|e| e.to_string())?
            .clear();
    }
    if was_local {
        state.local.lock().map_err(|e| e.to_string())?.take();
    }
    if !configure_only.unwrap_or(false) {
        open_workspace(&app, &origin)?;
    }
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    settings.local_mode = false;
    settings.server_url = Some(origin);
    config::save(&state.path, &settings)?;

    Ok(())
}

// OIDC and passkey authentication run in the user's system browser. The
// identity-provider session never enters the privileged workspace WebView.
#[tauri::command]
async fn sign_in_workspace(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    let _authorization = state
        .authorization
        .try_lock()
        .map_err(|_| "A sign-in is already pending.")?;
    let origin = config::server_url(&url)?;
    if state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .server_url
        .as_deref()
        != Some(&origin)
    {
        return Err("The configured server changed. Try signing in again.".into());
    }
    let result = remote::sign_in_with_opener(&origin, open_system_browser).await;
    open_workspace_at(&app, &origin, Some(result?))
}

#[tauri::command]
async fn pick_shared_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<config::Settings>, String> {
    if state.settings.lock().map_err(|e| e.to_string())?.local_mode {
        return Err("Shared folder grants are remote-mode only".into());
    }
    // Only an explicit local chooser can add a grant. Never accept a raw path
    // supplied by the remote webview or a server request.
    let Some(selected) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|e| e.to_string())?;
    let _gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    if settings.local_mode {
        return Err("Shared folder grants are remote-mode only".into());
    }
    config::add_directory(&mut settings, &path)?;
    config::save(&state.path, &settings)?;
    let enabled = settings.remote_control_enabled;
    let updated = settings.clone();
    drop(settings);
    if enabled {
        restart_companion(&app, &state)?;
    }
    Ok(Some(updated))
}

#[tauri::command]
fn remove_shared_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<config::Settings, String> {
    let _gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    if settings.local_mode {
        return Err("Shared folder grants are remote-mode only".into());
    }
    if config::remove_directory(&mut settings, &path) {
        config::save(&state.path, &settings)?;
    }
    let enabled = settings.remote_control_enabled;
    let updated = settings.clone();
    drop(settings);
    if enabled {
        restart_companion(&app, &state)?;
    }
    Ok(updated)
}

#[tauri::command]
async fn open_native_browser(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    let destination = config::browser_url(&url)?;
    let (origin, _) = state.active_connection().ok_or("Connect to Gajae first")?;
    // A native browser request never creates a top-level page, and it can be
    // delivered after the workspace finishes OIDC/bootstrap navigation.
    {
        let mut queued = state
            .pending_browser_opens
            .lock()
            .map_err(|e| e.to_string())?;
        if queued.len() >= 16 {
            return Err("Too many queued browser launches".into());
        }
        queued.push(destination.to_string());
    }
    open_workspace(&app, &origin)?;
    flush_pending_browser_opens(&app, &origin)
}

#[tauri::command]
fn test_notification(app: tauri::AppHandle) -> Result<(), String> {
    app.notification()
        .builder()
        .title("Gajae Desktop")
        .body("Native notifications are available.")
        .show()
        .map_err(|e| e.to_string())
}

fn show_settings(app: &tauri::AppHandle) {
    if let Some(settings) = app.get_webview("settings") {
        app.state::<AppState>()
            .showing_settings
            .store(true, std::sync::atomic::Ordering::SeqCst);
        app.state::<browser::Controller>().hide_all(app);
        if let Some(view) = app.get_webview("workspace") {
            let _ = view.hide();
        }
        let window = settings.window();
        let _ = window.set_title("Gajae Desktop · Settings");
        let _ = settings.show();
        let _ = settings.eval("window.dispatchEvent(new Event('gajae-settings-shown'))");
        let _ = settings.set_focus();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn create_tray(app: &tauri::App) -> tauri::Result<()> {
    let show = MenuItem::with_id(app, "show", "Open Gajae", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "Settings...", true, None::<&str>)?;
    let browser = MenuItem::with_id(app, "browser", "Open native browser", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Gajae", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &settings, &browser, &quit])?;
    let mut tray = TrayIconBuilder::new()
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
                let state = app.state::<AppState>();
                if state.settings.lock().is_ok_and(|s| s.local_mode) {
                    let handle = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Err(error) =
                            start_local(handle.clone(), handle.state::<AppState>()).await
                        {
                            eprintln!("Local startup failed: {error}");
                            show_settings(&handle);
                        }
                    });
                    return;
                }
                let origin = app
                    .state::<AppState>()
                    .settings
                    .lock()
                    .ok()
                    .and_then(|s| s.server_url.clone());
                if let Some(url) = origin {
                    let _ = open_workspace(app, &url);
                } else {
                    show_settings(app);
                }
            }
            "settings" => show_settings(app),
            "browser" => {
                let handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    let _ = open_native_browser(
                        handle.clone(),
                        handle.state::<AppState>(),
                        "https://example.com".into(),
                    )
                    .await;
                });
            }
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg(target_os = "macos")]
fn install_settings_app_menu(app: &tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    // The tray menu remains available, but it is not reliably exposed by
    // Accessibility on every macOS menu-bar layout. Keep Settings reachable
    // from the standard application menu as well, including Command-comma.
    let menu = Menu::default(app.handle())?;
    let app_menu = menu
        .items()?
        .into_iter()
        .find_map(|item| item.as_submenu().cloned())
        .ok_or_else(|| std::io::Error::other("default macOS application menu is missing"))?;
    let settings = MenuItem::with_id(app, "settings", "Settings...", true, Some("CmdOrCtrl+,"))?;
    app_menu.insert(&settings, 1)?;
    app.set_menu(menu)?;
    app.on_menu_event(|handle, event| {
        if event.id().as_ref() == "settings" {
            show_settings(handle);
        }
    });
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler({
            let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                get_settings,
                connect_server,
                start_local,
                sign_in_workspace,
                toggle_remote_control,
                pick_shared_directory,
                remove_shared_directory,
                open_native_browser,
                test_notification
            ];
            move |invoke| {
                // Custom app commands must never be callable by workspace or child views.
                if invoke.message.webview_ref().label() != "settings" {
                    invoke
                        .resolver
                        .reject("Only bundled settings may invoke desktop commands");
                    return true;
                }
                commands(invoke)
            }
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            install_settings_app_menu(app)?;

            let path = app.path().app_config_dir()?.join("settings.json");
            let saved = config::load(&path);
            let local_mode = saved.local_mode;
            let origin = if local_mode {
                None
            } else {
                saved.server_url.clone()
            };
            let auto_connect = saved.remote_control_enabled;
            app.manage(AppState {
                path,
                local: Mutex::new(None),
                settings: Mutex::new(saved),
                companion: Mutex::new(None),
                companion_gate: Mutex::new(()),
                authorization: Default::default(),
                showing_settings: true.into(),
                shutting_down: false.into(),
                revocations: Default::default(),
                pending_browser_opens: Mutex::new(Vec::new()),
            });
            app.manage(browser::Controller::new());
            // Discard an access-only file left behind by an unclean previous
            // shutdown before any new, authenticated companion is spawned.
            if let Err(error) = erase_companion_access_state(&app.state::<AppState>()) {
                eprintln!("Could not clear stale companion credential: {error}");
            }
            let window = WindowBuilder::new(app, "workspace")
                .title("Gajae Desktop · Settings")
                .inner_size(1250., 820.)
                .min_inner_size(540., 390.)
                .visible(origin.is_none())
                .build()?;
            let settings =
                WebviewBuilder::new("settings", WebviewUrl::App("index.html".into())).auto_resize();
            window.add_child(settings, LogicalPosition::new(0., 0.), window.inner_size()?)?;
            create_tray(app)?;
            notifications::start(app.handle().clone());
            if local_mode {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    if let Err(error) =
                        start_local(handle.clone(), handle.state::<AppState>()).await
                    {
                        eprintln!("Local startup failed: {error}");
                    }
                });
            }

            if let Some(server) = origin {
                let handle = app.handle().clone();
                let secret_path = remote::credential_path(
                    app.state::<AppState>()
                        .path
                        .parent()
                        .ok_or("Invalid desktop settings directory")?,
                    &server,
                );
                tauri::async_runtime::spawn(async move {
                    // Attempt native token refresh and session bootstrap off the
                    // UI thread. Never delay the desktop event loop on network I/O.
                    if auto_connect {
                        if let Err(error) = maintain_companion(&handle).await {
                            eprintln!("Remote computer companion is unavailable: {error}");
                            let _ = stop_companion(&handle.state::<AppState>());
                        }
                    }
                    // A failed enrollment or disabled device may still have a
                    // vault entry. Only restore an explicitly enabled installation.
                    let bootstrap = if auto_connect {
                        match remote::workspace_bootstrap_url(&server, &secret_path).await {
                            Ok(ticket) => ticket,
                            Err(error) => {
                                eprintln!("Desktop session restore unavailable: {error}");
                                None
                            }
                        }
                    } else {
                        None
                    };
                    let for_window = handle.clone();
                    let _ = handle.run_on_main_thread(move || {
                        let latest = for_window
                            .state::<AppState>()
                            .settings
                            .lock()
                            .ok()
                            .map(|saved| saved.clone());
                        let Some(latest) = latest else {
                            return;
                        };
                        if latest.local_mode || latest.server_url.as_deref() != Some(&server) {
                            return;
                        }
                        let bootstrap = bootstrap.filter(|_| latest.remote_control_enabled);
                        if let Err(error) = open_workspace_at(&for_window, &server, bootstrap) {
                            eprintln!("Desktop connection error: {error}");
                            show_settings(&for_window);
                        }
                    });
                });
            }
            let local_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let mut delay = Duration::from_secs(5);
                loop {
                    tokio::time::sleep(delay).await;
                    let state = local_handle.state::<AppState>();
                    if state
                        .shutting_down
                        .load(std::sync::atomic::Ordering::Acquire)
                    {
                        break;
                    }
                    let local_mode = state.settings.lock().map(|s| s.local_mode).unwrap_or(false);
                    let dead = local_mode
                        && state
                            .local
                            .lock()
                            .map(|mut r| r.as_mut().is_none_or(|r| !r.alive()))
                            .unwrap_or(false);
                    if dead {
                        match start_local_inner(local_handle.clone(), state, true).await {
                            Ok(()) => delay = Duration::from_secs(5),
                            Err(error) => {
                                eprintln!("Local runtime recovery deferred: {error}");
                                delay = (delay * 2).min(Duration::from_secs(60));
                            }
                        }
                    } else {
                        delay = Duration::from_secs(5);
                    }
                }
            });
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Renew ahead of the 24h access expiry, recover after network
                // reconnection, and tear down the sidecar on revoked tokens.
                let mut ticker = tokio::time::interval(Duration::from_secs(15 * 60));
                ticker.tick().await;
                loop {
                    ticker.tick().await;
                    if let Err(error) = maintain_companion(&handle).await {
                        eprintln!("Remote desktop authorization refresh failed: {error}");
                        let _ = stop_companion(&handle.state::<AppState>());
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if matches!(window.label(), "workspace" | "settings") {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build Gajae Desktop")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                // A hidden tray window is not a shutdown. Explicit Quit or
                // OS process exit must terminate our paired sidecar too, so
                // no remote-control agent survives after the user quits.
                let state = app.state::<AppState>();
                state
                    .shutting_down
                    .store(true, std::sync::atomic::Ordering::Release);
                if let Ok(mut local) = state.local.lock() {
                    local.take();
                }
                if let Ok(_gate) = state.companion_gate.lock() {
                    let _ = stop_companion(&state);
                };
            }
        });
}

#[cfg(test)]
mod companion_identity_tests {
    use super::{clear_companion_device_identity, companion_device_identity_from_path, remote};
    use std::path::PathBuf;

    fn legacy_identity_path() -> (PathBuf, PathBuf) {
        let root =
            std::env::temp_dir().join(format!("gajae-companion-identity-{}", uuid::Uuid::new_v4()));
        let directory = root.join("gajae-agent-desktop-companion");
        std::fs::create_dir_all(&directory).unwrap();
        (root, directory.join("device.json"))
    }

    #[test]
    fn reuses_legacy_companion_uuid_with_hash_only_migration_proof() {
        let (root, path) = legacy_identity_path();
        let id = uuid::Uuid::new_v4();
        let credential = "A".repeat(43);
        std::fs::write(
            &path,
            serde_json::json!({
                "deviceId": id.to_string(),
                "credential": credential,
            })
            .to_string(),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(
                path.parent().unwrap(),
                std::fs::Permissions::from_mode(0o755),
            )
            .unwrap();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        let proof = companion_device_identity_from_path(&path).unwrap();
        assert_eq!(proof.device_id, id.to_string());
        assert_eq!(
            proof.legacy_credential_hash,
            remote::legacy_credential_hash(&credential)
        );
        assert_ne!(
            proof.legacy_credential_hash.as_deref(),
            Some(credential.as_str())
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(path.parent().unwrap())
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o700
            );
            assert_eq!(
                std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_invalid_or_non_random_legacy_device_ids() {
        let (root, path) = legacy_identity_path();
        for id in ["not-a-uuid", "00000000-0000-1000-8000-000000000000"] {
            std::fs::write(
                &path,
                serde_json::json!({ "deviceId": id, "credential": "ignored" }).to_string(),
            )
            .unwrap();
            assert!(companion_device_identity_from_path(&path).is_none());
        }
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_the_stable_id_but_omits_a_migration_proof_for_invalid_legacy_credentials() {
        let (root, path) = legacy_identity_path();
        let id = uuid::Uuid::new_v4();
        std::fs::write(
            &path,
            serde_json::json!({ "deviceId": id.to_string(), "credential": "not-a-bearer" })
                .to_string(),
        )
        .unwrap();
        let proof = companion_device_identity_from_path(&path).unwrap();
        assert_eq!(proof.device_id, id.to_string());
        assert!(proof.legacy_credential_hash.is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn removes_the_retired_legacy_identity_only_after_it_is_recognized() {
        let (root, path) = legacy_identity_path();
        std::fs::write(
            &path,
            serde_json::json!({
                "deviceId": uuid::Uuid::new_v4().to_string(),
                "credential": "A".repeat(43),
            })
            .to_string(),
        )
        .unwrap();
        clear_companion_device_identity(&path).unwrap();
        assert!(!path.exists());

        std::fs::write(&path, b"not a companion identity").unwrap();
        clear_companion_device_identity(&path).unwrap();
        assert!(path.exists(), "unexpected state is not deleted");
        std::fs::remove_dir_all(root).unwrap();
    }
}
