//! Gajae mobile: a client for an existing Gajae server. It never bundles or
//! starts a server; without an address it can only show the connect screen.
#![cfg(target_os = "android")]

mod shell;

use gajae_client_core::{
    config, server,
    sign_in::{starts_sso, SignIn},
};
use serde::Serialize;
use std::{path::PathBuf, sync::Mutex};
use tauri::{
    async_runtime::JoinHandle, AppHandle, Manager, State, Url, WebviewUrl, WebviewWindowBuilder,
};

struct AppState {
    path: PathBuf,
    settings: Mutex<config::Settings>,
    sign_in: Mutex<Option<JoinHandle<()>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Startup {
    server: Option<String>,
    local_server: Option<String>,
    auto_connect: bool,
}

fn current_server(app: &AppHandle) -> Option<Url> {
    let state = app.state::<AppState>();
    let settings = state.settings.lock().ok()?;
    settings.active_server()
}

fn navigate(app: &AppHandle, url: Url) -> Result<(), String> {
    app.get_webview_window("main")
        .ok_or("The app window is unavailable.")?
        .navigate(url)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn startup(app: AppHandle) -> Result<Startup, String> {
    let settings = app
        .state::<AppState>()
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .clone();
    let server = settings.server_url;
    let auto_connect = server.is_some() && !shell::take_change_server(&app)?;
    Ok(Startup {
        server,
        local_server: settings.local_url,
        auto_connect,
    })
}

/// Answers with a risk to accept first, or `None` once connected.
#[tauri::command]
async fn connect(
    app: AppHandle,
    state: State<'_, AppState>,
    attempt: server::Attempt,
) -> Result<Option<server::Prompt>, String> {
    let saved = state.settings.lock().map_err(|e| e.to_string())?.clone();
    let probe_app = app.clone();
    let next = match server::select_with_probe(&attempt, &saved, |url, accepted| {
        let probe_app = probe_app.clone();
        let url = url.clone();
        let accepted = accepted.map(str::to_owned);
        async move { shell::probe_server(&probe_app, &url, accepted.as_deref()).await }
    })
    .await?
    {
        server::Selection::Connected(settings) => settings,
        server::Selection::Ask(prompt) => return Ok(Some(prompt)),
    };
    let url = next.active_server().ok_or("Invalid server address.")?;
    // Moving between the local and the external address is not a new server.
    if current_server(&app).is_some_and(|previous| !next.includes(&previous)) {
        shell::forget_push(&app)?;
    }
    config::save(&state.path, &next)?;
    let address = |url: &Url| shell::Address {
        origin: url.origin().ascii_serialization(),
        certificate: next.certificate(url).map(str::to_owned),
    };
    let current = address(&url);
    let other = next.other_server().as_ref().map(address);
    *state.settings.lock().map_err(|e| e.to_string())? = next;
    shell::attach(&app, &current, other.as_ref())?;
    navigate(&app, url).map(|()| None)
}

/// The server prefers single sign-on, so its password form needs its own entry.
#[tauri::command]
async fn password_sign_in(app: AppHandle) -> Result<(), String> {
    let server = current_server(&app).ok_or("Connect to a server first.")?;
    navigate(&app, server.join("/login").map_err(|e| e.to_string())?)
}

#[tauri::command]
async fn update_status(app: AppHandle) -> Result<serde_json::Value, String> {
    shell::update_status(&app).await
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<serde_json::Value, String> {
    shell::check_update(&app).await
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<serde_json::Value, String> {
    shell::install_update(&app).await
}

async fn sign_in(app: &AppHandle, server: &Url, target: &Url) -> Result<(), String> {
    let (attempt, opened) = SignIn::start(server, target);
    match shell::sign_in(app, opened.as_str()).await? {
        Some(returned) => navigate(app, attempt.finish(&returned)?),
        None => Ok(()), // The user closed the tab.
    }
}

fn begin_sign_in(app: &AppHandle, server: Url, target: Url) {
    let handle = app.clone();
    let task = tauri::async_runtime::spawn(async move {
        if let Err(error) = sign_in(&handle, &server, &target).await {
            shell::show_message(&handle, &error);
        }
    });
    if let Ok(mut current) = app.state::<AppState>().sign_in.lock() {
        if let Some(previous) = current.replace(task) {
            previous.abort();
        }
    }
}

/// Runs on the UI thread: decide here, do the work elsewhere.
fn allow_navigation(app: &AppHandle, url: &Url) -> bool {
    if url.host_str() == Some("tauri.localhost") {
        return true;
    }
    if let Some(server) = current_server(app) {
        if starts_sso(&server, url) {
            begin_sign_in(app, server, url.clone());
            return false;
        }
        if url.origin() == server.origin() {
            return true;
        }
    }
    let (handle, target) = (app.clone(), url.to_string());
    tauri::async_runtime::spawn(async move {
        if let Err(error) = shell::open_external(&handle, &target) {
            shell::show_message(&handle, &error);
        }
    });
    false
}

#[tauri::mobile_entry_point]
pub fn run() {
    tauri::Builder::default()
        .plugin(shell::init())
        .invoke_handler(tauri::generate_handler![
            startup,
            connect,
            password_sign_in,
            update_status,
            check_update,
            install_update
        ])
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            app.manage(AppState {
                settings: Mutex::new(config::load(&path)),
                path,
                sign_in: Mutex::new(None),
            });
            let handle = app.handle().clone();
            WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .on_navigation(move |url| allow_navigation(&handle, url))
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Gajae mobile");
}
