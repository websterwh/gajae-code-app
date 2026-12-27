//! Confirms an address is a reachable Gajae server before the app opens it.
use crate::{
    config::{Address, Consent, Settings},
    tls::{self, Certificate},
};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

/// One press of *Connect*, with the answers given to its prompts so far.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub address: String,
    pub fallback_address: String,
    pub accepted: Vec<Consent>,
    pub declined: Vec<String>,
}

/// A risk the user must accept before the app opens this address.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Prompt {
    #[serde(flatten)]
    pub consent: Consent,
    /// Another certificate was accepted here before.
    pub changed: bool,
}

#[derive(Debug)]
pub enum Selection {
    /// Includes the accepted risks, so save it.
    Connected(Settings),
    Ask(Prompt),
}

enum Found {
    Server(Url),
    Ask(Prompt),
}

#[derive(Debug)]
enum Failure {
    /// Nothing answered, not even with a certificate.
    Unreachable,
    Untrusted(String),
    Refused(String),
}

const UNREACHABLE: &str = "Could not reach this server. Check the address and your network.";

/// Always retry the preferred address first, even after a successful fallback.
/// Only probe public status; never forward an auth transaction between origins.
pub async fn select(attempt: &Attempt, saved: &Settings) -> Result<Selection, String> {
    let primary = Address::parse(&attempt.address, saved)?;
    let alternate = if attempt.fallback_address.trim().is_empty() {
        None
    } else {
        Some(
            Address::parse(&attempt.fallback_address, saved)
                .map_err(|e| format!("External address: {e}"))?,
        )
    };
    let mut settings = Settings {
        server_url: Some(primary.unresolved()),
        fallback_url: alternate.as_ref().map(Address::unresolved),
        using_fallback: false,
        ..saved.clone()
    };
    for consent in &attempt.accepted {
        settings.allow(consent.clone());
    }
    let other = alternate.filter(|other| other.url != primary.url);
    let seconds = if other.is_some() { 3 } else { 10 };
    let first = match find(&primary, &mut settings, &attempt.declined, seconds).await {
        Ok(Found::Server(url)) => {
            settings.server_url = Some(url.to_string());
            return Ok(Selection::Connected(settings));
        }
        Ok(Found::Ask(prompt)) => return Ok(Selection::Ask(prompt)),
        Err(error) => error,
    };
    let Some(other) = other else {
        return Err(first);
    };
    match find(&other, &mut settings, &attempt.declined, 10).await {
        Ok(Found::Server(url)) => {
            settings.fallback_url = Some(url.to_string());
            settings.using_fallback = true;
            Ok(Selection::Connected(settings))
        }
        Ok(Found::Ask(prompt)) => Ok(Selection::Ask(prompt)),
        Err(second) => Err(format!("Primary: {first} External: {second}")),
    }
}

async fn find(
    address: &Address,
    settings: &mut Settings,
    declined: &[String],
    seconds: u64,
) -> Result<Found, String> {
    let mut url = &address.url;
    let mut result = probe(url, settings.certificate(url), seconds).await;
    if let (Err(Failure::Unreachable), Some(plain)) = (&result, &address.plain) {
        url = plain;
        result = probe(url, None, seconds).await;
    }
    let certificate = match result {
        Ok(certificate) => {
            if certificate == Some(Certificate::Trusted) {
                // The server no longer needs the exception.
                settings.forget_certificate(url);
            }
            if url.scheme() == "https" {
                settings.forget_http(url);
                return Ok(Found::Server(url.clone()));
            }
            if settings.allows_http(url) {
                return Ok(Found::Server(url.clone()));
            }
            None
        }
        Err(Failure::Untrusted(fingerprint)) => Some(fingerprint),
        Err(Failure::Unreachable) => return Err(UNREACHABLE.into()),
        Err(Failure::Refused(error)) => return Err(error),
    };
    if declined.iter().any(|address| address == url.as_str()) {
        return Err("You chose not to connect to this address.".into());
    }
    Ok(Found::Ask(Prompt {
        changed: certificate.is_some() && settings.certificate(url).is_some(),
        consent: Consent {
            address: url.to_string(),
            certificate,
        },
    }))
}

