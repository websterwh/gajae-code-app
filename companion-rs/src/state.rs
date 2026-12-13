//! Pairing credential persistence. Mirrors `cua-companion.mjs`'s
//! `loadState`/`saveState`: a small JSON file under the user's config dir,
//! holding the device ID and credential issued once pairing succeeds so
//! later runs reconnect without the one-time pairing token.

use serde::{Deserialize, Serialize};
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::{io::Write, path::PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceState {
    #[serde(rename = "deviceId")]
    pub device_id: String,
    pub credential: String,
}

pub fn default_state_path() -> PathBuf {
    dirs::config_dir()
        .unwrap_or_else(|| PathBuf::from("."))
        .join("gajae-agent-desktop-companion")
        .join("device.json")
}

pub async fn load(path: &PathBuf) -> Option<DeviceState> {
    let metadata = tokio::fs::symlink_metadata(path).await.ok()?;
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 4096 {
        return None;
    }
    // Tighten state files created by older companion versions before reading
    // their bearer. The directory is dedicated to this credential and should
    // not be enumerable by other local users on Unix.
    #[cfg(unix)]
    {
        let parent = path.parent()?;
        tokio::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700))
            .await
            .ok()?;
        tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))
            .await
            .ok()?;
    }
    let contents = tokio::fs::read_to_string(path).await.ok()?;
    serde_json::from_str(&contents).ok()
}

pub async fn save(path: &PathBuf, state: &DeviceState) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
        // The companion persists only its access credential here (the native
        // application keeps the independent renewal credential in the OS
        // vault). Do not inherit a permissive umask for this directory.
        #[cfg(unix)]
        tokio::fs::set_permissions(parent, std::fs::Permissions::from_mode(0o700)).await?;
    }
    let contents = serde_json::to_string_pretty(state).expect("serializable");
    let nonce = rand::random::<u64>();
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("device.json");
    let temporary = path.with_file_name(format!(".{file_name}.{nonce:016x}.tmp"));

    let result = (|| -> std::io::Result<()> {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&temporary)?;
        #[cfg(unix)]
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(contents.as_bytes())?;
        file.sync_all()?;
        drop(file);

        // POSIX rename atomically replaces an existing file or symlink rather
        // than following it. Windows does not replace an existing target, so
        // move the old file aside and restore it if installing the new state
        // fails. The temporary file is created beside the destination.
        #[cfg(windows)]
        if path.symlink_metadata().is_ok() {
            let backup = path.with_file_name(format!(".{file_name}.{nonce:016x}.previous"));
            std::fs::rename(path, &backup)?;
            if let Err(error) = std::fs::rename(&temporary, path) {
                let _ = std::fs::rename(&backup, path);
                return Err(error);
            }
            let _ = std::fs::remove_file(backup);
            return Ok(());
        }

        std::fs::rename(&temporary, path)
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn temp_root() -> PathBuf {
        std::env::temp_dir().join(format!(
            "gajae-companion-state-{:016x}",
            rand::random::<u64>()
        ))
    }

    #[tokio::test]
    async fn saves_access_credentials_in_private_directory_and_file() {
        let root = temp_root();
        let path = root
            .join("gajae-agent-desktop-companion")
            .join("device.json");
        let state = DeviceState {
            device_id: "1515bd46-f59e-4d3e-94d4-31f270958055".into(),
            credential: "test-access-credential".into(),
        };

        save(&path, &state).await.unwrap();
        assert_eq!(
            std::fs::metadata(path.parent().unwrap())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            serde_json::from_slice::<DeviceState>(&std::fs::read(&path).unwrap())
                .unwrap()
                .credential,
            state.credential
        );

        // Tighten an existing permissive file on the next credential rotation.
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        save(&path, &state).await.unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn loading_legacy_state_tightens_its_permissions_before_returning_the_bearer() {
        let root = temp_root();
        let directory = root.join("gajae-agent-desktop-companion");
        let path = directory.join("device.json");
        std::fs::create_dir_all(&directory).unwrap();
        std::fs::set_permissions(&directory, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(
            &path,
            serde_json::to_vec(&DeviceState {
                device_id: "1515bd46-f59e-4d3e-94d4-31f270958055".into(),
                credential: "legacy-access-credential".into(),
            })
            .unwrap(),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();

        let loaded = load(&path).await.unwrap();
        assert_eq!(loaded.credential, "legacy-access-credential");
        assert_eq!(
            std::fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn loading_state_refuses_symlinks() {
        let root = temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("outside.json");
        let path = root.join("device.json");
        std::fs::write(
            &target,
            serde_json::to_vec(&DeviceState {
                device_id: "1515bd46-f59e-4d3e-94d4-31f270958055".into(),
                credential: "do-not-follow".into(),
            })
            .unwrap(),
        )
        .unwrap();
        symlink(&target, &path).unwrap();

        assert!(load(&path).await.is_none());
        assert!(std::fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn replacing_a_symlink_never_writes_the_credential_to_its_target() {
        let root = temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("outside.json");
        let path = root.join("device.json");
        std::fs::write(&target, "do not overwrite").unwrap();
        symlink(&target, &path).unwrap();

        save(
            &path,
            &DeviceState {
                device_id: "1515bd46-f59e-4d3e-94d4-31f270958055".into(),
                credential: "test-access-credential".into(),
            },
        )
        .await
        .unwrap();

        assert_eq!(
            std::fs::read_to_string(&target).unwrap(),
            "do not overwrite"
        );
        assert!(!std::fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
