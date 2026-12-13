//! Native browser content is a child webview of the trusted workspace window.
//! The remote UI can ask for navigation and geometry through a narrow, signed
//! custom-URL bridge; neither it nor any third-party web page receives Tauri IPC.

use std::{
    collections::HashMap,
    sync::mpsc::{self, Sender},
};

use sha2::{Digest, Sha256};
use tauri::{
    webview::{NewWindowResponse, PageLoadEvent, WebviewBuilder},
    AppHandle, LogicalPosition, LogicalSize, Manager, WebviewUrl,
};
use url::Url;

// Keep third-party browser cookies separate from the authenticated workspace
// and from other configured servers. Tauri profile IDs work on macOS 14+ and
// Windows, with a separate Linux data directory where supported.
fn third_party_profile(origin: &str) -> ([u8; 16], String) {
    let mut digest = Sha256::new();
    digest.update(b"gajae-third-party-browser-profile-v1\0");
    digest.update(origin.as_bytes());
    let hash = digest.finalize();
    let mut profile = [0u8; 16];
    profile.copy_from_slice(&hash[..16]);
    let directory = profile
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    (profile, directory)
}

pub(crate) fn trusted_workspace_origin(current: &Url, expected: &str) -> bool {
    matches!(current.scheme(), "http" | "https")
        && current.origin().ascii_serialization() == expected
        // Only AppContent SPA routes own the browser panel. Same-origin
        // auth/bootstrap/login handlers are privileged transitions and must
        // not receive panel commands even when their origin matches.
        && (matches!(current.path(), "/" | "/stats" | "/acp" | "/index.html")
            || current.path().starts_with("/session/"))
}

fn permitted_child_navigation(url: &Url, workspace: &Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    // Blocking the whole configured host also prevents accidental HTTP
    // downgrades and alternate-port login surfaces in the third-party profile.
    matches!(url.scheme(), "http" | "https")
        && url.host_str().is_some()
        && url.host_str().map(|host| host.trim_end_matches('.'))
            != workspace.host_str().map(|host| host.trim_end_matches('.'))
        && url.username().is_empty()
        && url.password().is_none()
}

#[derive(Default)]
struct Tabs {
    labels: HashMap<String, String>,
    visible: Option<String>,
}

impl Tabs {
    fn open(&mut self, id: &str, label: String) {
        self.labels.insert(id.to_owned(), label);
        self.visible = Some(id.to_owned());
    }

    fn show(&mut self, id: &str) {
        if self.labels.contains_key(id) {
            self.visible = Some(id.to_owned());
        }
    }

    fn hide(&mut self, id: &str) {
        if self.visible.as_deref() == Some(id) {
            self.visible = None;
        }
    }

    fn hide_all(&mut self) {
        self.visible = None;
    }

    fn close(&mut self, id: &str) -> Option<String> {
        self.hide(id);
        self.labels.remove(id)
    }

    fn close_owner(&mut self, id: &str) -> Vec<String> {
        let Some((owner, _)) = id.rsplit_once(':') else {
            return Vec::new();
        };
        let prefix = format!("{owner}:");
        let ids = self
            .labels
            .keys()
            .filter(|key| key.starts_with(&prefix))
            .cloned()
            .collect::<Vec<_>>();
        ids.iter().filter_map(|key| self.close(key)).collect()
    }
}

#[derive(Debug, Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

impl Bounds {
    fn parse(url: &Url) -> Option<Self> {
        let field = |key| -> Option<f64> {
            let value = url.query_pairs().find(|(name, _)| name == key)?.1;
            let parsed = value.parse::<f64>().ok()?;
            parsed.is_finite().then_some(parsed)
        };
        let bounds = Self {
            x: field("x")?,
            y: field("y")?,
            width: field("width")?,
            height: field("height")?,
        };
        // A malicious or broken page must not position a child outside its
        // window or request enormous native surfaces.
        (bounds.x >= 0.0
            && bounds.y >= 0.0
            && (1.0..=16384.0).contains(&bounds.width)
            && (1.0..=16384.0).contains(&bounds.height)
            && bounds.x <= 16384.0
            && bounds.y <= 16384.0)
            .then_some(bounds)
    }

