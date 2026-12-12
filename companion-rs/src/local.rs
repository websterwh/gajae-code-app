//! Explicit shell access and file operations for the paired app.

use cap_std::{ambient_authority, fs::Dir};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

pub const LOCAL_TOOLS: &[&str] = &[
    "local_exec",
    "local_list_files",
    "local_read_file",
    "local_search",
    "local_write_file",
];

const MAX_COMMAND_BYTES: usize = 32 * 1024;
const MAX_PATH_BYTES: usize = 4096;
const MAX_PATTERN_BYTES: usize = 1024;
const MAX_WRITE_BYTES: usize = 1024 * 1024;
const MAX_READ_BYTES: usize = 8 * 1024 * 1024;
const MAX_OUTPUT_CHARS: usize = 100_000;
const MAX_SEARCH_FILE_BYTES: u64 = 1024 * 1024;
const DEFAULT_TIMEOUT_MS: u64 = 120_000;
const MAX_TIMEOUT_MS: u64 = 600_000;
const DEFAULT_MAX_RESULTS: usize = 200;
const MAX_MAX_RESULTS: usize = 1000;
const MAX_WALK_ENTRIES: usize = 20_000;
const MAX_WALK_DEPTH: usize = 12;

pub fn is_local_tool(name: &str) -> bool {
    LOCAL_TOOLS.contains(&name)
}

pub fn allowed(tool: &str, shell: bool, folder_only: bool) -> bool {
    is_local_tool(tool) && (shell || (folder_only && tool != "local_exec"))
}

#[derive(Clone, Default)]
pub struct FolderGrants(Arc<Vec<FolderGrant>>);

struct FolderGrant {
    selected: PathBuf,
    canonical: PathBuf,
    directory: Dir,
}

impl FolderGrants {
    pub fn new(paths: &[PathBuf]) -> Result<Self, String> {
        if paths.is_empty() {
            return Ok(Self::default());
        }
        let workspace = std::env::current_dir()
            .and_then(std::fs::canonicalize)
            .map_err(|cause| format!("cannot resolve workspace root: {cause}"))?;
        let mut grants = Vec::new();
        for path in paths {
            if !path.is_absolute() || has_parent_component(path) {
                return Err(format!(
                    "--folder requires an absolute directory: {}",
                    path.display()
                ));
            }
            let canonical = path
                .canonicalize()
                .map_err(|cause| format!("cannot resolve folder {}: {cause}", path.display()))?;
            // Desktop persists canonical paths. Refuse an alias on reopening rather
            // than silently granting a different directory after a symlink change.
            if canonical != *path {
                return Err(format!(
                    "folder grant is no longer canonical; select it again: {}",
                    path.display()
                ));
            }
            if canonical.parent().is_none() || workspace.starts_with(&canonical) {
                return Err(format!(
                    "cannot grant a filesystem root or workspace ancestor: {}",
                    path.display()
                ));
            }
            let directory = Dir::open_ambient_dir(&canonical, ambient_authority())
                .map_err(|cause| format!("cannot open folder {}: {cause}", path.display()))?;
            grants.push(FolderGrant {
                selected: path.clone(),
                canonical,
                directory,
            });
        }
        Ok(Self(Arc::new(grants)))
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }

    fn resolve(&self, input: &str) -> Result<Access<'_>, String> {
        let path = Path::new(input);
        if has_parent_component(path) {
            return Err("parent traversal is outside the folder grant".into());
        }
        let (grant, relative) = if path.is_absolute() {
            self.0
                .iter()
                .find_map(|grant| {
                    path.strip_prefix(&grant.selected)
                        .or_else(|_| path.strip_prefix(&grant.canonical))
                        .ok()
                        .map(|relative| (grant, relative))
                })
                .ok_or("path is outside the granted folders")?
        } else if let [grant] = self.0.as_slice() {
            (grant, path)
        } else {
            return Err("use an absolute path when more than one folder is granted".into());
        };
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_) | Component::CurDir))
        {
            return Err("invalid path inside the folder grant".into());
        }
        let relative = if relative.as_os_str().is_empty() {
            Path::new(".")
        } else {
            relative
        };
        Ok(Access {
            directory: Some(&grant.directory),
            path: relative.to_owned(),
            display: grant.selected.join(relative),
        })
    }
}

