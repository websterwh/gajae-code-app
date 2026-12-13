//! Separate invocations exercise actual OS vault persistence across processes.
//! Only the loopback integration fixture supplies a browser approval.
#![allow(dead_code)]
#[path = "../src/auth_window.rs"]
mod auth_window;
#[path = "../src/config.rs"]
mod config;
#[path = "../src/remote.rs"]
mod remote;
#[path = "../src/credential_vault.rs"]
mod vault;

use sha2::{Digest, Sha256};
use std::{env, fs, path::PathBuf};

fn main() -> Result<(), String> {
    let mut args = env::args().skip(1);
    let action = args.next().ok_or("action")?;
    let port = args
        .next()
        .ok_or("port")?
        .parse::<u16>()
        .map_err(|_| "port")?;
    let id = uuid::Uuid::parse_str(&args.next().ok_or("id")?).map_err(|_| "id")?;
    let root = env::temp_dir().join(format!("gajae-session-{id}"));
    let origin = format!("http://127.0.0.1:{port}/");
    let path = remote::credential_path(&root, &origin);
    let settings = root.join("settings.json");
    if action == "clean" {
        let key = format!("{:x}", Sha256::digest(path.to_string_lossy().as_bytes()));
        vault::delete(&key, &path)?;
        assert!(vault::read(&key, &path)?.is_none());
        return Ok(());
    }
    let root: PathBuf = root.canonicalize().map_err(|e| e.to_string())?;
    tauri::async_runtime::block_on(async {
        match action.as_str() {
            "enroll" => {
                let mut saved = config::Settings {
                    server_url: Some(origin.clone()),
                    ..Default::default()
                };
                for name in ["first", "second"] {
                    config::add_directory(&mut saved, &root.join(name))?;
                }
                config::save(&settings, &saved)?;
                remote::enroll_with_opener(&origin, &path, |_expected_origin, url| {
                    println!(
                        "{}",
                        url.path().to_owned() + "?" + url.query().unwrap_or_default()
                    );
                    Ok(())
                })
                .await?;
            }
            "restore" | "sign-in" => {
                let ticket = if action == "sign-in" {
                    let url =
                        remote::sign_in_with_opener(&origin, |_expected_origin, authorize| {
                            println!(
                                "{}",
                                authorize.path().to_owned()
                                    + "?"
                                    + authorize.query().unwrap_or_default()
                            );
                            Ok(())
                        })
                        .await?;
                    assert!(remote::read_credential_checked(&path)?.is_none());
                    url
                } else {
                    remote::workspace_bootstrap_url(&origin, &path)
                        .await?
                        .ok_or("missing ticket")?
                };
                let client = reqwest::Client::builder()
                    .redirect(reqwest::redirect::Policy::none())
                    .build()
                    .unwrap();
                for status in [303, 401] {
                    let response = client
                        .get(ticket.clone())
                        .send()
                        .await
                        .map_err(|_| "bootstrap failed")?;
                    assert_eq!(response.status().as_u16(), status);
                    if status == 303 {
                        assert!(response.headers()["set-cookie"]
                            .to_str()
                            .unwrap()
                            .contains("HttpOnly"));
                    }
                }
            }
            "rotate" => {
                remote::renew_credential(&origin, &path).await?;
            }
            "prepare" => {
                let saved = config::load(&settings);
                assert_eq!(saved.server_url.as_deref(), Some(origin.as_str()));
                remote::prepare_companion_credential(&origin, &path).await?;
                let state = remote::sync_companion_credential(&path)?;
                let limited: serde_json::Value =
                    serde_json::from_slice(&fs::read(&state).unwrap()).unwrap();
                assert_eq!(limited.as_object().unwrap().len(), 2);
                assert!(limited.get("renewal").is_none());
                println!(
                    "{}",
                    serde_json::json!({"state":state,"folders":saved.shared_directories})
                );
            }
            _ => return Err("unknown action".into()),
        }
        assert!(!path.exists());
        Ok(())
    })
}
