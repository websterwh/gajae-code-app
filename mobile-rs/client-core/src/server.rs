//! Confirms an address is a reachable Gajae server before the app opens it.
use crate::config::{server_url, Settings};
use std::time::Duration;
use url::Url;

/// Always retry the preferred address first, even after a successful fallback.
/// Only probe public status; never forward an auth transaction between origins.
pub async fn select(address: &str, fallback: &str) -> Result<Settings, String> {
    let primary = server_url(address)?;
    let alternate = if fallback.trim().is_empty() {
        None
    } else {
        Some(server_url(fallback).map_err(|e| format!("External address: {e}"))?)
    };
    let mut settings = Settings {
        server_url: Some(primary.to_string()),
        fallback_url: alternate.as_ref().map(Url::to_string),
        using_fallback: false,
    };
    if let Some(other) = alternate.filter(|url| url != &primary) {
        if let Err(first) = probe(&primary, 3).await {
            check(&other)
                .await
                .map_err(|second| format!("Primary: {first} External: {second}"))?;
            settings.using_fallback = true;
        }
    } else {
        check(&primary).await?;
    }
    Ok(settings)
}

pub async fn check(server: &Url) -> Result<(), String> {
    probe(server, 10).await
}

async fn probe(server: &Url, seconds: u64) -> Result<(), String> {
    let endpoint = server
        .join("/api/auth/oidc/status")
        .map_err(|e| e.to_string())?;
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(seconds))
        .build()
        .map_err(|e| e.to_string())?
        .get(endpoint)
        .send()
        .await
        .map_err(|_| "Could not reach this server. Check the address and your network.")?;
    let status = response.status();
    if status.is_server_error() {
        return Err(format!(
            "The server is not ready (HTTP {}).",
            status.as_u16()
        ));
    }
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    if !status.is_success() || !body["data"]["loginUrl"].is_string() {
        return Err("This address is not a Gajae server.".into());
    }
    if body["data"]["mobileSignIn"] != true {
        return Err(
            "This server lacks mobile sign-in support. Use a Gajae build with mobile sign-in enabled.".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::serve;

    #[tokio::test]
    async fn failover_keeps_preference_and_retries_local_on_reconnect() {
        let ready = Some((
            200,
            r#"{"data":{"loginUrl":"/api/auth/oidc/start","mobileSignIn":true}}"#,
        ));
        let local = serve(vec![None, ready]);
        let external = serve(vec![ready]);
        let saved = select(local.as_str(), external.as_str()).await.unwrap();
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!(restored.active_server(), Some(external.clone()));
        let next = select(
            restored.server_url.as_deref().unwrap(),
            restored.fallback_url.as_deref().unwrap(),
        )
        .await
        .unwrap();
        assert_eq!(next.active_server(), Some(local));
        assert_eq!(next.fallback_url.as_deref(), Some(external.as_str()));
    }

    #[tokio::test]
    async fn invalid_or_unavailable_addresses_do_not_connect() {
        assert!(select("host", "https://bad/path")
            .await
            .unwrap_err()
            .contains("External"));
        let first = serve(vec![Some((200, r#"{"data":{"loginUrl":"/login"}}"#))]);
        let second = serve(vec![Some((503, "{}"))]);
        let error = select(first.as_str(), second.as_str()).await.unwrap_err();
        assert!(error.contains("mobile sign-in") && error.contains("503"));
        let only = serve(vec![None]);
        assert!(select(only.as_str(), " ").await.is_err());
    }

    #[tokio::test]
    async fn accepts_only_a_gajae_server() {
        let old = r#"{"success":true,"data":{"loginUrl":"/api/auth/oidc/start"}}"#;
        let gajae =
            r#"{"success":true,"data":{"loginUrl":"/api/auth/oidc/start","mobileSignIn":true}}"#;
        for (reply, accepted) in [
            (Some((200, gajae)), true),
            (Some((200, old)), false),
            (Some((200, "<html></html>")), false),
            (Some((200, "{}")), false),
            (Some((502, "{}")), false),
            (None, false),
        ] {
            let server = serve(vec![reply]);
            assert_eq!(check(&server).await.is_ok(), accepted, "{reply:?}");
        }
    }
}
