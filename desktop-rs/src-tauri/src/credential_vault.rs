//! Native account secrets belong in operating-system protected storage.
//! No shell command carries a secret in its argv or environment. The fallback
//! on unsupported / locked systems is an error, never a JSON secret on disk.
use std::path::Path;

#[cfg(all(target_os = "macos", not(test)))]
mod platform {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    const SERVICE: &str = "com.gajae.remote-desktop.native-credentials.v1";
    const NOT_FOUND: i32 = -25300;

    pub fn read(key: &str, _path: &std::path::Path) -> Result<Option<Vec<u8>>, String> {
        match get_generic_password(SERVICE, key) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(error) if error.code() == NOT_FOUND => Ok(None),
            Err(_) => Err(
                "macOS Keychain is unavailable or locked; desktop authorization is paused.".into(),
            ),
        }
    }

    pub fn write(key: &str, _path: &std::path::Path, contents: &[u8]) -> Result<(), String> {
        set_generic_password(SERVICE, key, contents)
            .map_err(|_| "Could not store desktop authorization in macOS Keychain.".to_owned())
    }

    pub fn delete(key: &str, _path: &std::path::Path) -> Result<(), String> {
        match delete_generic_password(SERVICE, key) {
            Ok(()) => Ok(()),
            Err(error) if error.code() == NOT_FOUND => Ok(()),
            Err(_) => Err("Could not delete desktop authorization from macOS Keychain.".into()),
        }
    }
}

#[cfg(all(target_os = "linux", not(test)))]
mod platform {
    use std::{
        io::Write,
        os::unix::fs::PermissionsExt,
        path::Path,
        process::{Command, Stdio},
    };

    fn binary() -> Result<&'static str, String> {
        for candidate in ["/usr/bin/secret-tool", "/bin/secret-tool"] {
            if std::fs::metadata(candidate)
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
            {
                return Ok(candidate);
            }
        }
        Err("Secret Service is unavailable (secret-tool is not installed); desktop authorization is paused.".into())
    }

    fn command(key: &str, verb: &str) -> Result<Command, String> {
        let mut command = Command::new(binary()?);
        command.arg(verb);
        if verb == "store" {
            command.arg("--label=Gajae Desktop Authorization");
        }
        command.args(["service", "gajae-remote-desktop", "installation", key]);
        command.env_remove("LD_PRELOAD");
        command.stderr(Stdio::piped());
        Ok(command)
    }

    pub fn read(key: &str, _path: &Path) -> Result<Option<Vec<u8>>, String> {
        let output = command(key, "lookup")?
            .output()
            .map_err(|_| "Could not access Secret Service desktop authorization.")?;
        if output.status.success() {
            if output.stdout.is_empty() {
                return Ok(None);
            }
            let mut value = output.stdout;
            if value.last() == Some(&b'\n') {
                value.pop();
            }
            return Ok(Some(value));
        }
        // libsecret returns 1 with no diagnostic for a missing item; a
        // locked collection/DBus failure is different and must fail closed.
        if output.status.code() == Some(1) && output.stderr.is_empty() {
            return Ok(None);
        }
        Err("Secret Service is unavailable or locked; desktop authorization is paused.".into())
    }

    pub fn write(key: &str, _path: &Path, contents: &[u8]) -> Result<(), String> {
        let mut child = command(key, "store")?
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .spawn()
            .map_err(|_| "Could not start Secret Service to store desktop authorization.")?;
        let write_result = child
            .stdin
            .take()
            .ok_or_else(|| "Secret Service did not accept a protected credential.".to_owned())
            .and_then(|mut stdin| {
                stdin.write_all(contents).map_err(|_| {
                    "Could not send desktop authorization to Secret Service.".to_owned()
                })
            });
        let status = child
            .wait()
            .map_err(|_| "Secret Service credential storage failed.")?;
        write_result?;
        if !status.success() {
            return Err(
                "Secret Service rejected the credential (vault locked or unavailable).".into(),
            );
        }
        Ok(())
    }

    pub fn delete(key: &str, _path: &Path) -> Result<(), String> {
        let output = command(key, "clear")?
            .stdout(Stdio::null())
            .output()
            .map_err(|_| "Could not open Secret Service for desktop revocation.")?;
        if !output.status.success()
            && !(output.status.code() == Some(1) && output.stderr.is_empty())
        {
            return Err("Secret Service could not delete desktop authorization.".into());
        }
        Ok(())
    }
}