fn has_parent_component(path: &Path) -> bool {
    path.components().any(|part| part == Component::ParentDir)
}

struct Access<'a> {
    directory: Option<&'a Dir>,
    path: PathBuf,
    display: PathBuf,
}

impl<'a> Access<'a> {
    fn new(input: &str, grants: Option<&'a FolderGrants>) -> Result<Self, String> {
        match grants {
            Some(grants) => grants.resolve(input),
            None => Ok(Self {
                directory: None,
                path: input.into(),
                display: input.into(),
            }),
        }
    }

    fn child(&self, name: &Path) -> Self {
        Self {
            directory: self.directory,
            path: self.path.join(name),
            display: self.display.join(name),
        }
    }

    fn read(&self, limit: usize) -> std::io::Result<Vec<u8>> {
        let Some(directory) = self.directory else {
            return std::fs::read(&self.path);
        };
        if !directory.metadata(&self.path)?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "expected a regular file",
            ));
        }
        let file = directory.open(&self.path)?;
        if !file.metadata()?.is_file() {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "expected a regular file",
            ));
        }
        let mut bytes = Vec::new();
        file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        Ok(bytes)
    }

    fn write(&self, content: &[u8], create_dirs: bool) -> std::io::Result<()> {
        let parent = self
            .path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty());
        if let Some(directory) = self.directory {
            if let Some(parent) = parent {
                if create_dirs {
                    directory.create_dir_all(parent)?;
                }
            }
            if self.path.file_name().is_none() {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidInput,
                    "expected a file inside the folder",
                ));
            }
            match directory.metadata(&self.path) {
                Ok(metadata) if !metadata.is_file() => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidInput,
                        "expected a regular file",
                    ));
                }
                Ok(_) => {}
                Err(cause) if cause.kind() == std::io::ErrorKind::NotFound => {}
                Err(cause) => return Err(cause),
            }
            directory.write(&self.path, content)
        } else {
            if let Some(parent) = parent {
                if create_dirs {
                    std::fs::create_dir_all(parent)?;
                }
            }
            std::fs::write(&self.path, content)
        }
    }

    fn entries(&self) -> std::io::Result<Box<dyn Iterator<Item = Entry>>> {
        if let Some(directory) = self.directory {
            Ok(Box::new(
                directory
                    .read_dir(&self.path)?
                    .flatten()
                    .filter_map(|entry| {
                        let kind = entry.file_type().ok()?;
                        Some(Entry {
                            name: entry.file_name(),
                            is_dir: kind.is_dir(),
                            is_file: kind.is_file(),
                            size: entry.metadata().map(|metadata| metadata.len()).unwrap_or(0),
                        })
                    }),
            ))
        } else {
            Ok(Box::new(
                std::fs::read_dir(&self.path)?
                    .flatten()
                    .filter_map(|entry| {
                        let kind = entry.file_type().ok()?;
                        Some(Entry {
                            name: entry.file_name(),
                            is_dir: kind.is_dir(),
                            is_file: kind.is_file(),
                            size: entry.metadata().map(|metadata| metadata.len()).unwrap_or(0),
                        })
                    }),
            ))
        }
    }
}

struct Entry {
    name: std::ffi::OsString,
    is_dir: bool,
    is_file: bool,
    size: u64,
}

pub async fn call(
    tool: &str,
    args: &Value,
    shell: bool,
    folders: &FolderGrants,
) -> Result<Value, String> {
    if !allowed(tool, shell, !folders.is_empty()) {
        return Err(format!("{tool} is not enabled for this companion"));
    }
    if tool == "local_exec" {
        return exec(args).await;
    }
    let tool = tool.to_owned();
    let args = args.clone();
    let folders = folders.clone();
    tokio::task::spawn_blocking(move || {
        let grants = (!shell).then_some(&folders);
        match tool.as_str() {
            "local_list_files" => list_files(&tool, &args, grants),
            "local_read_file" => read_file(&tool, &args, grants),
            "local_search" => search(&tool, &args, grants),
            "local_write_file" => write_file(&tool, &args, grants),
            _ => Err(format!("{tool} is not a local file tool")),
        }
    })
    .await
    .map_err(|cause| format!("local tool failed: {cause}"))?
}

