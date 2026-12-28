//! Non-secret connection preferences, the accepted risks and the last connected origin.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};
use url::Url;

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// The external address, which works from anywhere.
    pub server_url: Option<String>,
    /// The same server on the local network.
    pub local_url: Option<String>,
    #[serde(default)]
    pub using_local: bool,
    /// Origins the user agreed to reach without encryption.
    #[serde(default)]
    pub(crate) http_allowed: BTreeSet<String>,
    /// SHA-256 of the untrusted certificate the user accepted, by origin.
    #[serde(default)]
    pub(crate) certificates: BTreeMap<String, String>,
}

/// The user's agreement to one risk at one address: the untrusted certificate
/// with this fingerprint or, without one, plain HTTP.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct Consent {
    pub address: String,
    pub certificate: Option<String>,
}

impl Settings {
    pub fn active_server(&self) -> Option<Url> {
        let address = if self.using_local {
            self.local_url.as_deref()
        } else {
            self.server_url.as_deref()
        };
        Url::parse(address?).ok().filter(Url::has_host)
    }

    /// The other address of the same server, if the app may use it without asking.
    pub fn other_server(&self) -> Option<Url> {
        let address = if self.using_local {
            self.server_url.as_deref()
        } else {
            self.local_url.as_deref()
        };
        Url::parse(address?)
            .ok()
            .filter(Url::has_host)
            .filter(|url| url.scheme() == "https" || self.allows_http(url))
    }

    /// Whether the address is one the user saved for this server.
    pub fn includes(&self, server: &Url) -> bool {
        [&self.server_url, &self.local_url]
            .into_iter()
            .any(|url| url.as_deref() == Some(server.as_str()))
    }

    pub fn allow(&mut self, consent: Consent) {
        match consent.certificate {
            Some(certificate) => {
                self.certificates.insert(consent.address, certificate);
            }
            None => {
                self.http_allowed.insert(consent.address);
            }
        }
    }

    pub fn certificate(&self, server: &Url) -> Option<&str> {
        self.certificates.get(server.as_str()).map(String::as_str)
    }

    pub(crate) fn forget_certificate(&mut self, server: &Url) {
        self.certificates.remove(server.as_str());
    }

    /// A server that answered over HTTPS needs new consent before HTTP is used again.
    pub(crate) fn forget_http(&mut self, server: &Url) {
        let mut plain = server.clone();
        if plain.set_scheme("http").is_ok() {
            self.http_allowed.remove(plain.as_str());
        }
    }

    pub(crate) fn allows_http(&self, server: &Url) -> bool {
        is_loopback(server) || self.http_allowed.contains(server.as_str())
    }

    /// Such an address must never fall back to HTTP, however it is typed.
    fn is_known_https(&self, server: &Url) -> bool {
        let saved = [&self.server_url, &self.local_url];
        saved
            .into_iter()
            .any(|url| url.as_deref() == Some(server.as_str()))
            || self.certificate(server).is_some()
    }
}

fn is_loopback(url: &Url) -> bool {
    matches!(
        url.host_str(),
        Some("localhost" | "127.0.0.1" | "[::1]" | "::1")
    )
}

/// What the user typed. A bare host means HTTPS, or HTTP if nothing answers there.
#[derive(Debug)]
pub struct Address {
    pub url: Url,
    /// Where to look when HTTPS is unreachable; only for a bare host.
    pub plain: Option<Url>,
    input: String,
}

impl Address {
    pub fn parse(input: &str, saved: &Settings) -> Result<Self, String> {
        let input = input.trim();
        if input.is_empty() {
            return Err("Enter your Gajae server address.".into());
        }
        let bare = !input.contains("://");
        let url = if bare {
            origin(&format!("https://{input}"))?
        } else {
            origin(input)?
        };
        let plain = if bare && !saved.is_known_https(&url) {
            Some(origin(&format!("http://{input}"))?)
        } else {
            None
        };
        Ok(Self {
            url,
            plain,
            input: input.to_owned(),
        })
    }

    /// How to save an address that did not connect: a bare host stays undecided.
    pub fn unresolved(&self) -> String {
        if self.plain.is_some() {
            self.input.clone()
        } else {
            self.url.to_string()
        }
    }
}