    fn within_window(self, width: f64, height: f64) -> Option<Self> {
        if !width.is_finite() || !height.is_finite() || self.x >= width || self.y >= height {
            return None;
        }
        let fit = Self {
            width: self.width.min(width - self.x),
            height: self.height.min(height - self.y),
            ..self
        };
        (fit.width >= 1.0 && fit.height >= 1.0).then_some(fit)
    }
}

#[derive(Debug)]
enum Action {
    Open(Url, Bounds),
    Ensure(Url, Bounds),
    Bounds(Bounds),
    Back,
    Forward,
    Reload,
    Hide,
    Close,
    CloseAll,
    OpenExternal(Url),
    OpenSettings,
    /// Internal desktop-origin lifecycle event; never accepted from a page.
    Reset,
    /// Internal OIDC handoff; preserve child webview history while hidden.
    HideAll,
}

#[derive(Debug)]
struct Request {
    id: String,
    action: Action,
}

fn parse_request(url: &Url, token: &str) -> Option<Request> {
    if url.scheme() != "gajae-desktop"
        || url.host_str() != Some("panel")
        || url.path() != "" && url.path() != "/"
        || url.fragment().is_some()
    {
        return None;
    }
    // Reject duplicate or unsolicited parameters, so different parsers never
    // disagree about the address/token actually being authorized.
    let parameters = url.query_pairs().collect::<Vec<_>>();
    if parameters.len() > 8
        || parameters.iter().any(|(key, _)| {
            !matches!(
                key.as_ref(),
                "token" | "id" | "action" | "url" | "x" | "y" | "width" | "height"
            )
        })
    {
        return None;
    }
    let param = |key| {
        let mut matches = parameters.iter().filter(|(name, _)| name == key);
        let result = matches.next()?.1.to_string();
        matches.next().is_none().then_some(result)
    };
    if param("token")?.as_str() != token {
        return None;
    }
    let id = param("id")?;
    if id.is_empty() || id.len() > 256 || id.chars().any(char::is_control) {
        return None;
    }
    let action = match param("action")?.as_str() {
        "open" | "ensure" => {
            let target = param("url")?;
            if target.len() > 8192 {
                return None;
            }
            let destination = if target == "about:blank" {
                Url::parse("about:blank").ok()?
            } else {
                crate::config::browser_url(&target).ok()?
            };
            if param("action")?.as_str() == "ensure" {
                Action::Ensure(destination, Bounds::parse(url)?)
            } else {
                Action::Open(destination, Bounds::parse(url)?)
            }
        }
        "open-external" if id == "workspace" && parameters.len() == 4 => {
            let target = param("url")?;
            if target.len() > 4096 || target.chars().any(char::is_control) {
                return None;
            }
            let destination = Url::parse(&target).ok()?;
            if !matches!(destination.scheme(), "http" | "https")
                || destination.host_str().is_none()
                || !destination.username().is_empty()
                || destination.password().is_some()
            {
                return None;
            }
            Action::OpenExternal(destination)
        }
        "open-settings" if id == "workspace" && parameters.len() == 3 => Action::OpenSettings,
        "bounds" => Action::Bounds(Bounds::parse(url)?),
        "back" => Action::Back,
        "forward" => Action::Forward,
        "reload" => Action::Reload,
        "hide" => Action::Hide,
        "close" => Action::Close,
        "close-all" => Action::CloseAll,
        _ => return None,
    };
    if matches!(action, Action::CloseAll) && id.rsplit_once(':').is_none() {
        return None;
    }
    Some(Request { id, action })
}

struct Message {
    app: AppHandle,
    origin: String,
    token: String,
    request: Request,
}

/// A dedicated queue preserves the order of fast navigation/bounds/close
/// requests. Building a child webview can wait on the UI thread, so the queue
/// itself must run off that thread.
pub struct Controller(Sender<Message>);