fn truncate(value: &str) -> String {
    if value.chars().count() <= MAX_OUTPUT_CHARS {
        return value.to_string();
    }
    let kept: String = value.chars().take(MAX_OUTPUT_CHARS).collect();
    format!("{kept}\n… output truncated at {MAX_OUTPUT_CHARS} characters")
}

fn required_string(
    args: &Value,
    tool: &str,
    name: &str,
    max_bytes: usize,
) -> Result<String, String> {
    let value = args.get(name).and_then(Value::as_str).unwrap_or("");
    if value.is_empty() {
        return Err(format!("{tool} requires \"{name}\"."));
    }
    if value.len() > max_bytes {
        return Err(format!(
            "{tool} argument \"{name}\" exceeds {max_bytes} bytes."
        ));
    }
    if value.contains('\0') {
        return Err(format!("{tool} argument \"{name}\" contains a NUL byte."));
    }
    Ok(value.to_string())
}

fn optional_string(
    args: &Value,
    tool: &str,
    name: &str,
    max_bytes: usize,
) -> Result<Option<String>, String> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => {
            if value.len() > max_bytes {
                return Err(format!(
                    "{tool} argument \"{name}\" exceeds {max_bytes} bytes."
                ));
            }
            if value.contains('\0') {
                return Err(format!("{tool} argument \"{name}\" contains a NUL byte."));
            }
            Ok(if value.is_empty() {
                None
            } else {
                Some(value.clone())
            })
        }
        Some(_) => Err(format!("{tool} argument \"{name}\" must be a string.")),
    }
}

fn optional_u64(args: &Value, tool: &str, name: &str) -> Result<Option<u64>, String> {
    match args.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .map(Some)
            .ok_or_else(|| format!("{tool} argument \"{name}\" must be a non-negative integer.")),
    }
}

fn max_results(args: &Value, tool: &str) -> Result<usize, String> {
    let requested =
        optional_u64(args, tool, "max_results")?.unwrap_or(DEFAULT_MAX_RESULTS as u64) as usize;
    Ok(requested.clamp(1, MAX_MAX_RESULTS))
}

async fn exec(args: &Value) -> Result<Value, String> {
    let command = required_string(args, "local_exec", "command", MAX_COMMAND_BYTES)?;
    let cwd = optional_string(args, "local_exec", "cwd", MAX_PATH_BYTES)?;
    let timeout_ms = optional_u64(args, "local_exec", "timeout_ms")?
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .clamp(1_000, MAX_TIMEOUT_MS);

    let mut process = if cfg!(windows) {
        let mut command_process = tokio::process::Command::new("cmd");
        command_process.arg("/C").arg(&command);
        command_process
    } else {
        let mut shell_process = tokio::process::Command::new("/bin/sh");
        shell_process.arg("-c").arg(&command);
        shell_process
    };
    if let Some(directory) = &cwd {
        process.current_dir(directory);
    }
    process
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let child = process
        .spawn()
        .map_err(|cause| format!("failed to start the command: {cause}"))?;
    let output = match tokio::time::timeout(Duration::from_millis(timeout_ms), child.wait_with_output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(cause)) => return Err(format!("command failed: {cause}")),
        Err(_) => {
            return Err(format!(
                "command timed out after {timeout_ms} ms and was killed. Re-run it with nohup/& if it is a long-lived process, or pass a larger timeout_ms."
            ))
        }
    };
    Ok(json!({
        "exit_code": output.status.code(),
        "stdout": truncate(&String::from_utf8_lossy(&output.stdout)),
        "stderr": truncate(&String::from_utf8_lossy(&output.stderr)),
    }))
}

