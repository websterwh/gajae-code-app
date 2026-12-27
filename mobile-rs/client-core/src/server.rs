//! Confirms an address is a reachable Gajae server before the app opens it.
use std::time::Duration;
use url::Url;

pub async fn check(server: &Url) -> Result<(), String> {
    let endpoint = server
        .join("/api/auth/oidc/status")
        .map_err(|e| e.to_string())?;
    let response = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(10))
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
    if status.is_success() && body["data"]["loginUrl"].is_string() {
        Ok(())
    } else {
        Err("This address is not a Gajae server.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::serve;

    #[tokio::test]
    async fn accepts_only_a_gajae_server() {
        let gajae = r#"{"success":true,"data":{"loginUrl":"/api/auth/oidc/start"}}"#;
        for (reply, accepted) in [
            (Some((200, gajae)), true),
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
