//! Confirms an address is a reachable Gajae server before the app opens it.
use crate::{
    config::{Address, Consent, Settings},
    tls::{self, Certificate},
};
use serde::{Deserialize, Serialize};
use std::{
    future::{poll_fn, Future},
    pin::pin,
    task::Poll,
    thread,
    time::{Duration, Instant},
};
use url::Url;

/// One press of *Connect*, with the answers given to its prompts so far.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    /// The external address, which works from anywhere.
    pub address: String,
    /// The same server on the local network; may be empty.
    pub local_address: String,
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

#[derive(Debug)]
enum Found {
    Server {
        url: Url,
        /// The certificate is valid without the user's exception.
        trusted: bool,
    },
    Ask(Prompt),
}

/// Outcome of probing a single server origin.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ProbeResult {
    /// Answered as a Gajae server with mobile sign-in. `trusted` is true when
    /// the TLS certificate was valid without a user exception.
    Ready { trusted: bool },
    /// Plain HTTP answered as a Gajae server (consent may still be required).
    PlainReady,
    /// TLS certificate was not trusted; carries the SHA-256 fingerprint.
    Untrusted(String),
    /// Could not reach the server; carries a diagnostic detail if known.
    Unreachable(Option<String>),
    /// Server answered with a redirect to HTTPS on the same origin.
    RedirectsToHttps,
    /// Server answered, but cannot be used.
    Refused(String),
}

const UNREACHABLE: &str = "Could not reach this server. Check the address and your network.";

const TIMEOUT: Duration = Duration::from_secs(10);

/// How long an external address that is ready waits for the local one.
const HEAD_START: Duration = Duration::from_millis(1500);

fn unreachable_message(detail: Option<&str>) -> String {
    match detail.map(str::trim).filter(|s| !s.is_empty()) {
        Some(detail) => format!("{UNREACHABLE} ({detail})"),
        None => UNREACHABLE.into(),
    }
}

/// Tries the local address again on every attempt, whichever was used last.
/// Only probe public status; never forward an auth transaction between origins.
pub async fn select(attempt: &Attempt, saved: &Settings) -> Result<Selection, String> {
    select_with_probe(attempt, saved, |url, accepted| {
        let url = url.clone();
        let accepted = accepted.map(str::to_owned);
        async move { probe(&url, accepted.as_deref()).await }
    })
    .await
}

/// Like [`select`], using a platform-supplied probe (for example OkHttp on Android).
pub async fn select_with_probe<F, Fut>(
    attempt: &Attempt,
    saved: &Settings,
    prober: F,
) -> Result<Selection, String>
where
    F: Fn(&Url, Option<&str>) -> Fut,
    Fut: Future<Output = ProbeResult>,
{
    let (external, local) = if attempt.local_address.trim().is_empty() {
        (Address::parse(&attempt.address, saved)?, None)
    } else {
        let parse = |name: &str, input: &str| {
            Address::parse(input, saved).map_err(|e| format!("{name}: {e}"))
        };
        (
            parse("External", &attempt.address)?,
            Some(parse("Local", &attempt.local_address)?),
        )
    };
    let mut settings = Settings {
        server_url: Some(external.unresolved()),
        local_url: local.as_ref().map(Address::unresolved),
        using_local: false,
        ..saved.clone()
    };
    for consent in &attempt.accepted {
        settings.allow(consent.clone());
    }
    let (found, using_local) = match local.filter(|local| local.url != external.url) {
        Some(local) => {
            prefer_local(
                find(&local, &settings, &attempt.declined, &prober),
                find(&external, &settings, &attempt.declined, &prober),
            )
            .await?
        }
        None => (
            find(&external, &settings, &attempt.declined, &prober).await?,
            false,
        ),
    };
    let (url, trusted) = match found {
        Found::Server { url, trusted } => (url, trusted),
        Found::Ask(prompt) => return Ok(Selection::Ask(prompt)),
    };
    if trusted {
        // The server no longer needs the exception.
        settings.forget_certificate(&url);
    }
    if url.scheme() == "https" {
        settings.forget_http(&url);
    }
    settings.using_local = using_local;
    if using_local {
        settings.local_url = Some(url.to_string());
    } else {
        settings.server_url = Some(url.to_string());
    }
    Ok(Selection::Connected(settings))
}

