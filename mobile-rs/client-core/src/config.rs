//! Non-secret connection preferences and the last connected origin.
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use url::Url;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub server_url: Option<String>,
    pub fallback_url: Option<String>,
    #[serde(default)]
    pub using_fallback: bool,
}

impl Settings {
    pub fn active_server(&self) -> Option<Url> {
        let address = if self.using_fallback {
            self.fallback_url.as_deref()
        } else {
            self.server_url.as_deref()
        };
        server_url(address?).ok()
    }
}

fn is_loopback(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    )
}

/// Normalizes user input to a server origin. A bare host name means HTTPS.
pub fn server_url(input: &str) -> Result<Url, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Enter your Gajae server address.".into());
    }
    let source = if trimmed.contains("://") {
        trimmed.to_owned()
    } else {
        format!("https://{trimmed}")
    };
    let url = Url::parse(&source)
        .map_err(|_| "Enter a valid address, such as https://gjc.example.com".to_owned())?;
    if url.scheme() != "https" && !(url.scheme() == "http" && is_loopback(&url)) {
        return Err("Gajae requires an HTTPS server address.".into());
    }
    if url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
        || url.path() != "/"
    {
        return Err("Enter only the server address, without a path or credentials.".into());
    }
    Ok(url)
}

pub fn load(path: &Path) -> Settings {
    fs::read_to_string(path)
        .ok()
        .and_then(|contents| serde_json::from_str(&contents).ok())
        .unwrap_or_default()
}

pub fn save(path: &Path, settings: &Settings) -> Result<(), String> {
    let parent = path.parent().ok_or("Invalid settings directory")?;
    fs::create_dir_all(parent).map_err(|e| format!("Cannot create settings directory: {e}"))?;
    let contents = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("tmp");
    fs::write(&temporary, contents).map_err(|e| format!("Cannot save settings: {e}"))?;
    fs::rename(&temporary, path).map_err(|e| format!("Cannot save settings: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_https_origins_and_bare_hosts() {
        for input in [
            "https://gjc.example.com",
            " gjc.example.com ",
            "https://gjc.example.com/",
        ] {
            assert_eq!(
                server_url(input).unwrap().as_str(),
                "https://gjc.example.com/"
            );
        }
        assert_eq!(
            server_url("gjc.example.com:8443").unwrap().as_str(),
            "https://gjc.example.com:8443/"
        );
    }

    #[test]
    fn plain_http_is_limited_to_loopback() {
        assert!(server_url("http://127.0.0.1:3001").is_ok());
        assert!(server_url("http://192.168.1.2:3001").is_err());
        assert!(server_url("http://gjc.example.com").is_err());
    }

    #[test]
    fn rejects_anything_beyond_an_origin() {
        for input in [
            "",
            "https://user:pass@gjc.example.com",
            "https://gjc.example.com/path",
            "https://gjc.example.com/?a=1",
            "https://gjc.example.com/#x",
            "javascript://gjc.example.com",
        ] {
            assert!(server_url(input).is_err(), "{input}");
        }
    }
}
