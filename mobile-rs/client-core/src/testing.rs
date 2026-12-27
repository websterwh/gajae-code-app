//! Scripted HTTP and HTTPS servers for tests.
use rustls::{pki_types::PrivatePkcs8KeyDer, ServerConfig, ServerConnection, StreamOwned};
use std::{
    io::{ErrorKind, Read, Write},
    net::TcpListener,
    sync::Arc,
    thread,
};
use url::Url;

pub type Reply = Option<(u16, &'static str)>;

pub const READY: Reply = Some((
    200,
    r#"{"data":{"loginUrl":"/api/auth/oidc/start","mobileSignIn":true}}"#,
));

/// Answers one connection per scripted reply; `None` drops the connection.
pub fn serve(replies: Vec<Reply>) -> Url {
    serve_at("127.0.0.1", replies)
}

pub fn serve_at(host: &str, replies: Vec<Reply>) -> Url {
    let (listener, url) = listen("http", host);
    thread::spawn(move || {
        for reply in replies {
            let (stream, _) = listener.accept().unwrap();
            answer(stream, reply);
        }
    });
    url
}

/// A new self-signed certificate and its fingerprint.
pub fn certificate() -> (Arc<ServerConfig>, String) {
    let key = rcgen::KeyPair::generate().unwrap();
    let mut params = rcgen::CertificateParams::new(["127.0.0.1".to_owned()]).unwrap();
    // As `openssl req -x509` makes them.
    params.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let issued = params.self_signed(&key).unwrap();
    let key = PrivatePkcs8KeyDer::from(key.serialize_der());
    let fingerprint = crate::sign_in::digest(issued.der());
    let config = ServerConfig::builder_with_provider(Arc::new(
        rustls::crypto::aws_lc_rs::default_provider(),
    ))
    .with_safe_default_protocol_versions()
    .unwrap()
    .with_no_client_auth()
    .with_single_cert(vec![issued.der().clone()], key.into())
    .unwrap();
    (Arc::new(config), fingerprint)
}

/// Like `serve`, over TLS. A refused certificate also uses up one connection.
pub fn serve_tls(replies: Vec<(Arc<ServerConfig>, Reply)>) -> Url {
    let (listener, url) = listen("https", "127.0.0.1");
    thread::spawn(move || {
        for (config, reply) in replies {
            let (stream, _) = listener.accept().unwrap();
            let session = ServerConnection::new(config).unwrap();
            answer(StreamOwned::new(session, stream), reply);
        }
    });
    url
}

fn listen(scheme: &str, host: &str) -> (TcpListener, Url) {
    let listener = TcpListener::bind((host, 0)).unwrap();
    let url = format!("{scheme}://{}/", listener.local_addr().unwrap());
    (listener, Url::parse(&url).unwrap())
}

fn answer(mut stream: impl Read + Write, reply: Reply) {
    let mut request = Vec::new();
    let mut buffer = [0u8; 4096];
    // The client only sends GET without a body.
    while !request.ends_with(b"\r\n\r\n") {
        match stream.read(&mut buffer) {
            Ok(read) if read > 0 => request.extend_from_slice(&buffer[..read]),
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            _ => return, // The client refused the certificate.
        }
        if !request.starts_with(b"G") {
            return; // TLS sent to a plain HTTP server.
        }
    }
    if let Some((status, body)) = reply {
        write!(
            stream,
            "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        stream.flush().unwrap();
    }
}