/// Answers with the server's certificate, or `None` over HTTP.
async fn probe(
    server: &Url,
    accepted: Option<&str>,
    seconds: u64,
) -> Result<Option<Certificate>, Failure> {
    let refused = |error: String| Failure::Refused(error);
    let endpoint = server
        .join("/api/auth/oidc/status")
        .map_err(|e| refused(e.to_string()))?;
    let (config, seen) = tls::client(accepted).map_err(refused)?;
    let response = reqwest::Client::builder()
        .use_preconfigured_tls(config)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|e| refused(e.to_string()))?
        .get(endpoint)
        .send()
        .await
        .map_err(|_| match seen.get() {
            None => Failure::Unreachable,
            Some(Certificate::Untrusted(fingerprint)) => Failure::Untrusted(fingerprint.clone()),
            Some(_) => refused(UNREACHABLE.into()),
        })?;
    let status = response.status();
    if status.is_server_error() {
        return Err(refused(format!(
            "The server is not ready (HTTP {}).",
            status.as_u16()
        )));
    }
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    if !status.is_success() || !body["data"]["loginUrl"].is_string() {
        return Err(refused("This address is not a Gajae server.".into()));
    }
    if body["data"]["mobileSignIn"] != true {
        return Err(refused(
            "This server lacks mobile sign-in support. Use a Gajae build with mobile sign-in enabled.".into(),
        ));
    }
    Ok(seen.get().cloned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{certificate, serve, serve_at, serve_tls, READY};

    fn attempt(address: &str, fallback: &str) -> Attempt {
        Attempt {
            address: address.into(),
            fallback_address: fallback.into(),
            ..Attempt::default()
        }
    }

    async fn connected(attempt: &Attempt, saved: &Settings) -> Settings {
        match select(attempt, saved).await.unwrap() {
            Selection::Connected(settings) => settings,
            Selection::Ask(prompt) => panic!("asked about {prompt:?}"),
        }
    }

    async fn asked(attempt: &Attempt, saved: &Settings) -> Prompt {
        match select(attempt, saved).await.unwrap() {
            Selection::Ask(prompt) => prompt,
            Selection::Connected(_) => panic!("connected without asking"),
        }
    }

    fn bare(server: &Url) -> String {
        format!("{}:{}", server.host_str().unwrap(), server.port().unwrap())
    }

    #[tokio::test]
    async fn failover_keeps_preference_and_retries_local_on_reconnect() {
        let local = serve(vec![None, READY]);
        let external = serve(vec![READY]);
        let request = attempt(local.as_str(), external.as_str());
        let saved = connected(&request, &Settings::default()).await;
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!(restored.active_server(), Some(external.clone()));
        let again = attempt(
            restored.server_url.as_deref().unwrap(),
            restored.fallback_url.as_deref().unwrap(),
        );
        let next = connected(&again, &restored).await;
        assert_eq!(next.active_server(), Some(local));
        assert_eq!(next.fallback_url.as_deref(), Some(external.as_str()));
    }

    #[tokio::test]
    async fn invalid_or_unavailable_addresses_do_not_connect() {
        let none = Settings::default();
        let error = select(&attempt("host", "https://bad/path"), &none)
            .await
            .unwrap_err();
        assert!(error.contains("External"));
        let first = serve(vec![Some((200, r#"{"data":{"loginUrl":"/login"}}"#))]);
        let second = serve(vec![Some((503, "{}"))]);
        let error = select(&attempt(first.as_str(), second.as_str()), &none)
            .await
            .unwrap_err();
        assert!(error.contains("mobile sign-in") && error.contains("503"));
        let only = serve(vec![None]);
        assert!(select(&attempt(only.as_str(), " "), &none).await.is_err());
    }

    #[tokio::test]
    async fn accepts_only_a_gajae_server() {
        let old = r#"{"success":true,"data":{"loginUrl":"/api/auth/oidc/start"}}"#;
        for (reply, accepted) in [
            (READY, true),
            (Some((200, old)), false),
            (Some((200, "<html></html>")), false),
            (Some((200, "{}")), false),
            (Some((502, "{}")), false),
            (None, false),
        ] {
            let server = serve(vec![reply]);
            assert_eq!(
                probe(&server, None, 10).await.is_ok(),
                accepted,
                "{reply:?}"
            );
        }
    }

    #[tokio::test]
    async fn plain_http_beyond_loopback_asks_once() {
        // Each bare attempt tries HTTPS first, which uses up one connection.
        let server = serve_at("127.0.0.2", vec![None, READY, None, READY, READY]);
        let mut request = attempt(&bare(&server), "");
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, server.as_str());
        assert_eq!(prompt.consent.certificate, None);
        assert!(!prompt.changed);

        request.accepted.push(prompt.consent);
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(server.clone()));
        connected(&attempt(server.as_str(), ""), &saved).await;
    }

    #[tokio::test]
    async fn declining_the_primary_moves_on_to_the_external_address() {
        let local = serve_at("127.0.0.2", vec![READY, READY]);
        let external = serve(vec![READY]);
        let mut request = attempt(local.as_str(), external.as_str());
        let prompt = asked(&request, &Settings::default()).await;
        request.declined.push(prompt.consent.address);
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(external));
        assert!(!saved.allows_http(&local));
    }

    #[tokio::test]
    async fn a_saved_https_address_is_not_downgraded() {
        // It would answer over HTTP, and loopback needs no consent.
        let server = serve(vec![None, READY]);
        let saved = Settings {
            server_url: Some(format!("https://{}/", bare(&server))),
            ..Settings::default()
        };
        assert!(select(&attempt(&bare(&server), ""), &saved).await.is_err());
    }

    #[tokio::test]
    async fn moving_to_https_withdraws_the_consent_to_http() {
        let (config, fingerprint) = certificate();
        let server = serve_tls(vec![(config, READY)]);
        let plain = Url::parse(&format!("http://{}/", bare(&server))).unwrap();
        let mut saved = Settings::default();
        for (address, certificate) in [(&plain, None), (&server, Some(fingerprint))] {
            saved.allow(Consent {
                address: address.to_string(),
                certificate,
            });
        }
        let saved = connected(&attempt(server.as_str(), ""), &saved).await;
        assert!(!saved.http_allowed.contains(plain.as_str()));
        assert!(saved.certificate(&server).is_some());
    }

    #[tokio::test]
    async fn an_unencrypted_server_is_not_tried_after_a_refused_certificate() {
        let (config, fingerprint) = certificate();
        let server = serve_tls(vec![(config.clone(), None), (config, None)]);
        let mut request = attempt(&bare(&server), "");
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, server.as_str());
        assert_eq!(prompt.consent.certificate, Some(fingerprint));
        request.declined.push(prompt.consent.address);
        let error = select(&request, &Settings::default()).await.unwrap_err();
        assert!(error.contains("chose not"));
    }

    #[tokio::test]
    async fn an_accepted_certificate_is_pinned_and_a_changed_one_asks_again() {
        let (first, accepted) = certificate();
        let (second, replacement) = certificate();
        let server = serve_tls(vec![
            (first.clone(), READY),
            (first.clone(), READY),
            (first, READY),
            (second.clone(), READY),
            (second, READY),
        ]);
        let mut request = attempt(server.as_str(), "");
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.certificate, Some(accepted.clone()));
        assert!(!prompt.changed);

        request.accepted.push(prompt.consent);
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.certificate(&server), Some(accepted.as_str()));

        // The saved consent is enough while the certificate stays the same.
        let mut again = attempt(server.as_str(), "");
        let saved = connected(&again, &saved).await;
        let prompt = asked(&again, &saved).await;
        assert_eq!(prompt.consent.certificate, Some(replacement.clone()));
        assert!(prompt.changed);
        assert_eq!(saved.certificate(&server), Some(accepted.as_str()));

        again.accepted.push(prompt.consent);
        let saved = connected(&again, &saved).await;
        assert_eq!(saved.certificate(&server), Some(replacement.as_str()));
    }
}
