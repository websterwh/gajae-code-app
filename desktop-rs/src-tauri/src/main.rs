#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod config;
mod notifications;
mod remote;

use std::{path::PathBuf, sync::Mutex};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Manager, State, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_shell::{process::CommandChild, ShellExt};

struct AppState {
    path: PathBuf,
    settings: Mutex<config::Settings>,
    companion: Mutex<Option<CommandChild>>,
}

fn open_workspace(app: &tauri::AppHandle, origin: &str) -> Result<(), String> {
    let url = config::server_url(origin)?;
    if let Some(existing) = app.get_webview_window("workspace") {
        // Showing a hidden window must not reload the conversation or
        // interrupt a pending Pocket ID sign-in redirect.
        existing.show().map_err(|e| e.to_string())?;
        existing.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    // A remote webpage is deliberately not listed in any Tauri capabilities.
    // Navigation outside this origin is allowed for OIDC redirects; it does
    // not inherit filesystem, shell, or settings permissions.
    // The remote app can open a native browser through this narrow URI,
    // but receives no Tauri IPC capabilities and cannot read host files.
    let expected_origin = url::Url::parse(&url)
        .map_err(|e| e.to_string())?
        .origin()
        .ascii_serialization();
    let expected_origin_js = serde_json::to_string(&expected_origin).map_err(|e| e.to_string())?;
    let script = format!("if (location.origin === {expected_origin_js}) Object.defineProperty(window, '__GAJAE_REMOTE_NATIVE__', {{ value: true, configurable: false }});");
    let handle = app.clone();
    WebviewWindowBuilder::new(
        app,
        "workspace",
        WebviewUrl::External(url.parse().map_err(|e: url::ParseError| e.to_string())?),
    )
    .initialization_script(&script)
    .on_navigation(move |navigation| {
        if navigation.scheme() != "gajae-desktop" {
            return true;
        }
        if let Some(destination) = config::native_browser_navigation(navigation) {
            let owner = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                let state = owner.state::<AppState>();
                if let Err(error) =
                    open_native_browser(owner.clone(), state, destination.to_string())
                {
                    eprintln!("Cannot open native browser: {error}");
                }
            });
        }
        false
    })
    .title("Gajae Desktop")
    .inner_size(1250.0, 820.0)
    .min_inner_size(540.0, 390.0)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn stop_companion(state: &AppState) -> Result<(), String> {
    if let Some(child) = state.companion.lock().map_err(|e| e.to_string())?.take() {
        child.kill().map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn start_companion(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    let settings = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let server = settings.server_url.ok_or("Connect to Gajae first")?;
    let secret_path =
        remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &server);
    if remote::read_credential(&secret_path).is_none() {
        return Err(
            "This device is not enrolled. Sign in and turn on remote control in Settings.".into(),
        );
    }
    let mut arguments = vec![
        format!("--server={}", remote::companion_ws_url(&server)?),
        format!("--state={}", secret_path.display()),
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
    tauri::async_runtime::spawn(async move { while receiver.recv().await.is_some() {} });
    *state.companion.lock().map_err(|e| e.to_string())? = Some(child);
    Ok(())
}

fn restart_companion(app: &tauri::AppHandle, state: &AppState) -> Result<(), String> {
    stop_companion(state)?;
    start_companion(app, state)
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
    if !enabled {
        // Stop local execution first. Remote peers cannot run commands while
        // the outbound companion is disconnected, even if the server is down.
        stop_companion(&state)?;
        let (updated, server) = {
            let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
            settings.remote_control_enabled = false;
            config::save(&state.path, &settings)?;
            (settings.clone(), settings.server_url.clone())
        };
        if let Some(origin) = server {
            let secret_path =
                remote::credential_path(state.path.parent().ok_or("Invalid config path")?, &origin);
            remote::revoke(&app, &origin, &secret_path).await?;
        }
        return Ok(RemoteControlResult {
            settings: updated,
            driver_warning: None,
        });
    }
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
    {
        let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
        settings.remote_control_enabled = true;
        config::save(&state.path, &settings)?;
    }
    let driver_warning = ensure_desktop_driver(&app).await.err();
    if let Err(error) = restart_companion(&app, &state) {
        let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
        settings.remote_control_enabled = false;
        config::save(&state.path, &settings)?;
        return Err(error);
    }
    let result = state.settings.lock().map_err(|e| e.to_string())?.clone();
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
fn connect_server(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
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
        if let Some(existing) = app.get_webview_window("workspace") {
            existing
                .navigate(origin.parse().map_err(|e: url::ParseError| e.to_string())?)
                .map_err(|e| e.to_string())?;
        }
    }
    open_workspace(&app, &origin)?;
    let mut settings = state.settings.lock().map_err(|e| e.to_string())?;
    settings.server_url = Some(origin);
    config::save(&state.path, &settings)?;
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.hide();
    }
    Ok(())
}

#[tauri::command]
fn pick_shared_directory(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<config::Settings>, String> {
    // Only an explicit local chooser can add a grant. Never accept a raw path
    // supplied by the remote webview or a server request.
    let Some(selected) = app.dialog().file().blocking_pick_folder() else {
        return Ok(None);
    };
    let path = selected.into_path().map_err(|e| e.to_string())?;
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
fn open_native_browser(
    app: tauri::AppHandle,
    _state: State<'_, AppState>,
    url: String,
) -> Result<(), String> {
    let destination = config::browser_url(&url)?;
    // The native webview renders a top-level website, not an iframe or frame stream.
    // Third-party content receives zero Tauri IPC permissions.
    if let Some(window) = app.get_webview_window("native-browser") {
        window.navigate(destination).map_err(|e| e.to_string())?;
        window.show().map_err(|e| e.to_string())?;
        window.set_focus().map_err(|e| e.to_string())?;
        return Ok(());
    }
    WebviewWindowBuilder::new(&app, "native-browser", WebviewUrl::External(destination))
        .title("Gajae · Native Browser")
        .inner_size(1100.0, 760.0)
        .min_inner_size(500.0, 350.0)
        .build()
        .map_err(|e| e.to_string())?;
    Ok(())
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
    if let Some(window) = app.get_webview_window("settings") {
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
                let state = app.state::<AppState>();
                let _ = open_native_browser(app.clone(), state, "https://example.com".into());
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
        .invoke_handler(tauri::generate_handler![
            get_settings,
            connect_server,
            toggle_remote_control,
            pick_shared_directory,
            remove_shared_directory,
            open_native_browser,
            test_notification
        ])
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            let saved = config::load(&path);
            let origin = saved.server_url.clone();
            let auto_connect = saved.remote_control_enabled;
            app.manage(AppState {
                path,
                settings: Mutex::new(saved),
                companion: Mutex::new(None),
            });
            if auto_connect {
                if let Err(error) = start_companion(app.handle(), &app.state::<AppState>()) {
                    eprintln!("Remote computer companion is not connected: {error}");
                }
            }
            create_tray(app)?;
            notifications::start(app.handle().clone());
            if let Some(server) = origin {
                if let Err(error) = open_workspace(app.handle(), &server) {
                    eprintln!("Desktop connection error: {error}");
                } else if let Some(window) = app.get_webview_window("settings") {
                    let _ = window.hide();
                }
            }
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
                let _ = stop_companion(&state);
            }
        });
}
