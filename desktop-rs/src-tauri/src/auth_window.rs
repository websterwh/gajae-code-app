//! Open the OIDC authorization request in the user's system browser.
//!
//! Pocket ID login and passkeys must run in the user's ordinary browser, not
//! in a privileged Gajae WebView or an isolated embedded WebView that cannot
//! share the browser's existing identity-provider session.

use std::net::IpAddr;
use std::process::{Command, Stdio};
use url::Url;

fn is_loopback_host(url: &Url) -> bool {
    url.host_str().is_some_and(|host| {
        let host = host
            .strip_prefix('[')
            .and_then(|host| host.strip_suffix(']'))
            .unwrap_or(host);
        host == "localhost"
            || host
                .parse::<IpAddr>()
                .is_ok_and(|address| address.is_loopback())
    })
}

fn validate_authorize_url(expected_origin: &Url, authorize: &Url) -> Result<(), String> {
    let expected_is_valid = expected_origin.host_str().is_some()
        && expected_origin.username().is_empty()
        && expected_origin.password().is_none()
        && expected_origin.path() == "/"
        && expected_origin.query().is_none()
        && expected_origin.fragment().is_none()
        && (expected_origin.scheme() == "https"
            || (expected_origin.scheme() == "http" && is_loopback_host(expected_origin)));
    let same_origin = expected_origin.origin() == authorize.origin();
    let request_id = authorize
        .query_pairs()
        .filter(|(name, _)| name == "id")
        .count()
        == 1
        && authorize.query_pairs().count() == 1
        && authorize
            .query_pairs()
            .find(|(name, _)| name == "id")
            .is_some_and(|(_, value)| uuid::Uuid::parse_str(&value).is_ok());

    if !expected_is_valid
        || !same_origin
        || !authorize.username().is_empty()
        || authorize.password().is_some()
        || authorize.fragment().is_some()
        || authorize.path() != "/api/auth/oidc/desktop/authorize"
        || !request_id
    {
        return Err("Refusing an untrusted desktop authorization URL.".into());
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn system_browser_command(url: &str) -> Command {
    let mut command = Command::new("open");
    command.arg(url);
    command
}

#[cfg(target_os = "windows")]
fn system_browser_command(url: &str) -> Command {
    let mut command = Command::new("rundll32.exe");
    command.args(["url.dll,FileProtocolHandler", url]);
    command
}

#[cfg(target_os = "linux")]
fn system_browser_command(url: &str) -> Command {
    let mut command = Command::new("xdg-open");
    command.arg(url);
    command
}

pub(crate) fn open_system_browser(expected_origin: Url, authorize: Url) -> Result<(), String> {
    validate_authorize_url(&expected_origin, &authorize)?;
    system_browser_command(authorize.as_str())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| "Could not open the system browser for Pocket ID sign-in.".to_owned())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::validate_authorize_url;
    use url::Url;

    const REQUEST_ID: &str = "7b3a92bd-5e2d-4f4c-a0b7-5d5e1d6b30a1";

    #[test]
    fn accepts_configured_https_desktop_authorization_url() {
        let expected = Url::parse("https://gjc.gleggers.com/").unwrap();
        let url = Url::parse(&format!(
            "https://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
        ))
        .unwrap();
        assert!(validate_authorize_url(&expected, &url).is_ok());
    }

    #[test]
    fn accepts_self_hosted_https_origin_and_non_default_port() {
        let expected = Url::parse("https://gajae.example.net:8443/").unwrap();
        let url = Url::parse(&format!(
            "https://gajae.example.net:8443/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
        ))
        .unwrap();
        assert!(validate_authorize_url(&expected, &url).is_ok());
    }

    #[test]
    fn accepts_http_only_for_configured_loopback_desktop_authorization() {
        let expected = Url::parse("http://127.0.0.1:43127/").unwrap();
        let url = Url::parse(&format!(
            "http://127.0.0.1:43127/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
        ))
        .unwrap();
        assert!(validate_authorize_url(&expected, &url).is_ok());
    }

    #[test]
    fn accepts_ipv6_and_localhost_loopback_development_origins() {
        for origin in ["http://[::1]:43127/", "http://localhost:43127/"] {
            let expected = Url::parse(origin).unwrap();
            let authorize = expected
                .join(&format!("api/auth/oidc/desktop/authorize?id={REQUEST_ID}"))
                .unwrap();
            assert!(
                validate_authorize_url(&expected, &authorize).is_ok(),
                "{origin}"
            );
        }
    }

    #[test]
    fn rejects_different_https_host_even_when_path_and_request_id_are_valid() {
        let expected = Url::parse("https://gjc.gleggers.com/").unwrap();
        let evil = Url::parse(&format!(
            "https://evil.example/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
        ))
        .unwrap();
        assert!(validate_authorize_url(&expected, &evil).is_err());
    }

    #[test]
    fn rejects_different_port_or_scheme() {
        let expected = Url::parse("https://gajae.example.net:8443/").unwrap();
        for value in [
            format!(
                "https://gajae.example.net:9443/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
            ),
            format!(
                "http://gajae.example.net:8443/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
            ),
        ] {
            let authorize = Url::parse(&value).unwrap();
            assert!(
                validate_authorize_url(&expected, &authorize).is_err(),
                "accepted {value}"
            );
        }
    }

    #[test]
    fn rejects_untrusted_or_malformed_authorization_urls() {
        let expected = Url::parse("https://gjc.gleggers.com/").unwrap();
        for value in [
            format!("http://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"),
            format!("https://user:pass@gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"),
            format!("https://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}#fragment"),
            format!("https://gjc.gleggers.com/other?id={REQUEST_ID}"),
            format!("https://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}&next=evil"),
            format!("https://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}&id={REQUEST_ID}"),
            "file:///etc/passwd".to_owned(),
            "https://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id=not-a-uuid".to_owned(),
        ] {
            let url = Url::parse(&value).unwrap();
            assert!(validate_authorize_url(&expected, &url).is_err(), "accepted {value}");
        }
    }

    #[test]
    fn rejects_untrusted_expected_origins() {
        let authorize = Url::parse(&format!(
            "http://gjc.gleggers.com/api/auth/oidc/desktop/authorize?id={REQUEST_ID}"
        ))
        .unwrap();
        for value in [
            "http://gjc.gleggers.com/",
            "https://user:pass@gjc.gleggers.com/",
            "https://gjc.gleggers.com/path",
            "https://gjc.gleggers.com/?query=1",
        ] {
            let expected = Url::parse(value).unwrap();
            assert!(
                validate_authorize_url(&expected, &authorize).is_err(),
                "accepted {value}"
            );
        }
    }
}