fn origin(source: &str) -> Result<Url, String> {
    let url = Url::parse(source)
        .map_err(|_| "Enter a valid address, such as https://gjc.example.com".to_owned())?;
    if !matches!(url.scheme(), "https" | "http") {
        return Err("Gajae requires an HTTPS or HTTP server address.".into());
    }
    // The app serves its own pages on tauri.localhost, which alone may call native code.
    let host = url.host_str().unwrap_or_default().trim_end_matches('.');
    if host.is_empty() || host.ends_with(".localhost") {
        return Err("Enter the address of a Gajae server.".into());
    }
    if !url.username().is_empty()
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

    fn parse(input: &str) -> Result<Address, String> {
        Address::parse(input, &Settings::default())
    }

    #[test]
    fn only_a_bare_host_may_try_http() {
        for input in ["https://gjc.example.com", " https://gjc.example.com/ "] {
            let address = parse(input).unwrap();
            assert_eq!(address.url.as_str(), "https://gjc.example.com/");
            assert_eq!(address.plain, None);
            assert_eq!(address.unresolved(), "https://gjc.example.com/");
        }
        let bare = parse(" 192.168.1.2:3001 ").unwrap();
        assert_eq!(bare.url.as_str(), "https://192.168.1.2:3001/");
        assert_eq!(
            bare.plain.as_ref().unwrap().as_str(),
            "http://192.168.1.2:3001/"
        );
        assert_eq!(bare.unresolved(), "192.168.1.2:3001");
        // The port the user typed holds for both schemes.
        let port = parse("gjc.local:443").unwrap().plain.unwrap();
        assert_eq!(port.as_str(), "http://gjc.local:443/");
        assert_eq!(
            parse("http://gjc.local:3001").unwrap().url.as_str(),
            "http://gjc.local:3001/"
        );
    }

    #[test]
    fn an_address_known_as_https_never_tries_http() {
        let external = Settings {
            server_url: Some("https://gjc.local/".into()),
            ..Settings::default()
        };
        let local = Settings {
            local_url: Some("https://gjc.local/".into()),
            ..Settings::default()
        };
        let mut pinned = Settings::default();
        pinned.allow(Consent {
            address: "https://gjc.local/".into(),
            certificate: Some("aa".into()),
        });
        for mut saved in [external, local, pinned] {
            // Not even with an earlier agreement to HTTP.
            saved.allow(Consent {
                address: "http://gjc.local/".into(),
                certificate: None,
            });
            let address = Address::parse("gjc.local", &saved).unwrap();
            assert_eq!(address.plain, None);
            assert_eq!(address.unresolved(), "https://gjc.local/");
        }
    }

    #[test]
    fn both_addresses_belong_to_one_server() {
        let mut settings = Settings {
            server_url: Some("https://gjc.example.com/".into()),
            local_url: Some("http://192.168.1.2:3001/".into()),
            ..Settings::default()
        };
        let external = Url::parse("https://gjc.example.com").unwrap();
        let local = Url::parse("http://192.168.1.2:3001").unwrap();
        assert!(settings.includes(&external) && settings.includes(&local));
        assert!(!settings.includes(&Url::parse("https://other.example").unwrap()));
        // Plain HTTP needs the user's agreement first.
        assert_eq!(settings.other_server(), None);
        settings.allow(Consent {
            address: local.to_string(),
            certificate: None,
        });
        assert_eq!(settings.other_server(), Some(local));
        settings.using_local = true;
        assert_eq!(settings.other_server(), Some(external));
        // A bare host that never connected has no known scheme.
        settings.using_local = false;
        settings.local_url = Some("gjc.local:8443".into());
        assert_eq!(settings.other_server(), None);
    }

    #[test]
    fn consent_covers_one_origin_and_survives_a_restart() {
        let mut settings: Settings =
            serde_json::from_str(r#"{"serverUrl":"https://a.example/","localUrl":null}"#).unwrap();
        settings.allow(Consent {
            address: "http://192.168.1.2:3001/".into(),
            certificate: None,
        });
        settings.allow(Consent {
            address: "https://192.168.1.2/".into(),
            certificate: Some("aa".into()),
        });
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&settings).unwrap()).unwrap();
        let at = |value| Url::parse(value).unwrap();
        assert!(restored.allows_http(&at("http://192.168.1.2:3001")));
        assert!(!restored.allows_http(&at("http://192.168.1.2:3002")));
        assert!(!restored.allows_http(&at("http://192.168.1.3:3001")));
        assert!(restored.allows_http(&at("http://127.0.0.1:3001")));
        assert_eq!(restored.certificate(&at("https://192.168.1.2")), Some("aa"));
        assert_eq!(restored.certificate(&at("https://192.168.1.2:8443")), None);
    }

    #[test]
    fn settings_from_before_local_addresses_still_load() {
        let path = std::env::temp_dir().join(format!("gajae-{}.json", uuid::Uuid::new_v4()));
        let old = r#"{"serverUrl":"https://a.example/","fallbackUrl":"https://b.example/",
            "usingFallback":true,"httpAllowed":["http://a.example/"],"certificates":{}}"#;
        fs::write(&path, old).unwrap();
        let settings = load(&path);
        fs::remove_file(&path).unwrap();
        let external = Url::parse("https://a.example/").unwrap();
        assert_eq!(settings.active_server(), Some(external));
        assert_eq!(settings.local_url, None);
        assert!(settings.allows_http(&Url::parse("http://a.example/").unwrap()));
    }

    #[test]
    fn rejects_anything_beyond_a_server_origin() {
        for input in [
            "",
            "https://user:pass@gjc.example.com",
            "https://gjc.example.com/path",
            "https://gjc.example.com/?a=1",
            "https://gjc.example.com/#x",
            "javascript://gjc.example.com",
            "http://tauri.localhost",
            "tauri.localhost.",
        ] {
            assert!(parse(input).is_err(), "{input}");
        }
    }
}
