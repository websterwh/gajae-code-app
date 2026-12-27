//! Single sign-on through the phone's own browser, where passkeys and provider
//! policies work. The server hands back a one-use ticket that sets the normal
//! HttpOnly session cookie inside the app's WebView.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use reqwest::StatusCode;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::{Duration, Instant};
use url::Url;

const START_PATH: &str = "/api/auth/oidc/start";
const AUTHORIZE_PATH: &str = "/api/auth/oidc/desktop/authorize";
const BOOTSTRAP_PATH: &str = "/api/auth/oidc/desktop/bootstrap";
const EXPIRES_AFTER: Duration = Duration::from_secs(9 * 60);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Started {
    request_id: String,
    authorize_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Ticket {
    bootstrap_url: String,
}

/// A sign-in waiting for the user to approve it in the browser.
pub struct PendingSignIn {
    client: reqwest::Client,
    server: Url,
    request_id: String,
    verifier: String,
    pub authorize_url: Url,
}

/// The WebView is about to start the provider flow, which must leave the app.
pub fn starts_sso(server: &Url, target: &Url) -> bool {
    target.origin() == server.origin() && target.path() == START_PATH
}

fn random_secret() -> String {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

fn digest(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// Accepts only a URL on the configured server with the one expected parameter.
fn server_link(server: &Url, link: &str, path: &str, parameter: &str) -> Result<Url, String> {
    let url = server
        .join(link)
        .map_err(|_| "The server returned an invalid sign-in address.".to_owned())?;
    let mut query = url.query_pairs();
    let expected = query.next().is_some_and(|(key, _)| key == parameter) && query.next().is_none();
    if url.origin() != server.origin()
        || url.path() != path
        || url.fragment().is_some()
        || !expected
    {
        return Err("The server returned an unexpected sign-in address.".into());
    }
    Ok(url)
}

impl PendingSignIn {
    pub async fn start(server: &Url, device_name: &str) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| e.to_string())?;
        let verifier = random_secret();
        let endpoint = server
            .join("/api/auth/oidc/desktop/sign-in")
            .map_err(|e| e.to_string())?;
        let response = client
            .post(endpoint)
            .header("X-Gajae-Desktop-Client", "1")
            .json(&serde_json::json!({
                "name": device_name,
                "os": std::env::consts::OS,
                "exchangeHash": digest(&verifier),
            }))
            .send()
            .await
            .map_err(|_| "Could not reach the server to sign in.".to_owned())?;
        if response.status() != StatusCode::CREATED {
            return Err(format!(
                "The server refused to start sign-in (HTTP {}).",
                response.status().as_u16()
            ));
        }
        let started: Started = response
            .json()
            .await
            .map_err(|_| "The server returned an invalid sign-in response.".to_owned())?;
        let authorize_url = server_link(server, &started.authorize_url, AUTHORIZE_PATH, "id")?;
        Ok(Self {
            client,
            server: server.clone(),
            request_id: started.request_id,
            verifier,
            authorize_url,
        })
    }

    /// Waits for approval and returns the one-use address to open in the WebView.
    /// Android suspends networking while the browser is in front, so a failed
    /// poll is retried until the request itself expires.
    pub async fn wait(&self, interval: Duration) -> Result<Url, String> {
        let endpoint = self
            .server
            .join("/api/auth/oidc/desktop/exchange")
            .map_err(|e| e.to_string())?;
        let started = Instant::now();
        while started.elapsed() < EXPIRES_AFTER {
            let answer = self
                .client
                .post(endpoint.clone())
                .header("X-Gajae-Desktop-Client", "1")
                .json(&serde_json::json!({
                    "requestId": self.request_id,
                    "verifier": self.verifier,
                }))
                .send()
                .await;
            match answer {
                Ok(response) if response.status() == StatusCode::CREATED => {
                    let ticket: Ticket = response
                        .json()
                        .await
                        .map_err(|_| "The server returned an invalid sign-in ticket.".to_owned())?;
                    return server_link(
                        &self.server,
                        &ticket.bootstrap_url,
                        BOOTSTRAP_PATH,
                        "ticket",
                    );
                }
                Ok(response) if response.status().is_client_error() => {
                    return Err("Sign-in expired or was refused. Try again.".into());
                }
                _ => tokio::time::sleep(interval).await,
            }
        }
        Err("Sign-in expired. Try again.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io::{Read, Write},
        net::TcpListener,
        thread,
    };

    /// Answers one connection per scripted reply; `None` drops the connection.
    fn serve(replies: Vec<Option<(u16, &'static str)>>) -> Url {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
        thread::spawn(move || {
            for reply in replies {
                let (mut stream, _) = listener.accept().unwrap();
                let mut request = Vec::new();
                let mut buffer = [0u8; 4096];
                while !request.ends_with(b"}") {
                    let read = stream.read(&mut buffer).unwrap();
                    assert!(read > 0, "request ended early");
                    request.extend_from_slice(&buffer[..read]);
                }
                if let Some((status, body)) = reply {
                    write!(
                        stream,
                        "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                    .unwrap();
                }
            }
        });
        url
    }

    const STARTED: &str =
        r#"{"requestId":"r1","authorizeUrl":"/api/auth/oidc/desktop/authorize?id=r1"}"#;

    #[tokio::test]
    async fn waits_through_pending_and_dropped_polls() {
        let server = serve(vec![
            Some((201, STARTED)),
            Some((202, r#"{"pending":true}"#)),
            None,
            Some((502, "{}")),
            Some((
                201,
                r#"{"bootstrapUrl":"/api/auth/oidc/desktop/bootstrap?ticket=t1"}"#,
            )),
        ]);
        let pending = PendingSignIn::start(&server, "Phone").await.unwrap();
        assert_eq!(pending.authorize_url.path(), AUTHORIZE_PATH);
        let ticket = pending.wait(Duration::from_millis(1)).await.unwrap();
        assert_eq!(ticket.origin(), server.origin());
        assert_eq!(ticket.query(), Some("ticket=t1"));
    }

    #[tokio::test]
    async fn a_refused_exchange_is_final() {
        let server = serve(vec![Some((201, STARTED)), Some((401, "{}"))]);
        let pending = PendingSignIn::start(&server, "Phone").await.unwrap();
        assert!(pending.wait(Duration::from_millis(1)).await.is_err());
    }

    #[tokio::test]
    async fn refuses_to_open_another_origin() {
        let server = serve(vec![Some((
            201,
            r#"{"requestId":"r1","authorizeUrl":"https://evil.example/api/auth/oidc/desktop/authorize?id=r1"}"#,
        ))]);
        assert!(PendingSignIn::start(&server, "Phone").await.is_err());
    }

    #[test]
    fn only_the_configured_server_starts_sso() {
        let server = Url::parse("https://gjc.example.com/").unwrap();
        let at = |value: &str| Url::parse(value).unwrap();
        assert!(starts_sso(
            &server,
            &at("https://gjc.example.com/api/auth/oidc/start?returnTo=%2F")
        ));
        assert!(!starts_sso(&server, &at("https://gjc.example.com/login")));
        assert!(!starts_sso(
            &server,
            &at("https://evil.example/api/auth/oidc/start")
        ));
    }
}
