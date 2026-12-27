//! Normal certificate checks, plus the one certificate the user accepted.
use crate::sign_in::digest;
use rustls::{
    client::{
        danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
        WebPkiServerVerifier,
    },
    crypto::aws_lc_rs,
    pki_types::{CertificateDer, ServerName, UnixTime},
    ClientConfig, DigitallySignedStruct, Error, RootCertStore, SignatureScheme,
};
use std::sync::{Arc, OnceLock};

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Certificate {
    Trusted,
    /// Not trusted by itself, but the one the user accepted.
    Accepted,
    /// The connection was refused; carries the SHA-256 fingerprint.
    Untrusted(String),
}

/// Records the server's certificate, even when the connection then fails.
pub type Seen = Arc<OnceLock<Certificate>>;

#[derive(Debug)]
struct Verifier {
    webpki: Arc<WebPkiServerVerifier>,
    accepted: Option<String>,
    seen: Seen,
}

/// For one connection: it reports a single certificate.
pub fn client(accepted: Option<&str>) -> Result<(ClientConfig, Seen), String> {
    let provider = Arc::new(aws_lc_rs::default_provider());
    let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let seen = Seen::default();
    let verifier = Verifier {
        webpki: WebPkiServerVerifier::builder_with_provider(roots.into(), provider.clone())
            .build()
            .map_err(|e| e.to_string())?,
        accepted: accepted.map(str::to_owned),
        seen: seen.clone(),
    };
    let config = ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    Ok((config, seen))
}

impl ServerCertVerifier for Verifier {
    fn verify_server_cert(
        &self,
        certificate: &CertificateDer<'_>,
        intermediates: &[CertificateDer<'_>],
        name: &ServerName<'_>,
        ocsp: &[u8],
        now: UnixTime,
    ) -> Result<ServerCertVerified, Error> {
        let checked = self
            .webpki
            .verify_server_cert(certificate, intermediates, name, ocsp, now);
        let fingerprint = digest(certificate);
        let (result, seen) = match checked {
            Ok(verified) => (Ok(verified), Certificate::Trusted),
            Err(_) if self.accepted.as_ref() == Some(&fingerprint) => {
                (Ok(ServerCertVerified::assertion()), Certificate::Accepted)
            }
            Err(error) => (Err(error), Certificate::Untrusted(fingerprint)),
        };
        let _ = self.seen.set(seen);
        result
    }

    // The server must still prove that it holds the certificate's key.
    fn verify_tls12_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.webpki
            .verify_tls12_signature(message, certificate, signed)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        certificate: &CertificateDer<'_>,
        signed: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, Error> {
        self.webpki
            .verify_tls13_signature(message, certificate, signed)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.webpki.supported_verify_schemes()
    }
}
