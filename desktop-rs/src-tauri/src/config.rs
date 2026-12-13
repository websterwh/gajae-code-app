//! Local settings and explicit directory grants. No remote webpage can call
//! the Rust commands which read or modify this file.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
};
use url::Url;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub server_url: Option<String>,
    #[serde(default)]
    pub local_mode: bool,
    #[serde(default)]
    pub remote_control_enabled: bool,
    /// Stable native device ID retained across credential renewal/recovery.
    /// The access and renewal proofs remain exclusively in the OS vault.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_device_id: Option<String>,
    /// Server origin that owns `remote_device_id`; IDs are not shared between servers.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_device_origin: Option<String>,
    #[serde(default)]
    pub shared_directories: Vec<String>,
}

pub fn server_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    let mut url = Url::parse(trimmed)
        .map_err(|_| "Enter a complete HTTPS URL, such as https://gjc.example.com".to_owned())?;
    if url.scheme() != "https"
        && !(url.scheme() == "http"
            && matches!(
                url.host_str(),
                Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
            ))
    {
        return Err("Gajae requires HTTPS; plain HTTP is permitted only for local development on this computer.".to_owned());
    }
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err(
            "Enter the Gajae server origin, without a path, query, credentials, or fragment."
                .to_owned(),
        );
    }
    url.set_path("/");
    Ok(url.to_string())
}

pub fn browser_url(input: &str) -> Result<Url, String> {
    let raw = input.trim();
    if raw.contains("://") && !raw.starts_with("https://") && !raw.starts_with("http://") {
        return Err("Only HTTP(S) website URLs are supported.".to_owned());
    }
    let source = if raw.starts_with("https://") || raw.starts_with("http://") {
        raw.to_owned()
    } else {
        format!("https://{raw}")
    };
    let url = Url::parse(&source).map_err(|_| "Invalid browser URL".to_owned())?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTP(S) URLs without embedded credentials are supported.".to_owned());
    }
    Ok(url)
}

pub fn add_directory(settings: &mut Settings, selected: &Path) -> Result<String, String> {
    let canonical =
        fs::canonicalize(selected).map_err(|e| format!("Folder not accessible: {e}"))?;
    if !canonical.is_dir() {
        return Err("Select a directory, not a file.".to_owned());
    }
    if canonical.parent().is_none() {
        return Err("Sharing the entire filesystem root is not allowed.".to_owned());
    }
    let path = canonical
        .to_str()
        .ok_or("Selected folder cannot be represented exactly")?
        .to_owned();
    if !settings.shared_directories.contains(&path) {
        settings.shared_directories.push(path.clone());
    }
    Ok(path)
}

pub fn remove_directory(settings: &mut Settings, path: &str) -> bool {
    let prior = settings.shared_directories.len();
    settings.shared_directories.retain(|item| item != path);
    prior != settings.shared_directories.len()
}

pub fn load(path: &Path) -> Settings {
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str::<Settings>(&contents).ok())
        .unwrap_or_default()
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid configuration directory")?;
    fs::create_dir_all(parent)
        .map_err(|e| format!("Cannot create configuration directory: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
            .map_err(|e| e.to_string())?;
    }
    let temporary: PathBuf = path.with_extension("json.tmp");
    let content = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = fs::OpenOptions::new()
            .create(true)
            .truncate(true)
            .write(true)
            .mode(0o600)
            .open(&temporary)
            .map_err(|e| e.to_string())?;
        file.set_permissions(fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
        file.write_all(&content).map_err(|e| e.to_string())?;
        file.sync_all().map_err(|e| e.to_string())?;
    }
    #[cfg(not(unix))]
    fs::write(&temporary, &content).map_err(|e| e.to_string())?;
    fs::rename(&temporary, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn server_origin_requires_tls_without_credentials_or_paths() {
        assert_eq!(
            server_url("https://gjc.example.org").unwrap(),
            "https://gjc.example.org/"
        );
        assert!(server_url("http://localhost:3005/").is_ok());
        for input in [
            "http://192.168.1.2:3005",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "https://me:secret@gjc.example.org",
            "https://gjc.example.org/path",
            "https://gjc.example.org/?access=secret",
        ] {
            assert!(server_url(input).is_err(), "{input}");
        }
    }
    #[test]
    fn browser_accepts_third_party_pages_but_no_script_urls() {
        assert_eq!(
            browser_url("amazon.com").unwrap().as_str(),
            "https://amazon.com/"
        );
        assert!(browser_url("https://google.com/search?q=x").is_ok());
        assert!(browser_url("javascript:alert(1)").is_err());
        assert!(browser_url("file:///etc/passwd").is_err());
    }
    #[test]
    fn directories_are_explicit_deduplicated_grants() {
        let root = std::env::temp_dir().join(format!("gajae-desktop-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let mut settings = Settings::default();
        settings.remote_device_id = Some(uuid::Uuid::new_v4().to_string());
        settings.remote_device_origin = Some("https://gjc.gleggers.com".into());
        let canonical = add_directory(&mut settings, &root).unwrap();
        assert_eq!(add_directory(&mut settings, &root).unwrap(), canonical);
        assert_eq!(settings.shared_directories.len(), 1);
        let second = root.join("second");
        fs::create_dir(&second).unwrap();
        add_directory(&mut settings, &second).unwrap();
        let path = root.join("settings.json");
        save(&path, &settings).unwrap();
        assert_eq!(load(&path), settings);
        assert!(remove_directory(&mut settings, &canonical));
        save(&path, &settings).unwrap();
        assert_eq!(load(&path).shared_directories, settings.shared_directories);
        assert!(!remove_directory(&mut settings, &canonical));
        fs::remove_dir_all(&root).unwrap();
    }
}