fn read_file(tool: &str, args: &Value, grants: Option<&FolderGrants>) -> Result<Value, String> {
    let path = required_string(args, tool, "path", MAX_PATH_BYTES)?;
    let offset = optional_u64(args, tool, "offset")?.unwrap_or(1).max(1) as usize;
    let limit = optional_u64(args, tool, "limit")?
        .unwrap_or(2000)
        .clamp(1, 5000) as usize;

    let access = Access::new(&path, grants)?;
    if grants.is_none() && access.path.is_dir() {
        return Err(format!(
            "{path} is a directory; use local_list_files instead."
        ));
    }
    let bytes = access
        .read(MAX_READ_BYTES)
        .map_err(|cause| format!("cannot read {path}: {cause}"))?;
    let file_truncated = bytes.len() > MAX_READ_BYTES;
    let text = String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_READ_BYTES)]).to_string();
    let lines: Vec<&str> = text.lines().collect();
    let start = offset.saturating_sub(1).min(lines.len());
    let end = start.saturating_add(limit).min(lines.len());
    Ok(json!({
        "path": path,
        "offset": offset,
        "lines": end - start,
        "total_lines": lines.len(),
        "truncated": end < lines.len() || file_truncated,
        "file_truncated": file_truncated,
        "content": truncate(&lines[start..end].join("\n")),
    }))
}

fn write_file(tool: &str, args: &Value, grants: Option<&FolderGrants>) -> Result<Value, String> {
    let path = required_string(args, tool, "path", MAX_PATH_BYTES)?;
    let content = args
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| format!("{tool} requires \"content\"."))?;
    if content.len() > MAX_WRITE_BYTES {
        return Err(format!(
            "{tool} argument \"content\" exceeds {MAX_WRITE_BYTES} bytes."
        ));
    }
    let create_dirs = args
        .get("create_dirs")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    Access::new(&path, grants)?
        .write(content.as_bytes(), create_dirs)
        .map_err(|cause| format!("cannot write {path}: {cause}"))?;
    Ok(json!({ "path": path, "bytes_written": content.len() }))
}

fn list_files(tool: &str, args: &Value, grants: Option<&FolderGrants>) -> Result<Value, String> {
    let path = required_string(args, tool, "path", MAX_PATH_BYTES)?;
    let pattern = optional_string(args, tool, "pattern", MAX_PATTERN_BYTES)?;
    let limit = max_results(args, tool)?;
    let access = Access::new(&path, grants)?;
    let entries = access
        .entries()
        .map_err(|cause| format!("cannot list {path}: {cause}"))?;

    let mut files = Vec::new();
    for entry in entries {
        let name = entry.name.to_string_lossy();
        if let Some(pattern) = &pattern {
            if !glob_match(pattern, &name) {
                continue;
            }
        }
        let location = access.child(Path::new(&entry.name));
        files.push(json!({
            "name": name,
            "path": location.display.display().to_string(),
            "type": if entry.is_dir { "dir" } else if entry.is_file { "file" } else { "other" },
            "size": entry.size,
        }));
    }
    files.sort_by(|left, right| {
        left.get("name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .cmp(right.get("name").and_then(Value::as_str).unwrap_or(""))
    });
    let truncated = files.len() > limit;
    files.truncate(limit);
    Ok(json!({ "path": path, "entries": files, "truncated": truncated }))
}

fn search(tool: &str, args: &Value, grants: Option<&FolderGrants>) -> Result<Value, String> {
    let path = required_string(args, tool, "path", MAX_PATH_BYTES)?;
    let pattern = required_string(args, tool, "pattern", MAX_PATTERN_BYTES)?;
    let case_sensitive = args
        .get("case_sensitive")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let limit = max_results(args, tool)?;
    let needle = if case_sensitive {
        pattern.clone()
    } else {
        pattern.to_lowercase()
    };

    let mut matches = Vec::new();
    let mut visited = 0usize;
    let start = Access::new(&path, grants)?;
    let entries = if grants.is_some() {
        Some(
            start
                .entries()
                .map_err(|cause| format!("cannot search {path}: {cause}"))?,
        )
    } else {
        None
    };
    let mut stack = vec![(start, 0usize, entries)];
    'walk: while let Some((directory, depth, entries)) = stack.pop() {
        if depth > MAX_WALK_DEPTH {
            continue;
        }
        let Some(entries) = entries.or_else(|| directory.entries().ok()) else {
            continue;
        };
        for entry in entries {
            visited += 1;
            if visited > MAX_WALK_ENTRIES {
                break 'walk;
            }
            let entry_path = directory.child(Path::new(&entry.name));
            if entry.is_dir {
                if entry.name == ".git" {
                    continue;
                }
                stack.push((entry_path, depth + 1, None));
                continue;
            }
            if !entry.is_file {
                continue;
            }
            if entry.size > MAX_SEARCH_FILE_BYTES {
                continue;
            }
            let Ok(bytes) = entry_path.read(MAX_SEARCH_FILE_BYTES as usize) else {
                continue;
            };
            if bytes.len() as u64 > MAX_SEARCH_FILE_BYTES || bytes.contains(&0) {
                continue; // binary file
            }
            let text = String::from_utf8_lossy(&bytes);
            for (index, line) in text.lines().enumerate() {
                let haystack = if case_sensitive {
                    line.to_string()
                } else {
                    line.to_lowercase()
                };
                if !haystack.contains(&needle) {
                    continue;
                }
                matches.push(json!({
                    "path": entry_path.display.display().to_string(),
                    "line": index + 1,
                    "text": truncate(line.trim_end()),
                }));
                if matches.len() >= limit {
                    break 'walk;
                }
            }
        }
    }
    Ok(
        json!({ "matches": matches, "truncated": matches.len() >= limit, "entries_visited": visited }),
    )
}

