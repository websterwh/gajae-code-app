//! Gajae mobile: a client for an existing Gajae server. It never bundles or
//! starts a server; without an address it can only show the connect screen.
use gajae_client_core::config;
use std::{path::PathBuf, sync::Mutex};
use tauri::{Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

struct AppState {
    path: PathBuf,
    settings: Mutex<config::Settings>,
}

#[tauri::command]
fn saved_server(state: State<'_, AppState>) -> Result<Option<String>, String> {
    Ok(state
        .settings
        .lock()
        .map_err(|e| e.to_string())?
        .server_url
        .clone())
}

#[tauri::command]
fn connect(
    window: WebviewWindow,
    state: State<'_, AppState>,
    address: String,
) -> Result<(), String> {
    let url = config::server_url(&address)?;
    let next = config::Settings {
        server_url: Some(url.to_string()),
    };
    config::save(&state.path, &next)?;
    *state.settings.lock().map_err(|e| e.to_string())? = next;
    window.navigate(url).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![saved_server, connect])
        .setup(|app| {
            let path = app.path().app_config_dir()?.join("settings.json");
            let settings = config::load(&path);
            // A stored address is re-validated: the file is not a trust boundary.
            let start = settings
                .server_url
                .as_deref()
                .and_then(|saved| config::server_url(saved).ok())
                .map_or_else(
                    || WebviewUrl::App("index.html".into()),
                    WebviewUrl::External,
                );
            app.manage(AppState {
                path,
                settings: Mutex::new(settings),
            });
            WebviewWindowBuilder::new(app, "main", start).build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Gajae mobile");
}
