//! Rust side of the Android `ShellPlugin`.
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, Wry,
};

struct Shell(PluginHandle<Wry>);

#[derive(Deserialize)]
struct ChangeServer {
    requested: bool,
}

#[derive(Deserialize)]
struct SignedIn {
    url: Option<String>,
}

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("gajae-shell")
        .setup(|app, api| {
            app.manage(Shell(
                api.register_android_plugin("com.gajae.mobile", "ShellPlugin")?,
            ));
            Ok(())
        })
        .build()
}

/// Blocks until Android answers, so never call this on the main thread.
fn run<T: DeserializeOwned>(
    app: &AppHandle,
    command: &str,
    payload: impl Serialize,
) -> Result<T, String> {
    app.state::<Shell>()
        .0
        .run_mobile_plugin(command, payload)
        .map_err(|e| e.to_string())
}

pub fn take_change_server(app: &AppHandle) -> Result<bool, String> {
    run::<ChangeServer>(app, "takeChangeServer", ()).map(|answer| answer.requested)
}

/// `certificate` is the fingerprint of the untrusted certificate the user accepted.
#[derive(Serialize)]
pub struct Address {
    pub origin: String,
    pub certificate: Option<String>,
}

/// `other` is a second address of the same server.
pub fn attach(app: &AppHandle, current: &Address, other: Option<&Address>) -> Result<(), String> {
    let payload = serde_json::json!({
        "origin": current.origin,
        "certificate": current.certificate,
        "other": other,
    });
    run::<serde_json::Value>(app, "attach", payload).map(drop)
}

pub fn forget_push(app: &AppHandle) -> Result<(), String> {
    run::<serde_json::Value>(app, "forgetPush", ()).map(drop)
}

pub fn open_external(app: &AppHandle, url: &str) -> Result<(), String> {
    run::<serde_json::Value>(app, "openExternal", serde_json::json!({ "url": url })).map(drop)
}

/// Opens the sign-in tab; answers with the address it returned, or `None` if closed.
pub async fn sign_in(app: &AppHandle, url: &str) -> Result<Option<String>, String> {
    app.state::<Shell>()
        .0
        .run_mobile_plugin_async::<SignedIn>("signIn", serde_json::json!({ "url": url }))
        .await
        .map(|answer| answer.url)
        .map_err(|e| e.to_string())
}

pub fn show_message(app: &AppHandle, text: &str) {
    if let Err(error) =
        run::<serde_json::Value>(app, "showMessage", serde_json::json!({ "text": text }))
    {
        eprintln!("Could not show a message: {error}");
    }
}