#[cfg(all(target_os = "windows", not(test)))]
mod platform {
    use std::{ffi::c_void, fs, path::Path, ptr};

    #[repr(C)]
    #[allow(non_snake_case)]
    struct DataBlob {
        cbData: u32,
        pbData: *mut u8,
    }

    #[link(name = "Crypt32")]
    unsafe extern "system" {
        fn CryptProtectData(
            input: *const DataBlob,
            description: *const u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut DataBlob,
        ) -> i32;
        fn CryptUnprotectData(
            input: *const DataBlob,
            description: *mut *mut u16,
            entropy: *const DataBlob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut DataBlob,
        ) -> i32;
    }
    #[link(name = "Kernel32")]
    unsafe extern "system" {
        fn LocalFree(pointer: *mut c_void) -> *mut c_void;
    }

    const UI_FORBIDDEN: u32 = 0x1;
    const HEADER: &[u8] = b"GAJAE-DPAPI-V1\0";

    fn protected_path(path: &Path) -> std::path::PathBuf {
        path.with_extension("dpapi")
    }

    fn transform(key: &str, input: &[u8], encrypt: bool) -> Result<Vec<u8>, String> {
        let mut data = input.to_vec();
        let mut entropy_bytes = key.as_bytes().to_vec();
        let input_blob = DataBlob {
            cbData: data.len().try_into().map_err(|_| "Credential too large.")?,
            pbData: data.as_mut_ptr(),
        };
        let entropy = DataBlob {
            cbData: entropy_bytes
                .len()
                .try_into()
                .map_err(|_| "Invalid vault identifier.")?,
            pbData: entropy_bytes.as_mut_ptr(),
        };
        let mut output = DataBlob {
            cbData: 0,
            pbData: ptr::null_mut(),
        };
        // DPAPI binds the encryption key to this Windows user profile. Never
        // pass CRYPTPROTECT_LOCAL_MACHINE (which would allow other users).
        let ok = unsafe {
            if encrypt {
                CryptProtectData(
                    &input_blob,
                    ptr::null(),
                    &entropy,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    UI_FORBIDDEN,
                    &mut output,
                )
            } else {
                CryptUnprotectData(
                    &input_blob,
                    ptr::null_mut(),
                    &entropy,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    UI_FORBIDDEN,
                    &mut output,
                )
            }
        };
        if ok == 0 || output.pbData.is_null() {
            return Err(
                "Windows DPAPI could not unlock the desktop authorization for this user.".into(),
            );
        }
        let result =
            unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec() };
        // DPAPI's output comes from LocalAlloc and must be freed by LocalFree.
        unsafe {
            ptr::write_bytes(output.pbData, 0, output.cbData as usize);
            LocalFree(output.pbData.cast::<c_void>());
        }
        Ok(result)
    }

    pub fn read(key: &str, path: &Path) -> Result<Option<Vec<u8>>, String> {
        let sealed_path = protected_path(path);
        if fs::symlink_metadata(&sealed_path).is_ok_and(|meta| meta.file_type().is_symlink()) {
            return Err("Refusing to read redirected DPAPI credential file.".into());
        }
        let saved = match fs::read(&sealed_path) {
            Ok(value) => value,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(_) => return Err("Could not read protected DPAPI credential file.".into()),
        };
        if !saved.starts_with(HEADER) {
            return Err("Invalid DPAPI credential envelope.".into());
        }
        transform(key, &saved[HEADER.len()..], false).map(Some)
    }

    pub fn write(key: &str, path: &Path, contents: &[u8]) -> Result<(), String> {
        let encrypted = transform(key, contents, true)?;
        let mut envelope = HEADER.to_vec();
        envelope.extend(encrypted);
        super::write_atomic(&protected_path(path), &envelope)
    }

    pub fn delete(_key: &str, path: &Path) -> Result<(), String> {
        match fs::remove_file(protected_path(path)) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err("Could not delete Windows DPAPI credential file.".into()),
        }
    }
}

#[cfg(all(
    not(test),
    not(any(target_os = "macos", target_os = "windows", target_os = "linux"))
))]
mod platform {
    use std::path::Path;
    pub fn read(_key: &str, _path: &Path) -> Result<Option<Vec<u8>>, String> {
        Err("No supported OS credential vault.".into())
    }
    pub fn write(_key: &str, _path: &Path, _bytes: &[u8]) -> Result<(), String> {
        Err("No supported OS credential vault.".into())
    }
    pub fn delete(_key: &str, _path: &Path) -> Result<(), String> {
        Err("No supported OS credential vault.".into())
    }
}

