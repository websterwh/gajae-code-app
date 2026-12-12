//! Opt-in production vault round trip. No existing device IDs are used.
#[path = "../src/credential_vault.rs"]
#[allow(dead_code)]
mod vault;
fn main() -> Result<(), String> {
    let key = format!("probe-{}", uuid::Uuid::new_v4());
    let directory = std::env::temp_dir().join(&key);
    std::fs::create_dir(&directory).map_err(|e| e.to_string())?;
    let path = directory.join("probe");
    let result = (|| {
        for _ in 0..2 {
            let value = uuid::Uuid::new_v4();
            vault::write(&key, &path, value.as_bytes())?;
            if vault::read(&key, &path)?.as_deref() != Some(value.as_bytes().as_slice()) {
                return Err("Vault round trip failed".to_string());
            }
        }
        Ok(())
    })();
    vault::delete(&key, &path)?;
    if vault::read(&key, &path)?.is_some() {
        return Err("Vault deletion failed".into());
    }
    std::fs::remove_dir(&directory).map_err(|e| e.to_string())?;
    result
}