/// `*` and `?` wildcards over a single file name; enough for `*.md`-style
/// filtering without pulling in a glob dependency.
fn glob_match(pattern: &str, name: &str) -> bool {
    fn walk(pattern: &[char], name: &[char]) -> bool {
        match pattern.first() {
            None => name.is_empty(),
            Some('*') => {
                walk(&pattern[1..], name) || (!name.is_empty() && walk(pattern, &name[1..]))
            }
            Some('?') => !name.is_empty() && walk(&pattern[1..], &name[1..]),
            Some(expected) => name.first() == Some(expected) && walk(&pattern[1..], &name[1..]),
        }
    }
    let pattern: Vec<char> = pattern.chars().collect();
    let name: Vec<char> = name.chars().collect();
    walk(&pattern, &name)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fixture(PathBuf);

    impl Fixture {
        fn new() -> Self {
            let directory = std::env::temp_dir()
                .join(format!("companion-folders-{:x}", rand::random::<u128>()));
            std::fs::create_dir(&directory).unwrap();
            Self(directory.canonicalize().unwrap())
        }
    }

    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[tokio::test]
    async fn grants_file_tools_without_shell_and_rejects_traversal() {
        let fixture = Fixture::new();
        let inside = fixture.0.join("project");
        let outside = fixture.0.join("project-sibling");
        std::fs::create_dir(&inside).unwrap();
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("secret"), "outside").unwrap();
        let grants = FolderGrants::new(&[inside.clone()]).unwrap();

        assert!(call(
            "local_exec",
            &json!({"command":"echo denied"}),
            false,
            &grants
        )
        .await
        .is_err());
        assert!(allowed("local_exec", true, false));
        assert!(!allowed("local_write_file", false, false));
        call(
            "local_write_file",
            &json!({"path":"nested/note", "content":"inside"}),
            false,
            &grants,
        )
        .await
        .unwrap();
        let value = call(
            "local_read_file",
            &json!({"path":inside.join("nested/note")}),
            false,
            &grants,
        )
        .await
        .unwrap();
        assert_eq!(value["content"], "inside");
        assert!(call(
            "local_read_file",
            &json!({"path":"../project-sibling/secret"}),
            false,
            &grants
        )
        .await
        .is_err());
        assert!(call(
            "local_read_file",
            &json!({"path":outside.join("secret")}),
            false,
            &grants
        )
        .await
        .is_err());
        let entries = call("local_list_files", &json!({"path":"."}), false, &grants)
            .await
            .unwrap();
        assert_eq!(entries["entries"][0]["name"], "nested");
        assert!(FolderGrants::new(&[std::env::current_dir().unwrap()]).is_err());
    }

    #[tokio::test]
    async fn multiple_grants_survive_reopen_without_ambient_access() {
        let fixture = Fixture::new();
        let first = fixture.0.join("first");
        let second = fixture.0.join("second");
        let outside = fixture.0.join("outside");
        for dir in [&first, &second, &outside] {
            std::fs::create_dir(dir).unwrap();
        }
        std::fs::write(outside.join("secret"), "needle").unwrap();
        let paths = [first.clone(), second.clone()];
        let grants = FolderGrants::new(&paths).unwrap();
        for dir in &paths {
            call("local_write_file", &json!({"path":dir.join("note.txt"), "content":"needle"}), false, &grants).await.unwrap();
        }
        drop(grants);
        let reopened = FolderGrants::new(&paths).unwrap();
        for dir in &paths {
            let result = call("local_read_file", &json!({"path":dir.join("note.txt")}), false, &reopened).await.unwrap();
            assert_eq!(result["content"], "needle");
            let listing = call("local_list_files", &json!({"path":dir}), false, &reopened).await.unwrap();
            assert_eq!(listing["entries"][0]["name"], "note.txt");
            let found = call("local_search", &json!({"path":dir, "pattern":"needle"}), false, &reopened).await.unwrap();
            assert_eq!(found["matches"].as_array().unwrap().len(), 1);
        }
        for path in [PathBuf::from("note.txt"), outside.join("secret"), first.join("../outside/secret")] {
            assert!(call("local_read_file", &json!({"path":path}), false, &reopened).await.is_err());
        }
        assert!(call("local_exec", &json!({"command":"echo denied"}), false, &reopened).await.is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_replaced_grant_is_not_followed_on_restart() {
        let fixture = Fixture::new();
        let selected = fixture.0.join("selected");
        let outside = fixture.0.join("outside");
        std::fs::create_dir(&selected).unwrap();
        std::fs::create_dir(&outside).unwrap();
        let grants = FolderGrants::new(&[selected.clone()]).unwrap();
        drop(grants);
        std::fs::remove_dir(&selected).unwrap();
        std::os::unix::fs::symlink(&outside, &selected).unwrap();
        assert!(FolderGrants::new(&[selected]).is_err());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn symlinks_cannot_escape_through_file_directory_or_missing_write_parent() {
        let fixture = Fixture::new();
        let inside = fixture.0.join("inside");
        let outside = fixture.0.join("outside");
        std::fs::create_dir(&inside).unwrap();
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("secret"), "needle").unwrap();
        std::os::unix::fs::symlink(&outside, inside.join("escape")).unwrap();
        std::os::unix::fs::symlink(outside.join("secret"), inside.join("file-link")).unwrap();
        std::os::unix::fs::symlink(outside.join("new-file"), inside.join("dangling")).unwrap();
        let grants = FolderGrants::new(&[inside]).unwrap();

        for (tool, arguments) in [
            ("local_read_file", json!({"path":"file-link"})),
            ("local_list_files", json!({"path":"escape"})),
            ("local_search", json!({"path":"escape", "pattern":"needle"})),
            (
                "local_write_file",
                json!({"path":"file-link", "content":"overwrite"}),
            ),
            (
                "local_write_file",
                json!({"path":"dangling", "content":"create"}),
            ),
            (
                "local_write_file",
                json!({"path":"escape/subdir/new", "content":"create"}),
            ),
        ] {
            assert!(
                call(tool, &arguments, false, &grants).await.is_err(),
                "{tool} accepted {arguments}"
            );
        }
        let results = call(
            "local_search",
            &json!({"path":".", "pattern":"needle"}),
            false,
            &grants,
        )
        .await
        .unwrap();
        assert_eq!(results["matches"], json!([]));
        assert_eq!(
            std::fs::read_to_string(outside.join("secret")).unwrap(),
            "needle"
        );
        assert!(!outside.join("subdir").exists());
        assert!(!outside.join("new-file").exists());
    }
}