pub fn read(account: &str, path: &Path) -> Result<Option<Vec<u8>>, String> {
    #[cfg(test)]
    return test_store::read(account, path);
    #[cfg(not(test))]
    platform::read(account, path)
}
pub fn write(account: &str, path: &Path, contents: &[u8]) -> Result<(), String> {
    #[cfg(test)]
    return test_store::write(account, path, contents);
    #[cfg(not(test))]
    platform::write(account, path, contents)
}
pub fn delete(account: &str, path: &Path) -> Result<(), String> {
    #[cfg(test)]
    return test_store::delete(account, path);
    #[cfg(not(test))]
    platform::delete(account, path)
}

#[cfg(test)]
mod test_store {
    use std::{
        collections::{HashMap, HashSet},
        path::Path,
        sync::{Mutex, OnceLock},
    };

    #[derive(Default)]
    struct State {
        secrets: HashMap<String, Vec<u8>>,
        unavailable: HashSet<String>,
    }
    static STATE: OnceLock<Mutex<State>> = OnceLock::new();
    fn state() -> &'static Mutex<State> {
        STATE.get_or_init(|| Mutex::new(State::default()))
    }
    pub fn read(account: &str, _path: &Path) -> Result<Option<Vec<u8>>, String> {
        let state = state().lock().unwrap();
        if state.unavailable.contains(account) {
            return Err("OS vault is locked".into());
        }
        Ok(state.secrets.get(account).cloned())
    }
    pub fn write(account: &str, _path: &Path, value: &[u8]) -> Result<(), String> {
        let mut state = state().lock().unwrap();
        if state.unavailable.contains(account) {
            return Err("OS vault is locked".into());
        }
        state.secrets.insert(account.into(), value.into());
        Ok(())
    }
    pub fn delete(account: &str, _path: &Path) -> Result<(), String> {
        let mut state = state().lock().unwrap();
        if state.unavailable.contains(account) {
            return Err("OS vault is locked".into());
        }
        state.secrets.remove(account);
        Ok(())
    }
    pub fn lock(account: &str, unavailable: bool) {
        let mut state = state().lock().unwrap();
        if unavailable {
            state.unavailable.insert(account.into());
        } else {
            state.unavailable.remove(account);
        }
    }
}

#[cfg(test)]
pub fn test_set_unavailable(account: &str, value: bool) {
    test_store::lock(account, value);
}

/// For DPAPI ciphertext and the companion's access-only state. Secrets written
/// here must already be encrypted or explicitly limited to the short-lived
/// companion bearer. Never call this for a renewal credential.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::{fs, io::Write};
    let parent = path.parent().ok_or("Invalid credential directory")?;
    fs::create_dir_all(parent).map_err(|_| "Could not create credential directory.")?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(parent, fs::Permissions::from_mode(0o700))
            .map_err(|_| "Could not secure credential directory.")?;
    }
    let nonce = uuid::Uuid::new_v4();
    let temporary = path.with_extension(format!("{nonce}.tmp"));
    let mut options = fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let result = (|| -> Result<(), String> {
        let mut file = options
            .open(&temporary)
            .map_err(|_| "Could not create protected credential file.")?;
        file.write_all(bytes)
            .map_err(|_| "Could not write credential file.")?;
        file.sync_all()
            .map_err(|_| "Could not sync credential file.")?;
        drop(file);
        // Windows std::fs::rename does not replace an existing destination.
        // ReplaceFileW performs the replacement atomically, avoiding a crash
        // window where the old DPAPI envelope or access-only companion file
        // would be missing. Never replace a directory or reparse point.
        #[cfg(windows)]
        {
            use std::os::windows::ffi::OsStrExt;
            use std::os::windows::fs::MetadataExt;
            #[link(name = "Kernel32")]
            unsafe extern "system" {
                fn ReplaceFileW(
                    replaced: *const u16,
                    replacement: *const u16,
                    backup: *const u16,
                    flags: u32,
                    exclude: *mut std::ffi::c_void,
                    reserved: *mut std::ffi::c_void,
                ) -> i32;
            }
            match fs::symlink_metadata(path) {
                Ok(metadata) => {
                    if metadata.is_dir() || metadata.file_attributes() & 0x400 != 0 {
                        return Err(
                            "Credential destination is a directory or reparse point.".into()
                        );
                    }
                    let replaced: Vec<u16> = path
                        .as_os_str()
                        .encode_wide()
                        .chain(std::iter::once(0))
                        .collect();
                    let replacement: Vec<u16> = temporary
                        .as_os_str()
                        .encode_wide()
                        .chain(std::iter::once(0))
                        .collect();
                    let succeeded = unsafe {
                        ReplaceFileW(
                            replaced.as_ptr(),
                            replacement.as_ptr(),
                            std::ptr::null(),
                            0,
                            std::ptr::null_mut(),
                            std::ptr::null_mut(),
                        )
                    };
                    if succeeded == 0 {
                        return Err("Could not atomically replace credential file.".into());
                    }
                    return Ok(());
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err("Could not inspect the previous credential file.".into()),
            }
        }

        fs::rename(&temporary, path).map_err(|_| "Could not replace credential file.")?;
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temporary);
    }
    result
}

