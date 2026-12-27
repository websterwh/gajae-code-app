//! Single sign-on in a browser tab over the app, where passkeys work. The
//! server returns a one-use code to the app's URL scheme; the WebView redeems it
//! with a secret only this process knows, which sets the session cookie there.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use sha2::{Digest, Sha256};
use url::Url;

const START_PATH: &str = "/api/auth/oidc/start";
const FINISH_PATH: &str = "/api/auth/oidc/mobile/finish";

pub struct SignIn {
    server: Url,
    verifier: String,
}

/// The WebView is about to start the provider flow, which must leave it.
pub fn starts_sso(server: &Url, target: &Url) -> bool {
    target.origin() == server.origin() && target.path() == START_PATH
}

fn random_secret() -> String {
    let mut bytes = [0u8; 32];
    bytes[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    bytes[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    URL_SAFE_NO_PAD.encode(bytes)
}

/// SHA-256 as lowercase hex.
pub(crate) fn digest(value: impl AsRef<[u8]>) -> String {
    Sha256::digest(value)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn parameter(url: &Url, name: &str) -> Option<String> {
    url.query_pairs()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.into_owned())
}

impl SignIn {
    /// Turns the page's sign-in address into the one to open in the tab.
    pub fn start(server: &Url, target: &Url) -> (Self, Url) {
        let verifier = random_secret();
        let mut url = target.clone();
        url.query_pairs_mut()
            .append_pair("app_challenge", &digest(&verifier));
        let server = server.clone();
        (Self { server, verifier }, url)
    }

    /// Turns the address the tab returned into the one to open in the WebView.
    pub fn finish(self, returned: &str) -> Result<Url, String> {
        let returned = Url::parse(returned).map_err(|_| "Sign-in returned an invalid address.")?;
        if let Some(error) = parameter(&returned, "error") {
            return Err(error);
        }
        let code = parameter(&returned, "code").ok_or("Sign-in did not finish. Try again.")?;
        let mut url = self.server.join(FINISH_PATH).map_err(|e| e.to_string())?;
        url.query_pairs_mut()
            .append_pair("code", &code)
            .append_pair("verifier", &self.verifier);
        Ok(url)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(value: &str) -> Url {
        Url::parse(value).unwrap()
    }

    #[test]
    fn keeps_the_secret_until_the_webview_redeems_the_code() {
        let server = at("https://gjc.example.com/");
        let target = at("https://gjc.example.com/api/auth/oidc/start?returnTo=%2Fsession%2F1");
        let (sign_in, opened) = SignIn::start(&server, &target);
        assert_eq!(
            parameter(&opened, "returnTo").as_deref(),
            Some("/session/1")
        );
        let challenge = parameter(&opened, "app_challenge").unwrap();
        assert!(!opened.as_str().contains(&sign_in.verifier));

        let finish = sign_in
            .finish("com.gajae.mobile://signed-in?code=abc")
            .unwrap();
        assert_eq!(finish.origin(), server.origin());
        assert_eq!(finish.path(), FINISH_PATH);
        assert_eq!(parameter(&finish, "code").as_deref(), Some("abc"));
        assert_eq!(digest(parameter(&finish, "verifier").unwrap()), challenge);
    }

    #[test]
    fn reports_the_server_error() {
        let server = at("https://gjc.example.com/");
        let start = || SignIn::start(&server, &server).0;
        assert_eq!(
            start().finish("com.gajae.mobile://signed-in?error=Not%20allowed"),
            Err("Not allowed".into())
        );
        assert!(start().finish("com.gajae.mobile://signed-in").is_err());
    }

    #[test]
    fn only_the_configured_server_starts_sso() {
        let server = at("https://gjc.example.com/");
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