impl Controller {
    pub fn new() -> Self {
        let (sender, receiver) = mpsc::channel::<Message>();
        std::thread::spawn(move || {
            let mut tabs = Tabs::default();
            for message in receiver {
                let id = message.request.id.clone();
                let app = message.app.clone();
                let origin = message.origin.clone();
                let token = message.token.clone();
                if let Err(error) = apply(message, &mut tabs) {
                    eprintln!("Embedded browser operation failed: {error}");
                    notify(&app, &origin, &token, &id, "error", None, Some(&error));
                }
            }
        });
        Self(sender)
    }

    pub fn handle(&self, app: &AppHandle, url: &Url, origin: &str, token: &str) {
        // OIDC runs in this same top-level webview. A copied token must never
        // be sufficient while the workspace is on an identity-provider origin.
        // A window with children is no longer a Tauri WebviewWindow.
        let Some(workspace) = app.get_webview("workspace") else {
            return;
        };
        if !workspace
            .url()
            .is_ok_and(|current| trusted_workspace_origin(&current, origin))
        {
            return;
        }
        if let Some(request) = parse_request(url, token) {
            let _ = self.0.send(Message {
                app: app.clone(),
                origin: origin.to_owned(),
                token: token.to_owned(),
                request,
            });
        }
    }

    pub fn reset(&self, app: &AppHandle) {
        let _ = self.0.send(Message {
            app: app.clone(),
            origin: String::new(),
            token: String::new(),
            request: Request {
                id: String::new(),
                action: Action::Reset,
            },
        });
    }

    pub fn hide_all(&self, app: &AppHandle) {
        let _ = self.0.send(Message {
            app: app.clone(),
            origin: String::new(),
            token: String::new(),
            request: Request {
                id: String::new(),
                action: Action::HideAll,
            },
        });
    }
}

fn notify(
    app: &AppHandle,
    origin: &str,
    token: &str,
    id: &str,
    kind: &str,
    url: Option<&str>,
    title: Option<&str>,
) {
    let Some(workspace) = app.get_webview("workspace") else {
        return;
    };
    // Page titles and redirects are untrusted website content. Bound their
    // size before serializing/evaluating an event in the authenticated UI.
    let bounded_url = url.filter(|value| value.len() <= 8192);
    let bounded_title = title.map(|value| value.chars().take(256).collect::<String>());
    let payload = serde_json::json!({
        "id": id,
        "kind": kind,
        "url": bounded_url,
        "title": bounded_title,
    });
    // Evaluate only against the configured origin, even if the top-level
    // workspace has temporarily navigated to an OIDC provider.
    if let (Ok(payload), Ok(origin), Ok(token)) = (
        serde_json::to_string(&payload),
        serde_json::to_string(origin),
        serde_json::to_string(token),
    ) {
        let script = format!(
            "if(location.origin === {origin} && window.__GAJAE_NATIVE_BROWSER_TOKEN__ === {token}) window.dispatchEvent(new CustomEvent('gajae-native-browser-state', {{ detail: {payload} }}));"
        );
        let _ = workspace.eval(&script);
    }
}

fn hide_other(app: &AppHandle, tabs: &mut Tabs, id: &str) -> Result<(), String> {
    if let Some(visible) = tabs.visible.as_ref().filter(|visible| *visible != id) {
        if let Some(label) = tabs.labels.get(visible) {
            if let Some(webview) = app.get_webview(label) {
                webview.hide().map_err(|error| error.to_string())?;
            }
        }
    }
    tabs.visible = None;
    Ok(())
}

fn fit_in_workspace(app: &AppHandle, bounds: Bounds) -> Result<Bounds, String> {
    let window = app.get_window("workspace").ok_or("Workspace is closed")?;
    let pixel_size = window.inner_size().map_err(|error| error.to_string())?;
    let scale = window.scale_factor().map_err(|error| error.to_string())?;
    let logical_size = pixel_size.to_logical::<f64>(scale);
    bounds
        .within_window(logical_size.width, logical_size.height)
        .ok_or_else(|| "Browser bounds are outside the workspace".to_owned())
}

