//! Explicit, local-only companion updates. No server message can invoke this.
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path, time::Duration};

const PREFIX: &str = "agent-desktop-companion-v";
const REPO: &str = match option_env!("GITHUB_REPOSITORY") {
    Some(repo) => repo,
    None => "websterwh/gajae-code-app",
};
const MAX_BINARY_BYTES: usize = 128 * 1024 * 1024;

pub fn version() -> &'static str {
    option_env!("GAJAE_COMPANION_RELEASE_TAG")
        .and_then(|tag| tag.strip_prefix(PREFIX))
        .filter(|value| !value.is_empty())
        .unwrap_or(env!("CARGO_PKG_VERSION"))
}

fn stable_version(value: &str) -> Option<(u64, u64, u64)> {
    let mut parts = value.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

fn asset_name(os: &str, arch: &str) -> Result<&'static str, String> {
    match (os, arch) {
        ("macos", "x86_64") => Ok("gajae-agent-desktop-companion-darwin-x64"),
        ("macos", "aarch64") => Ok("gajae-agent-desktop-companion-darwin-arm64"),
        ("linux", "x86_64") => Ok("gajae-agent-desktop-companion-linux-x64"),
        ("linux", "aarch64") => Ok("gajae-agent-desktop-companion-linux-arm64"),
        ("windows", "x86_64") => Ok("gajae-agent-desktop-companion-windows-x64.exe"),
        _ => Err(format!("No companion release is published for {os}/{arch}")),
    }
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
struct Asset {
    name: String,
}

fn select_release<'a>(releases: &'a [Release], asset: &str) -> Option<&'a Release> {
    releases
        .iter()
        .filter(|release| !release.draft && !release.prerelease)
        .filter(|release| {
            release
                .tag_name
                .strip_prefix(PREFIX)
                .and_then(stable_version)
                .is_some()
        })
        .filter(|release| {
            release.assets.iter().any(|entry| entry.name == asset)
                && release
                    .assets
                    .iter()
                    .any(|entry| entry.name == "SHA256SUMS")
        })
        .max_by_key(|release| {
            release
                .tag_name
                .strip_prefix(PREFIX)
                .and_then(stable_version)
        })
}

fn verify_checksum(binary: &[u8], manifest: &str, asset: &str) -> Result<(), String> {
    let expected = manifest
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next()?;
            let name = parts.next()?.trim_start_matches('*');
            (name == asset).then_some(hash)
        })
        .ok_or_else(|| format!("SHA256SUMS has no entry for {asset}"))?;
    let actual = format!("{:x}", Sha256::digest(binary));
    if !actual.eq_ignore_ascii_case(expected) {
        return Err(
            "Companion checksum mismatch; existing executable was not changed.".to_string(),
        );
    }
    Ok(())
}

async fn download(client: &reqwest::Client, url: &str, max: usize) -> Result<Vec<u8>, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if chunk.len() > max.saturating_sub(bytes.len()) {
            return Err("Release download exceeds the allowed size".to_string());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn run() -> Result<bool, String> {
    let current = std::env::current_exe().map_err(|e| e.to_string())?;
    // Replacing a binary inside a signed .app would invalidate the bundle.
    if current
        .ancestors()
        .any(|path| path.extension().and_then(|ext| ext.to_str()) == Some("app"))
    {
        return Err(
            "Update the macOS application bundle as a whole, or use the standalone CLI."
                .to_string(),
        );
    }
    let asset = asset_name(std::env::consts::OS, std::env::consts::ARCH)?;
    let installed = version()
        .split('-')
        .next()
        .and_then(stable_version)
        .ok_or_else(|| "Cannot determine installed companion version".to_string())?;
    println!(
        "[info] Checking for companion updates (installed {})...",
        version()
    );
    let client = reqwest::Client::builder()
        .https_only(true)
        .user_agent("Gajae-Agent-Desktop-Companion-Updater")
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let mut releases = Vec::new();
    // Companion releases share a repository with application releases.
    // Never follow /releases/latest, which can point to the wrong product.
    for page in 1..=5 {
        let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=100&page={page}");
        let batch: Vec<Release> = client
            .get(url)
            .send()
            .await
            .map_err(|e| e.to_string())?
            .error_for_status()
            .map_err(|e| e.to_string())?
            .json()
            .await
            .map_err(|e| e.to_string())?;
        let done = batch.len() < 100;
        releases.extend(batch);
        if done {
            break;
        }
    }
    let release = select_release(&releases, asset).ok_or_else(|| {
        format!("No stable companion release with {asset} and SHA256SUMS found in {REPO}")
    })?;
    let latest = release
        .tag_name
        .strip_prefix(PREFIX)
        .and_then(stable_version)
        .unwrap();
    if latest <= installed {
        println!("[info] Already up to date (latest {}).", release.tag_name);
        return Ok(false);
    }
    let root = format!(
        "https://github.com/{REPO}/releases/download/{}",
        release.tag_name
    );
    println!("[info] Downloading {}...", release.tag_name);
    let manifest = download(&client, &format!("{root}/SHA256SUMS"), 1024 * 1024).await?;
    let manifest = std::str::from_utf8(&manifest).map_err(|e| e.to_string())?;
    let binary = download(&client, &format!("{root}/{asset}"), MAX_BINARY_BYTES).await?;
    if binary.is_empty() {
        return Err("Empty companion release binary".to_string());
    }
    verify_checksum(&binary, manifest, asset)?;
    replace_executable(&current, &binary)?;
    println!(
        "[info] Updated to {}. Pairing is preserved.",
        release.tag_name
    );
    Ok(true)
}

/// Re-enter the updated binary before connecting, retaining the original CLI
/// arguments (including the user's explicit opt-ins), but skip a second check.
pub fn restart(executable: &Path) -> Result<(), String> {
    let mut command = std::process::Command::new(executable);
    command
        .args(std::env::args_os().skip(1))
        .arg("--no-auto-update");
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        Err(command.exec().to_string())
    }
    #[cfg(not(unix))]
    {
        let status = command.status().map_err(|e| e.to_string())?;
        std::process::exit(status.code().unwrap_or(1));
    }
}