/// Probes both addresses at once; also answers whether the result is the local one.
///
/// Local wins if it answers within its head start, even if the user must first
/// accept a risk there: they asked for this address, and accepting is remembered.
/// After that, whichever connects first wins, and local may only ask if external fails.
async fn prefer_local(
    local: impl Future<Output = Result<Found, String>>,
    external: impl Future<Output = Result<Found, String>>,
) -> Result<(Found, bool), String> {
    let (mut local, mut external) = (pin!(local), pin!(external));
    let mut head_start = pin!(sleep(HEAD_START));
    let (mut at_home, mut away) = (None, None);
    let mut early = true;
    poll_fn(|context| {
        early = early && head_start.as_mut().poll(context).is_pending();
        if at_home.is_none() {
            if let Poll::Ready(result) = local.as_mut().poll(context) {
                at_home = Some(result);
            }
        }
        if away.is_none() {
            if let Poll::Ready(result) = external.as_mut().poll(context) {
                away = Some(result);
            }
        }
        let use_local = match (&at_home, &away) {
            (Some(Ok(Found::Server { .. })), _) => true,
            (Some(Ok(Found::Ask(_))), other) if early || matches!(other, Some(Err(_))) => true,
            (Some(Err(local)), Some(Err(external))) => {
                return Poll::Ready(Err(format!("External: {external}\nLocal: {local}")));
            }
            (local, Some(Ok(_))) if !early || matches!(local, Some(Err(_))) => false,
            _ => return Poll::Pending,
        };
        let result = if use_local {
            at_home.take()
        } else {
            away.take()
        };
        match result {
            Some(result) => Poll::Ready(result.map(|found| (found, use_local))),
            None => Poll::Pending,
        }
    })
    .await
}

/// A thread, because this crate does not otherwise depend on an async runtime's timers.
async fn sleep(duration: Duration) {
    let end = Instant::now() + duration;
    let mut started = false;
    poll_fn(|context| {
        if Instant::now() >= end {
            return Poll::Ready(());
        }
        if !started {
            started = true;
            let waker = context.waker().clone();
            thread::spawn(move || {
                thread::sleep(end.saturating_duration_since(Instant::now()));
                waker.wake();
            });
        }
        Poll::Pending
    })
    .await;
}

