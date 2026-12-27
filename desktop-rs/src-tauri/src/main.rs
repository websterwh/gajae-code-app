#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod browser;
mod config;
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
    settings: Mutex<config::Settings>,
    companion: Mutex<Option<CommandChild>>,
    // Serializes local shutdown, folder-grant changes and renewed-token
    // sidecar restarts, preventing a timer from re-enabling a disabled agent.
    companion_gate: Mutex<()>,
    // Serialize vault mutations without blocking the UI or local stop.
    authorization: tokio::sync::Mutex<()>,
    showing_settings: std::sync::atomic::AtomicBool,
    revocations: std::sync::atomic::AtomicU64,
    pending_browser_opens: Mutex<Vec<String>>,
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

enum WorkspaceTarget {
    Open(Option<url::Url>),
    SignIn,
}

fn open_workspace_at(
    app: &tauri::AppHandle,
    origin: &str,
    target: WorkspaceTarget,
) -> Result<(), String> {
    let url = config::server_url(origin)?;
    let destination = match target {
        WorkspaceTarget::SignIn => format!("{url}api/auth/oidc/start"),
        WorkspaceTarget::Open(Some(ticket)) => {
            // A native renewal ticket is single-use, origin-bound and must never
            // become a general-purpose workspace navigation capability.
            let expected = url::Url::parse(&url).map_err(|e| e.to_string())?;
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
        WorkspaceTarget::Open(None) => url.clone(),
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
    let script = format!("if (window === window.top && location.origin === {expected_origin_js} && (['/', '/stats', '/acp', '/index.html'].includes(location.pathname) || location.pathname.startsWith('/session/'))) {{ Object.defineProperty(window, '__GAJAE_REMOTE_NATIVE__', {{ value: true, configurable: false }}); Object.defineProperty(window, '__GAJAE_NATIVE_BROWSER_TOKEN__', {{ value: {browser_token_js}, configurable: false }}); }}");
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
        // Follow OIDC in this webview. Logout and terminal errors must not
        // silently start another SSO session or show the web password form.
        if navigation.origin().ascii_serialization() == browser_origin
            && navigation
                .path()
                .trim_end_matches('/')
                .eq_ignore_ascii_case("/login")
        {
            let failed = navigation.query_pairs().any(|(key, _)| key == "error");
            let app = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                show_settings(&app);
                app.state::<browser::Controller>().reset(&app);
                if let Ok(mut pending) = app.state::<AppState>().pending_browser_opens.lock() {
                    pending.clear();
                }
                if let Some(view) = app.get_webview("workspace") {
                    let _ = view.close();
                }
                if failed {
                    if let Some(settings) = app.get_webview("settings") {
                        let _ = settings
                            .eval("window.dispatchEvent(new Event('gajae-sign-in-failed'))");
                    }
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
    open_workspace_at(app, origin, WorkspaceTarget::Open(None))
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
    if !settings.remote_control_enabled {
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

#[tauri::command]
async fn toggle_remote_control(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<RemoteControlResult, String> {
    use std::sync::atomic::Ordering;
    let generation = state.revocations.load(Ordering::SeqCst);
    if !enabled {
        // Stop local execution first. Remote peers cannot run commands while
        // the outbound companion is disconnected, even if the server is down.
        // The gate also prevents a concurrent token refresh from relaunching
        // the sidecar after remote control was explicitly switched off.
        let gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
        state.revocations.fetch_add(1, Ordering::SeqCst);
        let stopped = stop_companion(&state);
        let (updated, server) = {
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
    let origin = state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .server_url
        .clone()
        .ok_or("Connect to Gajae and sign in before enabling remote control.")?;
    let secret_path =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
    remote::enroll(&app, &origin, &secret_path).await?;
    if state.revocations.load(Ordering::SeqCst) != generation {
        return Err("Desktop enrollment cancelled".into());
    }
    let restored_workspace = remote::workspace_bootstrap_url(&origin, &secret_path).await?;
    // A system-browser approval lands directly in this same native window.
    // Validate one-shot ticket origin and format even on the first connection.
    open_workspace_at(&app, &origin, WorkspaceTarget::Open(restored_workspace))?;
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
async fn connect_server(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
    configure_only: bool,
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
    let changed = previous.as_deref() != Some(&origin);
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
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    settings.server_url = Some(origin.clone());
    config::save(&state.path, &settings)?;
    drop(settings);
    if configure_only {
        return Ok(());
    }
    open_workspace_at(&app, &origin, WorkspaceTarget::SignIn)
}

#[tauri::command]
async fn pick_shared_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<config::Settings>, String> {
    // Only an explicit local chooser can add a grant. Never accept a raw path
    // supplied by the remote webview or a server request.
    let Some(selected) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|e| e.to_string())?;
    let _gate = state.companion_gate.lock().map_err(|e| e.to_string())?;
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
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
    let origin = state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .server_url
        .clone()
        .ok_or("Connect your Gajae server first")?;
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
        .on_menu_event(|app, event| match event.id().as_ref() {
            "show" => {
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

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_shell::init())
        .invoke_handler({
            let commands: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
                get_settings,
                connect_server,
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
            let path = app.path().app_config_dir()?.join("settings.json");
            let saved = config::load(&path);
            let origin = saved.server_url.clone();
            let auto_connect = saved.remote_control_enabled;
            app.manage(AppState {
                path,
                settings: Mutex::new(saved),
                companion: Mutex::new(None),
                companion_gate: Mutex::new(()),
                authorization: Default::default(),
                showing_settings: true.into(),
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
                        if latest.server_url.as_deref() != Some(&server) {
                            return;
                        }
                        let bootstrap = bootstrap.filter(|_| latest.remote_control_enabled);
                        if let Err(error) = open_workspace_at(
                            &for_window,
                            &server,
                            WorkspaceTarget::Open(bootstrap),
                        ) {
                            eprintln!("Desktop connection error: {error}");
                            show_settings(&for_window);
                        }
                    });
                });
            }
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
                if let Ok(_gate) = state.companion_gate.lock() {
                    let _ = stop_companion(&state);
                };
            }
        });
}