fn replace_executable(current: &Path, bytes: &[u8]) -> Result<(), String> {
    let suffix = rand::random::<u64>();
    let staged = current.with_extension(format!("update-{suffix:x}.tmp"));
    let result = (|| -> Result<(), String> {
        let mut file = fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&staged)
            .map_err(|e| format!("Cannot stage update: {e}"))?;
        file.write_all(bytes).map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(current)
                .map_err(|e| e.to_string())?
                .permissions()
                .mode()
                & 0o777;
            file.set_permissions(fs::Permissions::from_mode(mode))
                .map_err(|e| e.to_string())?;
        }
        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);
        #[cfg(not(windows))]
        fs::rename(&staged, current).map_err(|e| format!("Cannot replace executable: {e}"))?;
        #[cfg(windows)]
        {
            // Windows permits renaming a running image in many installations
            // but not overwriting it. Keep the old file until replacement succeeds.
            let backup = current.with_extension(format!("previous-{suffix:x}.exe"));
            fs::rename(current, &backup).map_err(|e| {
                format!(
                    "Cannot move running executable; stop other instances or update manually: {e}"
                )
            })?;
            if let Err(e) = fs::rename(&staged, current) {
                return match fs::rename(&backup, current) {
                    Ok(()) => Err(format!("Cannot install update; original restored: {e}")),
                    Err(restore) => Err(format!(
                        "Cannot install update: {e}; restore {} manually: {restore}",
                        backup.display()
                    )),
                };
            }
            if fs::remove_file(&backup).is_err() {
                println!(
                    "[info] Delete previous executable after this process exits: {}",
                    backup.display()
                );
            }
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&staged);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn release(tag: &str, prerelease: bool, assets: &[&str]) -> Release {
        Release {
            tag_name: tag.into(),
            draft: false,
            prerelease,
            assets: assets
                .iter()
                .map(|name| Asset {
                    name: (*name).into(),
                })
                .collect(),
        }
    }

    #[test]
    fn selects_stable_companion_not_app_or_dev_release() {
        let asset = asset_name("macos", "x86_64").unwrap();
        let assets = [asset, "SHA256SUMS"];
        let releases = [
            release("v99.0.0", false, &assets),
            release("agent-desktop-companion-dev-abcdef", false, &assets),
            release("agent-desktop-companion-v0.1.99", true, &assets),
            release("agent-desktop-companion-v0.1.9", false, &assets),
            release("agent-desktop-companion-v0.1.10", false, &assets),
            release("agent-desktop-companion-v0.2.0", false, &[asset]),
        ];
        assert_eq!(
            select_release(&releases, asset).unwrap().tag_name,
            "agent-desktop-companion-v0.1.10"
        );
    }

    #[test]
    fn matches_platform_and_checksum() {
        let asset = asset_name("windows", "x86_64").unwrap();
        assert!(asset.ends_with(".exe"));
        assert!(asset_name("windows", "aarch64").is_err());
        let manifest = format!("{:x}  {asset}\n", Sha256::digest(b"correct"));
        assert!(verify_checksum(b"correct", &manifest, asset).is_ok());
        assert!(verify_checksum(b"wrong", &manifest, asset).is_err());
        assert!(verify_checksum(b"correct", &manifest, "other").is_err());
    }

    #[test]
    fn replaces_only_target_file() {
        let directory =
            std::env::temp_dir().join(format!("companion-update-test-{:x}", rand::random::<u64>()));
        fs::create_dir(&directory).unwrap();
        let target = directory.join("companion.exe");
        let state = directory.join("device.json");
        fs::write(&target, b"old").unwrap();
        fs::write(&state, b"credential").unwrap();
        replace_executable(&target, b"new").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert_eq!(fs::read(&state).unwrap(), b"credential");
        fs::remove_dir_all(directory).unwrap();
    }
}