async fn find<F, Fut>(
    address: &Address,
    settings: &Settings,
    declined: &[String],
    prober: &F,
) -> Result<Found, String>
where
    F: Fn(&Url, Option<&str>) -> Fut,
    Fut: Future<Output = ProbeResult>,
{
    let mut url = &address.url;
    let mut result = prober(url, settings.certificate(url)).await;
    if let (ProbeResult::Unreachable(https_detail), Some(plain)) = (&result, &address.plain) {
        let https_detail = https_detail.clone();
        let plain_result = prober(plain, None).await;
        match plain_result {
            // A redirect from HTTP to HTTPS (e.g. Cloudflare) means HTTPS is the real endpoint,
            // so preserve the HTTPS failure instead of calling the server invalid.
            ProbeResult::RedirectsToHttps | ProbeResult::Unreachable(_) => {
                result = ProbeResult::Unreachable(https_detail);
            }
            other => {
                url = plain;
                result = other;
            }
        }
    }
    let certificate = match result {
        ProbeResult::Ready { trusted } => {
            if url.scheme() == "https" || settings.allows_http(url) {
                return Ok(Found::Server {
                    url: url.clone(),
                    trusted,
                });
            }
            None
        }
        ProbeResult::PlainReady => {
            if settings.allows_http(url) {
                return Ok(Found::Server {
                    url: url.clone(),
                    trusted: false,
                });
            }
            None
        }
        ProbeResult::Untrusted(fingerprint) => Some(fingerprint),
        ProbeResult::Unreachable(detail) => return Err(unreachable_message(detail.as_deref())),
        ProbeResult::RedirectsToHttps => return Err(unreachable_message(None)),
        ProbeResult::Refused(error) => return Err(error),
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

fn describe_error(error: &reqwest::Error) -> String {
    let mut message = error.to_string();
    let mut source = std::error::Error::source(error);
    while let Some(cause) = source {
        let text = cause.to_string();
        if !text.is_empty() && !message.contains(&text) {
            message.push_str(": ");
            message.push_str(&text);
        }
        source = cause.source();
    }
    message
}

fn redirects_to_https_same_host(plain: &Url, response: &reqwest::Response) -> bool {
    if !response.status().is_redirection() {
        return false;
    }
    let Some(location) = response
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|value| value.to_str().ok())
    else {
        return false;
    };
    let Ok(target) = plain.join(location) else {
        return false;
    };
    target.scheme() == "https" && target.host_str() == plain.host_str()
}

/// Probes using reqwest/rustls. Used on non-Android hosts and in unit tests.
async fn probe(server: &Url, accepted: Option<&str>) -> ProbeResult {
    let endpoint = match server.join("/api/auth/oidc/status") {
        Ok(url) => url,
        Err(e) => return ProbeResult::Refused(e.to_string()),
    };
    let (config, seen) = match tls::client(accepted) {
        Ok(pair) => pair,
        Err(e) => return ProbeResult::Refused(e),
    };
    let client = match reqwest::Client::builder()
        .use_preconfigured_tls(config)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("GajaeMobile")
        .timeout(TIMEOUT)
        .build()
    {
        Ok(client) => client,
        Err(e) => return ProbeResult::Refused(e.to_string()),
    };
    let response = match client.get(endpoint).send().await {
        Ok(response) => response,
        Err(error) => {
            let detail = describe_error(&error);
            return match seen.get() {
                None => ProbeResult::Unreachable(Some(detail)),
                Some(Certificate::Untrusted(fingerprint)) => {
                    ProbeResult::Untrusted(fingerprint.clone())
                }
                Some(_) => ProbeResult::Refused(unreachable_message(Some(&detail))),
            };
        }
    };
    if server.scheme() == "http" && redirects_to_https_same_host(server, &response) {
        return ProbeResult::RedirectsToHttps;
    }
    let status = response.status();
    if status.is_server_error() {
        return ProbeResult::Refused(format!(
            "The server is not ready (HTTP {}).",
            status.as_u16()
        ));
    }
    let body: serde_json::Value = response.json().await.unwrap_or_default();
    if !status.is_success() || !body["data"]["loginUrl"].is_string() {
        return ProbeResult::Refused("This address is not a Gajae server.".into());
    }
    if body["data"]["mobileSignIn"] != true {
        return ProbeResult::Refused(
            "This server lacks mobile sign-in support. Use a Gajae build with mobile sign-in enabled.".into(),
        );
    }
    match seen.get() {
        Some(cert) => ProbeResult::Ready {
            trusted: *cert == Certificate::Trusted,
        },
        None => ProbeResult::PlainReady,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{certificate, serve, serve_at, serve_tls, READY};
    use std::{
        io::{Read, Write},
        net::TcpListener,
    };

    const NEVER: Duration = Duration::from_secs(60);

    fn attempt(address: &str, local: &str) -> Attempt {
        Attempt {
            address: address.into(),
            local_address: local.into(),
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

    /// Answers every connection after `delay`, even if the client gave up on others.
    fn serve_after(host: &str, delay: Duration, status: u16) -> Url {
        let listener = TcpListener::bind((host, 0)).unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                thread::spawn(move || {
                    let _ = stream.read(&mut [0; 4096]);
                    thread::sleep(delay);
                    let body = READY.unwrap().1;
                    let length = body.len();
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status} X\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                    );
                });
            }
        });
        Url::parse(&url).unwrap()
    }

    const fn ms(milliseconds: u64) -> Duration {
        Duration::from_millis(milliseconds)
    }

    #[tokio::test]
    async fn local_is_used_if_it_answers_within_its_head_start() {
        let external = serve_after("127.0.0.1", ms(0), 200);
        let local = serve_after("127.0.0.1", ms(500), 200);
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert!(saved.using_local);
        assert_eq!(saved.active_server(), Some(local));
        assert_eq!(saved.server_url.as_deref(), Some(external.as_str()));
    }

    #[tokio::test]
    async fn a_local_address_that_is_ready_does_not_wait_for_external() {
        let external = serve_after("127.0.0.1", NEVER, 200);
        let local = serve_after("127.0.0.1", ms(0), 200);
        let started = Instant::now();
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(local));
        assert!(started.elapsed() < HEAD_START);
    }

    #[tokio::test]
    async fn a_slow_local_address_does_not_hold_up_external() {
        let external = serve_after("127.0.0.1", ms(0), 200);
        // It would also need consent, which must not come up here.
        let local = serve_after("127.0.0.2", NEVER, 200);
        let started = Instant::now();
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert!(!saved.using_local);
        assert_eq!(saved.active_server(), Some(external));
        assert_eq!(saved.local_url.as_deref(), Some(local.as_str()));
        assert!(started.elapsed() >= HEAD_START);
        assert!(started.elapsed() < HEAD_START * 3);
    }

    #[tokio::test]
    async fn external_is_used_at_once_when_local_fails() {
        let external = serve_after("127.0.0.1", ms(0), 200);
        let local = serve_after("127.0.0.1", ms(0), 503);
        let started = Instant::now();
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(external));
        assert!(started.elapsed() < HEAD_START);
    }

    #[tokio::test]
    async fn local_gets_the_normal_timeout_when_only_it_is_reachable() {
        let external = serve_after("127.0.0.1", ms(0), 503);
        let local = serve_after("127.0.0.1", ms(2500), 200);
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(local));
    }

    #[tokio::test]
    async fn a_late_local_address_asks_only_if_external_fails() {
        let local = serve_after("127.0.0.2", ms(1800), 200);
        let external = serve_after("127.0.0.1", ms(2500), 200);
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(external));

        let external = serve_after("127.0.0.1", ms(2500), 503);
        let request = attempt(external.as_str(), local.as_str());
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, local.as_str());
    }

    #[tokio::test]
    async fn local_risks_are_asked_about_once_when_it_answers_in_time() {
        let external = serve_after("127.0.0.1", ms(0), 200);
        let local = serve_after("127.0.0.2", ms(300), 200);
        let mut request = attempt(external.as_str(), local.as_str());
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, local.as_str());
        request.accepted.push(prompt.consent);
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(local.clone()));

        let again = attempt(external.as_str(), local.as_str());
        let saved = connected(&again, &saved).await;
        assert_eq!(saved.active_server(), Some(local));
    }

    #[tokio::test]
    async fn declining_external_moves_on_to_a_slow_local_address() {
        let external = serve_after("127.0.0.2", ms(0), 200);
        let local = serve_after("127.0.0.1", ms(2000), 200);
        let mut request = attempt(external.as_str(), local.as_str());
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, external.as_str());
        request.declined.push(prompt.consent.address);
        let saved = connected(&request, &Settings::default()).await;
        assert_eq!(saved.active_server(), Some(local));
        assert!(!saved.allows_http(&external));
    }

    #[tokio::test]
    async fn failover_keeps_preference_and_retries_local_on_reconnect() {
        let local = serve(vec![None, READY]);
        let external = serve(vec![READY]);
        let request = attempt(external.as_str(), local.as_str());
        let saved = connected(&request, &Settings::default()).await;
        let restored: Settings =
            serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        assert_eq!(restored.active_server(), Some(external.clone()));
        let again = attempt(
            restored.server_url.as_deref().unwrap(),
            restored.local_url.as_deref().unwrap(),
        );
        let next = connected(&again, &restored).await;
        assert_eq!(next.active_server(), Some(local));
        assert_eq!(next.server_url.as_deref(), Some(external.as_str()));
    }

    #[tokio::test]
    async fn invalid_or_unavailable_addresses_do_not_connect() {
        let none = Settings::default();
        let error = select(&attempt("host", "https://bad/path"), &none)
            .await
            .unwrap_err();
        assert!(error.starts_with("Local: "));
        let error = select(&attempt("https://bad/path", "host"), &none)
            .await
            .unwrap_err();
        assert!(error.starts_with("External: "));
        let first = serve(vec![Some((200, r#"{"data":{"loginUrl":"/login"}}"#))]);
        let second = serve(vec![Some((503, "{}"))]);
        let error = select(&attempt(first.as_str(), second.as_str()), &none)
            .await
            .unwrap_err();
        let (external, local) = error.split_once('\n').unwrap();
        assert!(external.starts_with("External: ") && external.contains("mobile sign-in"));
        assert!(local.starts_with("Local: ") && local.contains("503"));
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
                matches!(
                    probe(&server, None).await,
                    ProbeResult::Ready { .. } | ProbeResult::PlainReady
                ),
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
    async fn declining_local_moves_on_to_external() {
        let local = serve_after("127.0.0.2", ms(0), 200);
        let external = serve_after("127.0.0.1", ms(0), 200);
        let mut request = attempt(external.as_str(), local.as_str());
        let prompt = asked(&request, &Settings::default()).await;
        assert_eq!(prompt.consent.address, local.as_str());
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

    #[tokio::test]
    async fn preserves_https_error_when_http_redirects_to_https() {
        let error = select_with_probe(
            &attempt("gjc.example.com", ""),
            &Settings::default(),
            |url, _| {
                let scheme = url.scheme().to_owned();
                async move {
                    if scheme == "https" {
                        ProbeResult::Unreachable(Some("TLS handshake failed".into()))
                    } else {
                        ProbeResult::RedirectsToHttps
                    }
                }
            },
        )
        .await
        .unwrap_err();
        assert!(error.contains(UNREACHABLE), "{error}");
        assert!(error.contains("TLS handshake failed"), "{error}");
        assert!(!error.contains("not a Gajae server"), "{error}");
    }

    #[tokio::test]
    async fn select_with_probe_accepts_trusted_https_result() {
        let saved = match select_with_probe(
            &attempt("gjc.example.com", ""),
            &Settings::default(),
            |_, _| async { ProbeResult::Ready { trusted: true } },
        )
        .await
        .unwrap()
        {
            Selection::Connected(settings) => settings,
            Selection::Ask(prompt) => panic!("unexpected prompt {prompt:?}"),
        };
        assert_eq!(
            saved.active_server().as_ref().map(Url::as_str),
            Some("https://gjc.example.com/")
        );
    }
}