#[cfg(test)]
mod atomic_write_tests {
    use super::write_atomic;
    use std::path::PathBuf;

    fn temp_root_in(parent: &std::path::Path) -> PathBuf {
        parent.join(format!("gajae-credential-atomic-{}", uuid::Uuid::new_v4()))
    }

    fn temp_root() -> PathBuf {
        temp_root_in(&std::env::temp_dir())
    }

    #[test]
    fn replaces_an_existing_credential_file() {
        let root = temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("device.companion.json");

        write_atomic(&path, b"first credential").unwrap();
        write_atomic(&path, b"rotated credential").unwrap();

        assert_eq!(std::fs::read(&path).unwrap(), b"rotated credential");
        let leftovers = std::fs::read_dir(&root)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.file_name().to_string_lossy().ends_with(".previous")
                    || entry.file_name().to_string_lossy().ends_with(".tmp")
            })
            .count();
        assert_eq!(leftovers, 0, "temporary or recovery file leaked");

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn refuses_a_directory_destination_without_moving_it() {
        let root = temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("credential");
        std::fs::create_dir(&path).unwrap();

        assert!(write_atomic(&path, b"credential").is_err());
        assert!(path.is_dir());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(), 1);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn refuses_a_junction_destination_without_touching_its_target() {
        use std::{os::windows::fs::MetadataExt, process::Command};

        // Keep both junction endpoints on the runner's local workspace
        // volume; Windows refuses mklink /J when TEMP is a different volume.
        let root = temp_root_in(&std::env::current_dir().unwrap());
        let target = root.join("target");
        let path = root.join("credential");
        std::fs::create_dir_all(&target).unwrap();
        let cmd_path = |path: &std::path::Path| {
            let path = path.to_string_lossy();
            if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
                format!(r"\\{unc}")
            } else if let Some(drive) = path.strip_prefix(r"\\?\") {
                drive.to_owned()
            } else {
                path.into_owned()
            }
        };
        let command = format!(
            "mklink /J \"{}\" \"{}\"",
            cmd_path(&path),
            cmd_path(&target)
        );
        let output = Command::new("cmd").arg("/C").arg(command).output().unwrap();
        assert!(
            output.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );

        assert!(write_atomic(&path, b"credential").is_err());
        assert_ne!(
            std::fs::symlink_metadata(&path).unwrap().file_attributes() & 0x400,
            0
        );
        assert!(target.is_dir());

        std::fs::remove_dir(&path).unwrap();
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn replacing_a_symlink_never_writes_to_its_target() {
        use std::os::unix::fs::symlink;

        let root = temp_root();
        std::fs::create_dir_all(&root).unwrap();
        let target = root.join("outside.json");
        let path = root.join("credential.json");
        std::fs::write(&target, b"do not overwrite").unwrap();
        symlink(&target, &path).unwrap();

        write_atomic(&path, b"new credential").unwrap();

        assert_eq!(std::fs::read(&target).unwrap(), b"do not overwrite");
        assert!(!std::fs::symlink_metadata(&path)
            .unwrap()
            .file_type()
            .is_symlink());
        assert_eq!(std::fs::read(&path).unwrap(), b"new credential");

        std::fs::remove_dir_all(root).unwrap();
    }
}