fn apply(message: Message, tabs: &mut Tabs) -> Result<(), String> {
    let Message {
        app,
        origin,
        token,
        request,
    } = message;
    let Request { id, action } = request;
    let is_ensure = matches!(&action, Action::Ensure(..));
    // The sender can leave the trusted Gajae origin before the queued command
    // executes. Keep the same origin guard as Controller::handle at execution.
    if !matches!(action, Action::Reset | Action::HideAll)
        && (app
            .state::<crate::AppState>()
            .showing_settings
            .load(std::sync::atomic::Ordering::SeqCst)
            || !app
                .get_webview("workspace")
                .and_then(|webview| webview.url().ok())
                .is_some_and(|url| trusted_workspace_origin(&url, &origin)))
    {
        return Ok(());
    }
    match action {
        Action::OpenExternal(destination) => {
            use tauri_plugin_shell::ShellExt;
            app.shell()
                .open(destination.to_string(), None)
                .map_err(|_| "Could not open the system browser".to_owned())?;
        }
        Action::OpenSettings => {
            let handle = app.clone();
            app.run_on_main_thread(move || {
                crate::show_settings(&handle);
                if let Some(settings) = handle.get_webview("settings") {
                    let _ = settings.eval("document.getElementById('remote')?.focus(); document.getElementById('remote')?.scrollIntoView({block:'center'});");
                }
            }).map_err(|e| e.to_string())?;
        }
        Action::Reset => {
            // The parent workspace was replaced after changing servers. All
            // child views belong to its former origin and must be discarded.
            for label in tabs.labels.values() {
                if let Some(existing) = app.get_webview(label) {
                    let _ = existing.close();
                }
            }
            tabs.labels.clear();
            tabs.visible = None;
        }
        Action::HideAll => {
            for label in tabs.labels.values() {
                if let Some(existing) = app.get_webview(label) {
                    existing.hide().map_err(|error| error.to_string())?;
                }
            }
            tabs.hide_all();
        }
        Action::CloseAll => {
            // A stale panel unmount must not close new tabs from another
            // session/panel mounted just after it.
            for label in tabs.close_owner(&id) {
                if let Some(existing) = app.get_webview(&label) {
                    let _ = existing.close();
                }
            }
        }
        Action::Open(destination, requested_bounds)
        | Action::Ensure(destination, requested_bounds) => {
            let configured_origin = Url::parse(&origin).map_err(|error| error.to_string())?;
            if !permitted_child_navigation(&destination, &configured_origin) {
                return Err("Cannot open Gajae or a non-HTTP page inside the web browser".into());
            }
            let bounds = fit_in_workspace(&app, requested_bounds)?;
            hide_other(&app, tabs, &id)?;
            if !tabs.labels.contains_key(&id) && tabs.labels.len() >= 24 {
                return Err("The native browser supports at most 24 open tabs.".into());
            }
            let label = tabs
                .labels
                .get(&id)
                .cloned()
                .unwrap_or_else(|| format!("embedded-browser-{}", uuid::Uuid::new_v4()));
            if let Some(existing) = app.get_webview(&label) {
                if !is_ensure {
                    existing
                        .navigate(destination)
                        .map_err(|error| error.to_string())?;
                }
                existing
                    .set_position(LogicalPosition::new(bounds.x, bounds.y))
                    .map_err(|error| error.to_string())?;
                existing
                    .set_size(LogicalSize::new(bounds.width, bounds.height))
                    .map_err(|error| error.to_string())?;
                existing.show().map_err(|error| error.to_string())?;
            } else {
                let workspace = app.get_window("workspace").ok_or("Workspace is closed")?;
                let origin_nav = origin.clone();
                let token_nav = token.clone();
                let id_nav = id.clone();
                let app_nav = app.clone();
                let origin_load = origin.clone();
                let token_load = token.clone();
                let id_load = id.clone();
                let app_load = app.clone();
                let origin_title = origin.clone();
                let token_title = token.clone();
                let id_title = id.clone();
                let app_title = app.clone();
                let origin_popup = origin.clone();
                let token_popup = token.clone();
                let id_popup = id.clone();
                let app_popup = app.clone();
                let popup_workspace = configured_origin.clone();
                let (profile, directory) = third_party_profile(&origin);
                let browser_dir = app
                    .path()
                    .app_data_dir()
                    .map_err(|error| error.to_string())?
                    .join("third-party-browser")
                    .join(directory);
                let builder = WebviewBuilder::new(label.clone(), WebviewUrl::External(destination))
                    .profile_identifier(profile)
                    .data_directory(browser_dir)
                    .on_new_window(move |url, _features| {
                        // A window.open must never create an unmanaged native
                        // window or inherit the source page's opener. Safe
                        // HTTP(S) popups become ordinary managed tabs.
                        if url.as_str() != "about:blank"
                            && permitted_child_navigation(&url, &popup_workspace)
                        {
                            notify(
                                &app_popup,
                                &origin_popup,
                                &token_popup,
                                &id_popup,
                                "popup",
                                Some(url.as_str()),
                                None,
                            );
                        }
                        NewWindowResponse::Deny
                    })
                    .on_navigation(move |url| {
                        let allowed = permitted_child_navigation(url, &configured_origin);
                        if allowed {
                            notify(
                                &app_nav,
                                &origin_nav,
                                &token_nav,
                                &id_nav,
                                "loading",
                                Some(url.as_str()),
                                None,
                            );
                        }
                        allowed
                    })
                    .on_page_load(move |_, payload| {
                        if payload.event() == PageLoadEvent::Finished {
                            notify(
                                &app_load,
                                &origin_load,
                                &token_load,
                                &id_load,
                                "loaded",
                                Some(payload.url().as_str()),
                                None,
                            );
                        }
                    })
                    .on_document_title_changed(move |_, title| {
                        notify(
                            &app_title,
                            &origin_title,
                            &token_title,
                            &id_title,
                            "title",
                            None,
                            Some(&title),
                        );
                    });
                workspace
                    .add_child(
                        builder,
                        LogicalPosition::new(bounds.x, bounds.y),
                        LogicalSize::new(bounds.width, bounds.height),
                    )
                    .map_err(|error| error.to_string())?;
            }
            // Focus explicit navigations, never passive geometry updates.
            if !is_ensure {
                if let Some(view) = app.get_webview(&label) {
                    let _ = view.set_focus();
                }
            }
            tabs.open(&id, label);
        }
        Action::Close => {
            if let Some(label) = tabs.close(&id) {
                if let Some(existing) = app.get_webview(&label) {
                    existing.close().map_err(|error| error.to_string())?;
                }
            }
        }
        Action::Bounds(requested_bounds) => {
            if tabs.labels.contains_key(&id) {
                let bounds = fit_in_workspace(&app, requested_bounds)?;
                hide_other(&app, tabs, &id)?;
                if let Some(existing) = app.get_webview(&tabs.labels[&id]) {
                    existing
                        .set_position(LogicalPosition::new(bounds.x, bounds.y))
                        .map_err(|error| error.to_string())?;
                    existing
                        .set_size(LogicalSize::new(bounds.width, bounds.height))
                        .map_err(|error| error.to_string())?;
                    existing.show().map_err(|error| error.to_string())?;
                }
                tabs.show(&id);
            }
        }
        Action::Hide => {
            if let Some(label) = tabs.labels.get(&id) {
                if let Some(existing) = app.get_webview(label) {
                    existing.hide().map_err(|error| error.to_string())?;
                }
                tabs.hide(&id);
            }
        }
        action => {
            if let Some(label) = tabs.labels.get(&id) {
                if let Some(existing) = app.get_webview(label) {
                    let script = match action {
                        Action::Back => "history.back()",
                        Action::Forward => "history.forward()",
                        Action::Reload => "location.reload()",
                        _ => unreachable!(),
                    };
                    existing.eval(script).map_err(|error| error.to_string())?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        parse_request, permitted_child_navigation, third_party_profile, trusted_workspace_origin,
        Action, Bounds, Tabs,
    };
    use url::Url;

    #[test]
    fn only_authenticated_http_browser_operations_are_accepted() {
        let url = Url::parse("gajae-desktop://panel?token=secret&id=panel-1&action=open&url=https%3A%2F%2Famazon.com%2F&x=10&y=25&width=480&height=600").unwrap();
        assert!(matches!(
            parse_request(&url, "secret").unwrap().action,
            Action::Open(..)
        ));
        assert!(parse_request(&url, "wrong").is_none());
        let ensure = Url::parse("gajae-desktop://panel?token=secret&id=panel-1&action=ensure&url=https%3A%2F%2Famazon.com%2F&x=10&y=25&width=480&height=600").unwrap();
        assert!(matches!(
            parse_request(&ensure, "secret").unwrap().action,
            Action::Ensure(..)
        ));
        for rejected in [
            "gajae-desktop://panel?token=secret&id=one&action=open&url=file%3A%2F%2F%2Fetc%2Fpasswd&x=0&y=0&width=400&height=400",
            "gajae-desktop://panel?token=secret&id=one&action=bounds&x=-1&y=0&width=400&height=400",
            "gajae-desktop://panel?token=secret&id=one&action=bounds&x=0&y=0&width=Infinity&height=400",
            "gajae-desktop://panel?token=secret&id=one&action=exec",
        ] {
            assert!(parse_request(&Url::parse(rejected).unwrap(), "secret").is_none(), "{rejected}");
        }
    }

    #[test]
    fn switching_tabs_retains_distinct_native_views_and_history_owners() {
        let mut tabs = Tabs::default();
        tabs.open("one", "webview-one".into());
        tabs.open("two", "webview-two".into());
        assert_eq!(tabs.labels.len(), 2);
        assert_eq!(tabs.visible.as_deref(), Some("two"));
        tabs.show("one");
        assert_eq!(tabs.visible.as_deref(), Some("one"));
        tabs.hide_all();
        assert!(tabs.visible.is_none());
        assert_eq!(tabs.labels.len(), 2);
        tabs.show("one");
        assert_eq!(
            tabs.labels.get("two").map(String::as_str),
            Some("webview-two")
        );
        tabs.hide("one");
        assert_eq!(tabs.visible, None);
        tabs.show("two");
        assert_eq!(tabs.close("one").as_deref(), Some("webview-one"));
        assert_eq!(tabs.visible.as_deref(), Some("two"));
        assert_eq!(tabs.labels.len(), 1);
        assert_eq!(tabs.close("two").as_deref(), Some("webview-two"));
        assert!(tabs.labels.is_empty());
    }

    #[test]
    fn untrusted_child_cannot_navigate_to_authenticated_workspace() {
        let workspace = Url::parse("https://gajae.example.test:8443/").unwrap();
        for forbidden in [
            "https://gajae.example.test:8443/",
            "https://gajae.example.test/api/auth/oidc/desktop/bootstrap?ticket=secret",
            "http://gajae.example.test:8443/",
            "https://gajae.example.test:9000/",
            "https://gajae.example.test.:8443/",
            "file:///private/secret",
            "javascript:alert(1)",
            "gajae-desktop://panel?token=fake",
            "about:srcdoc",
            "https://user:secret@other.example.test/",
        ] {
            let url = Url::parse(forbidden).unwrap();
            assert!(
                !permitted_child_navigation(&url, &workspace),
                "child was allowed to navigate to {forbidden}"
            );
        }
        for allowed in [
            "about:blank",
            "https://amazon.com/",
            "https://gajae.example.test.evil.test/",
            "http://localhost:5000/",
        ] {
            assert!(
                permitted_child_navigation(&Url::parse(allowed).unwrap(), &workspace),
                "unexpectedly blocked {allowed}"
            );
        }
    }

    #[test]
    fn browser_profiles_are_stable_and_server_isolated() {
        let original = third_party_profile("https://first.example.test");
        assert_eq!(original, third_party_profile("https://first.example.test"));
        assert_ne!(original, third_party_profile("https://second.example.test"));
        assert_eq!(original.1.len(), 32);
        assert!(original.1.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn oidc_redirects_do_not_qualify_as_a_trusted_workspace() {
        let origin = "https://gajae.example.test:8443";
        for route in [
            "https://gajae.example.test:8443/",
            "https://gajae.example.test:8443/session/session-1",
            "https://gajae.example.test:8443/stats",
            "https://gajae.example.test:8443/acp",
        ] {
            assert!(
                trusted_workspace_origin(&Url::parse(route).unwrap(), origin),
                "{route}"
            );
        }
        for forbidden in [
            "https://pocketid.example.test/authorize",
            "https://gajae.example.test.evil.test/",
            "http://gajae.example.test:8443/",
            "https://gajae.example.test:9443/",
            "https://gajae.example.test:8443/api/auth/oidc/desktop/bootstrap?ticket=secret",
            "https://gajae.example.test:8443/login",
            "https://gajae.example.test:8443/auth/callback",
            "https://gajae.example.test:8443/conversations",
            "gajae-desktop://panel?token=test",
        ] {
            assert!(
                !trusted_workspace_origin(&Url::parse(forbidden).unwrap(), origin),
                "trusted the wrong origin: {forbidden}"
            );
        }
    }

    #[test]
    fn owner_scoped_close_all_cannot_close_other_sessions_tabs() {
        let mut tabs = Tabs::default();
        tabs.open("session-a:nonce-a:0", "a-0".into());
        tabs.open("session-a:nonce-a:1", "a-1".into());
        tabs.open("session-b:nonce-b:0", "b-0".into());
        let mut removed = tabs.close_owner("session-a:nonce-a:1");
        removed.sort();
        assert_eq!(removed, ["a-0", "a-1"]);
        assert_eq!(tabs.visible.as_deref(), Some("session-b:nonce-b:0"));
        assert_eq!(
            tabs.labels.get("session-b:nonce-b:0"),
            Some(&"b-0".to_owned())
        );
        assert!(tabs.close_owner("session-a:nonce-a:1").is_empty());
        assert!(tabs.close_owner("session-b").is_empty());
    }

    #[test]
    fn malformed_commands_and_outside_bounds_fail_closed() {
        let accepted = "gajae-desktop://panel?token=secret&id=panel:nonce:0&action=open&url=https%3A%2F%2Fexample.com%2F&x=10&y=25&width=480&height=600";
        assert!(parse_request(&Url::parse(accepted).unwrap(), "secret").is_some());
        for forbidden in [
            "gajae-desktop://panel?token=secret&token=secret&id=tab&action=close",
            "gajae-desktop://panel?token=secret&id=tab&action=bounds&x=10&y=25&width=100&height=100&extra=true",
            "gajae-desktop://panel?token=secret&id=tab&action=close-all",
            "gajae-desktop://panel?token=secret&id=tab&action=bounds&x=10&y=25&width=0&height=100",
            "gajae-desktop://panel?token=secret&id=tab&action=bounds&x=10&y=25&width=NaN&height=100",
        ] {
            assert!(
                parse_request(&Url::parse(forbidden).unwrap(), "secret").is_none(),
                "accepted malformed command {forbidden}"
            );
        }
        let bounds = Bounds {
            x: 450.0,
            y: 200.0,
            width: 900.0,
            height: 500.0,
        };
        let visible = bounds.within_window(600.0, 400.0).unwrap();
        assert_eq!(visible.width, 150.0);
        assert_eq!(visible.height, 200.0);
        assert!(bounds.within_window(100.0, 100.0).is_none());
        assert!(bounds.within_window(f64::NAN, 400.0).is_none());
    }
}
