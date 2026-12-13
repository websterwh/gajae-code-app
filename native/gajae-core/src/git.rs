use std::ffi::{OsStr, OsString};
use std::io::{BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::mpsc;
use std::thread;

use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const MAX_FRAME_BYTES: usize = 64 * 1024;
const MAX_DIFF_BYTES: usize = 16 * 1024 * 1024;
const MAX_DIFF_ITEMS: usize = 10_000;
const CHUNK_BYTES: usize = 36 * 1024;
const MAX_GIT_OUTPUT_BYTES: usize = MAX_DIFF_BYTES;
type ReadResult = Result<(bool, Vec<u8>, bool), GitError>;
type ReadHandle = thread::JoinHandle<Result<Option<Vec<u8>>, GitError>>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    protocol_version: u8,
    kind: String,
    id: String,
    method: String,
    params: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Response<'a> {
    protocol_version: u8,
    kind: &'static str,
    id: &'a str,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<Error>,
}

#[derive(Serialize)]
struct Error {
    code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage: Option<&'static str>,
}

impl From<GitError> for Error {
    fn from(error: GitError) -> Self {
        Self {
            code: error.code(),
            stage: error.stage(),
        }
    }
}

#[derive(Clone, Copy, Debug)]
enum GitError {
    InvalidRequest,
    InvalidPath,
    NotRepository,
    NotManagedWorktree,
    AlreadyExists,
    BranchConflict,
    DirtyWorktree,
    UnsupportedEncoding,
    OutputTooLarge,
    RefreshConflict,
    GitFailed,
    GitFailedAt(&'static str),
}

impl GitError {
    fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::InvalidPath => "invalid_path",
            Self::NotRepository => "not_repository",
            Self::NotManagedWorktree => "not_managed_worktree",
            Self::AlreadyExists => "already_exists",
            Self::BranchConflict => "branch_conflict",
            Self::DirtyWorktree => "dirty_worktree",
            Self::UnsupportedEncoding => "unsupported_encoding",
            Self::OutputTooLarge => "output_too_large",
            Self::RefreshConflict => "refresh_conflict",
            Self::GitFailed | Self::GitFailedAt(_) => "git_failed",
        }
    }
    // Only these static identifiers may cross the protocol boundary.
    // Even an accidentally constructed variant with another static string
    // must not expose that string to a client.
    fn stage(self) -> Option<&'static str> {
        match self {
            Self::GitFailedAt("worktree.create.base_lookup") => Some("worktree.create.base_lookup"),
            Self::GitFailedAt("worktree.create.add") => Some("worktree.create.add"),
            Self::GitFailedAt("worktree.create.list") => Some("worktree.create.list"),
            Self::GitFailedAt("worktree.create.lookup") => Some("worktree.create.lookup"),
            _ => None,
        }
    }
}

fn git_failed_at(error: GitError, stage: &'static str) -> GitError {
    match error {
        GitError::GitFailed => GitError::GitFailedAt(stage),
        other => other,
    }
}

#[derive(Clone)]
struct Worktree {
    path: PathBuf,
    head: String,
    branch: Option<String>,
    locked: bool,
    prunable: bool,
}

/// Runs the version 1 git NDJSON protocol. A false result is a process-fatal
/// protocol or startup error; semantic request failures are correlated replies.
pub fn run<R: BufRead, W: Write>(workdir: &Path, mut input: R, mut output: W) -> bool {
    let workdir = match validate_workdir(workdir) {
        Ok(path) => path,
        Err(_) => return false,
    };
    if !write_json(&mut output, &json!({"protocolVersion": 1, "kind": "ready"})) {
        return false;
    }
    let mut frame = Vec::new();
    loop {
        frame.clear();
        let read = match Read::by_ref(&mut input)
            .take(MAX_FRAME_BYTES as u64 + 2)
            .read_until(b'\n', &mut frame)
        {
            Ok(value) => value,
            Err(_) => return false,
        };
        if read == 0 {
            return true;
        }
        if !frame.ends_with(b"\n") {
            return false;
        }
        frame.pop();
        if frame.len() > MAX_FRAME_BYTES {
            return false;
        }
        let request: Request = match serde_json::from_slice(&frame) {
            Ok(value) => value,
            Err(_) => return false,
        };
        if request.protocol_version != 1 || request.kind != "request" || !valid_id(&request.id) {
            return false;
        }
        let mut stream = Vec::new();
        let response = match dispatch(&workdir, &request, &mut stream) {
            Ok(result) => Response {
                protocol_version: 1,
                kind: "response",
                id: &request.id,
                ok: true,
                result: Some(result),
                error: None,
            },
            Err(error) => Response {
                protocol_version: 1,
                kind: "response",
                id: &request.id,
                ok: false,
                result: None,
                error: Some(error.into()),
            },
        };
        for value in stream {
            if !write_json(&mut output, &value) {
                return false;
            }
        }
        let encoded = match serde_json::to_vec(&response) {
            Ok(value) if value.len() <= MAX_FRAME_BYTES => value,
            _ => return false,
        };
        if output.write_all(&encoded).is_err()
            || output.write_all(b"\n").is_err()
            || output.flush().is_err()
        {
            return false;
        }
    }
}

fn write_json<W: Write>(output: &mut W, value: &Value) -> bool {
    match serde_json::to_vec(value) {
        Ok(bytes) if bytes.len() <= MAX_FRAME_BYTES => {
            output.write_all(&bytes).is_ok()
                && output.write_all(b"\n").is_ok()
                && output.flush().is_ok()
        }
        _ => false,
    }
}

fn dispatch(workdir: &Path, request: &Request, stream: &mut Vec<Value>) -> Result<Value, GitError> {
    match request.method.as_str() {
        "worktree.create" => create(workdir, &request.params),
        "worktree.refresh" => refresh(workdir, &request.params),
        "worktree.list" => list(workdir, &request.id, &request.params, stream),
        "status" => status(workdir, &request.id, &request.params, stream),
        "diff" => diff(workdir, &request.id, &request.params, stream),
        "worktree.prune" => prune(workdir, &request.params),
        "worktree.reap" => reap(workdir, &request.params),
        _ => Err(GitError::InvalidRequest),
    }
}

fn fields(params: &Value, confirmed: bool) -> Result<(String, String, PathBuf), GitError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Fields {
        job_id: String,
        branch: String,
        path: PathBuf,
        #[serde(default)]
        confirmed: bool,
    }
    let fields: Fields =
        serde_json::from_value(params.clone()).map_err(|_| GitError::InvalidRequest)?;
    if confirmed && !fields.confirmed {
        return Err(GitError::InvalidRequest);
    }
    if !valid_id(&fields.job_id) || fields.branch != format!("job/{}", fields.job_id) {
        return Err(GitError::InvalidRequest);
    }
    Ok((fields.job_id, fields.branch, fields.path))
}

fn create(workdir: &Path, params: &Value) -> Result<Value, GitError> {
    let (job_id, branch, path) = fields(params, false)?;
    let path = managed_path(workdir, &job_id, &path)?;
    let entries =
        worktrees(workdir).map_err(|error| git_failed_at(error, "worktree.create.list"))?;
    if let Some(existing) = entries.iter().find(|item| item.path == path) {
        if existing.branch.as_deref() == Some(&format!("refs/heads/{branch}")) {
            let common_git_dir = common_git_dir(workdir)
                .map_err(|error| git_failed_at(error, "worktree.create.lookup"))?;
            if !is_registered_with_common_git_dir(&common_git_dir, &path) {
                return Err(GitError::NotManagedWorktree);
            }
            return Ok(worktree_result(false, &job_id, &branch, existing));
        }
        return Err(GitError::BranchConflict);
    }
    if entries
        .iter()
        .any(|item| item.branch.as_deref() == Some(&format!("refs/heads/{branch}")))
    {
        return Err(GitError::BranchConflict);
    }
    if git_status(
        workdir,
        [
            "show-ref",
            "--verify",
            "--quiet",
            &format!("refs/heads/{branch}"),
        ],
    ) {
        return Err(GitError::BranchConflict);
    }
    if path.exists() {
        return Err(GitError::AlreadyExists);
    }
    let root = managed_root(workdir)?;
    std::fs::create_dir_all(&root).map_err(|_| GitError::InvalidPath)?;
    let base = git_text(workdir, ["rev-parse", "HEAD^{commit}"])
        .map_err(|error| git_failed_at(error, "worktree.create.base_lookup"))?;
    let git_path = git_child_path(&path);
    if git_path.to_str().is_none() {
        return Err(GitError::UnsupportedEncoding);
    }
    let status = git_status(
        workdir,
        [
            OsString::from("worktree"),
            OsString::from("add"),
            OsString::from("-b"),
            OsString::from(branch.as_str()),
            OsString::from("--"),
            git_path.into_os_string(),
            OsString::from(base),
        ],
    );
    if !status {
        return Err(GitError::GitFailedAt("worktree.create.add"));
    }
    let item = worktrees(workdir)
        .map_err(|error| git_failed_at(error, "worktree.create.list"))?
        .into_iter()
        .find(|item| item.path == path)
        .ok_or(GitError::GitFailedAt("worktree.create.lookup"))?;
    Ok(worktree_result(true, &job_id, &branch, &item))
}

/// Moves a job worktree onto the repository's current HEAD so a resumed job
/// starts from the tree it would have started from today.
///
/// The job keeps its own commits: they are rebased onto the new base. A dirty
/// worktree or a rebase conflict is refused, and the abort returns the checkout
/// to exactly where it was, so a failed refresh never half-applies. The caller
/// must record the returned `baseCommit` against the job; the job diff measures
/// from that commit, and a moved tree with an unmoved base would report
/// upstream work as the job's own.
fn refresh(workdir: &Path, params: &Value) -> Result<Value, GitError> {
    let (job_id, branch, requested) = fields(params, false)?;
    let path = registered(workdir, &job_id, &branch, &requested)?;
    if !git_bytes(
        &path,
        ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    )?
    .is_empty()
    {
        return Err(GitError::DirtyWorktree);
    }
    let base = git_text(workdir, ["rev-parse", "HEAD^{commit}"])?;
    let head = git_text(&path, ["rev-parse", "HEAD^{commit}"])?;
    // The branch already contains the current base: nothing to replay.
    if git_status(&path, ["merge-base", "--is-ancestor", &base, &head]) {
        return Ok(json!({"refreshed":false,"head":head,"baseCommit":base}));
    }
    // This core runs git with the global config excluded (git_environment), so
    // a rebase has no committer identity to fall back on. Supplying one keeps
    // each commit's author and makes the result independent of a machine-wide
    // gitconfig this process deliberately cannot read.
    if !git_status(
        &path,
        [
            "-c",
            "user.name=Gajae Code",
            "-c",
            "user.email=gajae-code@localhost",
            "rebase",
            &base,
        ],
    ) {
        // A conflict must not leave a half-rebased checkout behind. The abort
        // is best-effort; the caller needs the conflict, not the abort result.
        let _ = git_status(&path, ["rebase", "--abort"]);
        return Err(GitError::RefreshConflict);
    }
    let head = git_text(&path, ["rev-parse", "HEAD^{commit}"])?;
    Ok(json!({"refreshed":true,"head":head,"baseCommit":base}))
}

fn list(
    workdir: &Path,
    id: &str,
    params: &Value,
    stream: &mut Vec<Value>,
) -> Result<Value, GitError> {
    if params.as_object().is_none_or(|object| !object.is_empty()) {
        return Err(GitError::InvalidRequest);
    }
    let mut count = 0_u64;
    for item in worktrees(workdir)? {
        let job_id = item
            .path
            .file_name()
            .and_then(OsStr::to_str)
            .expect("managed worktree paths have a valid job ID");
        let Some(branch) = item
            .branch
            .as_deref()
            .and_then(|value| value.strip_prefix("refs/heads/"))
        else {
            continue;
        };
        if branch != format!("job/{job_id}") {
            continue;
        }
        stream.push(json!({"protocolVersion":1,"kind":"item","id":id,"sequence":count,"item":{"worktreeId":item.path,"jobId":job_id,"path":item.path,"branch":branch,"head":item.head,"locked":item.locked,"prunable":item.prunable}}));
        count += 1;
    }
    Ok(json!({"count": count}))
}

fn status(
    workdir: &Path,
    id: &str,
    params: &Value,
    stream: &mut Vec<Value>,
) -> Result<Value, GitError> {
    let (job_id, branch, requested) = fields(params, false)?;
    let path = registered(workdir, &job_id, &branch, &requested)?;
    let bytes = git_bytes(
        &path,
        [
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored=no",
        ],
    )?;
    let mut records = bytes
        .split(|byte| *byte == 0)
        .filter(|part| !part.is_empty());
    let mut count = 0_u64;
    while let Some(record) = records.next() {
        if record.len() < 4 || record[2] != b' ' {
            return Err(GitError::GitFailed);
        }
        let index = record[0] as char;
        let worktree = record[1] as char;
        let path_value =
            std::str::from_utf8(&record[3..]).map_err(|_| GitError::UnsupportedEncoding)?;
        let original = if matches!(index, 'R' | 'C') || matches!(worktree, 'R' | 'C') {
            Some(
                std::str::from_utf8(records.next().ok_or(GitError::GitFailed)?)
                    .map_err(|_| GitError::UnsupportedEncoding)?,
            )
        } else {
            None
        };
        let kind = match (index, worktree) {
            ('?', '?') => "untracked",
            ('A', _) | (_, 'A') => "added",
            ('D', _) | (_, 'D') => "deleted",
            ('R', _) | (_, 'R') => "renamed",
            ('C', _) | (_, 'C') => "copied",
            ('U', _) | (_, 'U') => "unmerged",
            _ => "modified",
        };
        stream.push(json!({"protocolVersion":1,"kind":"item","id":id,"sequence":count,"item":{"path":path_value,"kind":kind,"index":index.to_string(),"worktree":worktree.to_string(),"originalPath":original}}));
        count += 1;
    }
    Ok(json!({"clean": count == 0, "count": count}))
}

fn diff(
    workdir: &Path,
    id: &str,
    params: &Value,
    stream: &mut Vec<Value>,
) -> Result<Value, GitError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Diff {
        job_id: String,
        branch: String,
        path: PathBuf,
        mode: String,
        #[serde(default)]
        include_untracked: bool,
        base_commit: Option<String>,
    }
    let value: Diff =
        serde_json::from_value(params.clone()).map_err(|_| GitError::InvalidRequest)?;
    if !valid_id(&value.job_id) || value.branch != format!("job/{}", value.job_id) {
        return Err(GitError::InvalidRequest);
    }
    let path = registered(workdir, &value.job_id, &value.branch, &value.path)?;
    let mut args = vec![
        "diff",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
    ];
    match value.mode.as_str() {
        "head" => args.push("HEAD"),
        "base" => args.push(
            value
                .base_commit
                .as_deref()
                .filter(|value| !value.is_empty() && !value.starts_with('-'))
                .ok_or(GitError::InvalidRequest)?,
        ),
        "staged" => args.push("--cached"),
        "unstaged" => {}
        _ => return Err(GitError::InvalidRequest),
    }
    args.push("--");
    let mut bytes = git_bytes_limited(&path, args, MAX_DIFF_BYTES)?;
    if value.include_untracked {
        let untracked = git_bytes(&path, ["ls-files", "--others", "--exclude-standard", "-z"])?;
        let paths: Vec<&str> = untracked
            .split(|b| *b == 0)
            .filter(|v| !v.is_empty())
            .map(|v| std::str::from_utf8(v).map_err(|_| GitError::UnsupportedEncoding))
            .collect::<Result<_, _>>()?;
        if paths.len() > MAX_DIFF_ITEMS {
            return Err(GitError::OutputTooLarge);
        }
        for name in paths {
            let output = git_output_limited(
                &path,
                [
                    "diff",
                    "--binary",
                    "--no-ext-diff",
                    "--no-textconv",
                    "--no-color",
                    "--no-index",
                    "--",
                    "/dev/null",
                    name,
                ],
                MAX_DIFF_BYTES - bytes.len(),
            )?;
            if !output.status.success() && output.status.code() != Some(1) {
                return Err(GitError::GitFailed);
            }
            bytes.extend_from_slice(&output.stdout);
            if bytes.len() > MAX_DIFF_BYTES {
                return Err(GitError::OutputTooLarge);
            }
        }
    }
    if bytes.len() > MAX_DIFF_BYTES {
        return Err(GitError::OutputTooLarge);
    }
    let chunks = bytes.chunks(CHUNK_BYTES).enumerate().map(|(sequence, chunk)| { stream.push(json!({"protocolVersion":1,"kind":"chunk","id":id,"sequence":sequence,"encoding":"base64","data":STANDARD.encode(chunk)})); 1_u64 }).sum::<u64>();
    Ok(json!({"bytes":bytes.len(),"chunks":chunks,"truncated":false}))
}

fn prune(workdir: &Path, params: &Value) -> Result<Value, GitError> {
    let (job_id, branch, requested) = fields(params, true)?;
    let path = registered(workdir, &job_id, &branch, &requested)?;
    if !git_bytes(
        &path,
        [
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            // Git's default clean check permits deleting ignored files too.
            // Treat those as local data until the user removes them explicitly.
            "--ignored=matching",
        ],
    )?
    .is_empty()
    {
        return Err(GitError::DirtyWorktree);
    }
    if !git_status(
        workdir,
        [
            "worktree",
            "remove",
            "--",
            path.to_str().ok_or(GitError::UnsupportedEncoding)?,
        ],
    ) {
        return Err(GitError::GitFailed);
    }
    let reaped = reap_branch(workdir, &branch)?;
    Ok(json!({"pruned":true,"branchRetained":!reaped}))
}

/// Deletes a managed job branch once nothing on it can be lost: every commit
/// it points at is reachable from some other local or remote ref. A branch
/// that carries work found nowhere else stays, and the caller learns that it
/// did. `job/*` is this application's own namespace, so the decision needs no
/// user: an empty or already-landed job ref is noise, a ref with unlanded
/// commits is evidence.
fn reap_branch(workdir: &Path, branch: &str) -> Result<bool, GitError> {
    let full = format!("refs/heads/{branch}");
    if !git_status(workdir, ["show-ref", "--verify", "--quiet", &full]) {
        return Ok(false);
    }
    if !branch_is_contained_elsewhere(workdir, &full)? {
        return Ok(false);
    }
    if !git_status(workdir, ["branch", "-D", "--", branch]) {
        return Err(GitError::GitFailed);
    }
    Ok(true)
}

fn branch_is_contained_elsewhere(workdir: &Path, full_ref: &str) -> Result<bool, GitError> {
    let containing = git_text(
        workdir,
        [
            "for-each-ref",
            "--format=%(refname)",
            "--contains",
            full_ref,
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    Ok(containing.lines().any(|line| line != full_ref))
}

/// Reaps every `job/*` branch that no registered worktree uses and whose
/// commits are all reachable elsewhere. This is the recovery for refs that
/// outlived their job record - a reset job store, a hand-removed
/// `.gjc-worktrees/` - and it cannot lose work: a branch with unlanded commits
/// is reported as retained, never deleted.
fn reap(workdir: &Path, params: &Value) -> Result<Value, GitError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Reap {}
    let _: Reap = serde_json::from_value(params.clone()).map_err(|_| GitError::InvalidRequest)?;
    let in_use: Vec<String> = worktrees(workdir)?
        .into_iter()
        .filter_map(|item| item.branch)
        .collect();
    let listed = git_text(
        workdir,
        ["for-each-ref", "--format=%(refname)", "refs/heads/job/"],
    )?;
    let mut reaped = Vec::new();
    let mut retained = Vec::new();
    for full in listed.lines().filter(|line| !line.is_empty()) {
        let Some(branch) = full.strip_prefix("refs/heads/") else {
            continue;
        };
        let Some(job_id) = branch.strip_prefix("job/") else {
            continue;
        };
        if !valid_id(job_id) || in_use.iter().any(|used| used == full) {
            retained.push(branch.to_owned());
            continue;
        }
        if reap_branch(workdir, branch)? {
            reaped.push(branch.to_owned());
        } else {
            retained.push(branch.to_owned());
        }
    }
    Ok(json!({"reaped": reaped, "retained": retained}))
}

fn registered(
    workdir: &Path,
    job_id: &str,
    branch: &str,
    requested: &Path,
) -> Result<PathBuf, GitError> {
    reject_path_redirections(requested)?;
    let path = managed_path(workdir, job_id, requested)?;
    reject_path_redirections(&path)?;
    if canonicalize_existing_prefix(requested)? != path {
        return Err(GitError::InvalidPath);
    }
    let item = worktrees(workdir)?
        .into_iter()
        .find(|item| item.path == path)
        .ok_or(GitError::NotManagedWorktree)?;
    reject_path_redirections(&item.path)?;
    if item.branch.as_deref() != Some(&format!("refs/heads/{branch}"))
        || !is_registered_with_common_git_dir(&common_git_dir(workdir)?, &path)
    {
        return Err(GitError::NotManagedWorktree);
    }
    Ok(path)
}

fn worktree_result(created: bool, job_id: &str, branch: &str, item: &Worktree) -> Value {
    json!({"created":created,"worktree":{"worktreeId":item.path,"jobId":job_id,"path":item.path,"branch":branch,"head":item.head}})
}

fn valid_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b':'))
}

fn validate_workdir(workdir: &Path) -> Result<PathBuf, GitError> {
    if !workdir.is_absolute()
        || std::fs::symlink_metadata(workdir)
            .map_err(|_| GitError::InvalidPath)?
            .file_type()
            .is_symlink()
    {
        return Err(GitError::InvalidPath);
    }
    let canonical = std::fs::canonicalize(workdir).map_err(|_| GitError::InvalidPath)?;
    let top = git_text(&canonical, ["rev-parse", "--show-toplevel"])
        .map_err(|_| GitError::NotRepository)?;
    let top = canonicalize_git_toplevel(Path::new(&top))?;
    if canonical != top {
        return Err(GitError::InvalidPath);
    }
    Ok(canonical)
}

/// Git for Windows may print a conventional drive/UNC path while Rust's
/// canonicalize returns the equivalent verbatim `\\?\` path. Resolve both
/// spellings through the OS before comparing physical repository identity.
fn canonicalize_git_toplevel(path: &Path) -> Result<PathBuf, GitError> {
    if !path.is_absolute() {
        return Err(GitError::NotRepository);
    }
    std::fs::canonicalize(path).map_err(|_| GitError::NotRepository)
}

fn managed_root(workdir: &Path) -> Result<PathBuf, GitError> {
    let root = workdir.join(".gjc-worktrees");
    reject_path_redirections(&root)?;
    match std::fs::symlink_metadata(&root) {
        Ok(meta)
            if !meta.is_dir()
                || std::fs::canonicalize(&root).map_err(|_| GitError::InvalidPath)? != root =>
        {
            return Err(GitError::InvalidPath);
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(GitError::InvalidPath),
    }
    Ok(root)
}

fn managed_path(workdir: &Path, job_id: &str, requested: &Path) -> Result<PathBuf, GitError> {
    if !requested.is_absolute() {
        return Err(GitError::InvalidPath);
    }
    // `workdir` is already canonical (validate_workdir); the caller's requested
    // path may be non-canonical (e.g. macOS /var vs /private/var), so resolve it
    // through its nearest existing ancestor before the exact managed comparison.
    let root = managed_root(workdir)?;
    let expected = root.join(job_id);
    let canonical_requested = canonicalize_existing_prefix(requested)?;
    if canonical_requested != expected {
        return Err(GitError::InvalidPath);
    }
    Ok(expected)
}

fn canonicalize_existing_prefix(path: &Path) -> Result<PathBuf, GitError> {
    reject_path_redirections(path)?;
    let ancestor = nearest_existing(path)?;
    let canonical_ancestor = std::fs::canonicalize(&ancestor).map_err(|_| GitError::InvalidPath)?;
    let tail = path
        .strip_prefix(&ancestor)
        .map_err(|_| GitError::InvalidPath)?;
    // A resolved tail must not escape upward; nearest_existing only strips
    // trailing components, so any `..` here is a traversal attempt.
    if tail
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(GitError::InvalidPath);
    }
    if tail.as_os_str().is_empty() {
        Ok(canonical_ancestor)
    } else {
        Ok(canonical_ancestor.join(tail))
    }
}

fn nearest_existing(path: &Path) -> Result<PathBuf, GitError> {
    let mut current = path;
    while !current.exists() {
        current = current.parent().ok_or(GitError::InvalidPath)?;
    }
    Ok(current.to_path_buf())
}

#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

fn is_path_redirection(metadata: &std::fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

fn reject_path_redirections(path: &Path) -> Result<(), GitError> {
    #[cfg(windows)]
    {
        // Check every existing component: a junction can redirect a missing
        // descendant even when the final path itself has no metadata yet.
        for prefix in path.ancestors() {
            match std::fs::symlink_metadata(prefix) {
                Ok(metadata) if is_path_redirection(&metadata) => {
                    return Err(GitError::InvalidPath);
                }
                Ok(_) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return Err(GitError::InvalidPath),
            }
        }
    }
    #[cfg(not(windows))]
    {
        match std::fs::symlink_metadata(path) {
            Ok(metadata) if is_path_redirection(&metadata) => {
                return Err(GitError::InvalidPath);
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(GitError::InvalidPath),
        }
    }
    Ok(())
}

fn worktrees(workdir: &Path) -> Result<Vec<Worktree>, GitError> {
    let output = git_output(workdir, ["worktree", "list", "--porcelain", "-z"])?;
    if output.status.success() {
        let root = managed_root(workdir)?;
        Ok(parse_nul_worktrees(output.stdout)?
            .into_iter()
            .filter_map(|item| normalize_managed_worktree(&root, item))
            .collect())
    } else {
        parse_registered_newline_worktrees(
            workdir,
            git_bytes(workdir, ["worktree", "list", "--porcelain"])?,
        )
    }
}

fn parse_registered_newline_worktrees(
    workdir: &Path,
    bytes: Vec<u8>,
) -> Result<Vec<Worktree>, GitError> {
    let root = managed_root(workdir)?;
    let common_git_dir = common_git_dir(workdir)?;
    Ok(parse_newline_worktrees(bytes)?
        .into_iter()
        .filter_map(|item| normalize_managed_worktree(&root, item))
        .filter(|item| is_registered_with_common_git_dir(&common_git_dir, &item.path))
        .collect())
}

fn common_git_dir(workdir: &Path) -> Result<PathBuf, GitError> {
    let path = git_text(workdir, ["rev-parse", "--git-common-dir"])?;
    canonicalize_git_path(workdir, path)
}

fn is_registered_with_common_git_dir(common_git_dir: &Path, path: &Path) -> bool {
    let Ok(common_git_dir_for_path) = git_text(path, ["rev-parse", "--git-common-dir"]) else {
        return false;
    };
    if !canonicalize_git_path(path, common_git_dir_for_path)
        .is_ok_and(|common_git_dir_for_path| common_git_dir_for_path == common_git_dir)
    {
        return false;
    }
    let Ok(git_dir) = git_text(path, ["rev-parse", "--absolute-git-dir"]) else {
        return false;
    };
    let Ok(git_dir) = canonicalize_git_path(path, git_dir) else {
        return false;
    };
    if git_dir.parent() != Some(&common_git_dir.join("worktrees")) {
        return false;
    }

    let Ok(gitdir) = std::fs::read_to_string(git_dir.join("gitdir")) else {
        return false;
    };
    let Ok(gitdir) =
        canonicalize_git_path(&git_dir, gitdir.trim_end_matches(['\r', '\n']).to_owned())
    else {
        return false;
    };
    std::fs::canonicalize(path.join(".git")).is_ok_and(|worktree_gitdir| gitdir == worktree_gitdir)
}

fn canonicalize_git_path(dir: &Path, path: String) -> Result<PathBuf, GitError> {
    let path = PathBuf::from(path);
    std::fs::canonicalize(if path.is_absolute() {
        path
    } else {
        dir.join(path)
    })
    .map_err(|_| GitError::GitFailed)
}

fn parse_nul_worktrees(bytes: Vec<u8>) -> Result<Vec<Worktree>, GitError> {
    let fields = bytes.split(|byte| *byte == b'\0').collect::<Vec<_>>();
    Ok(fields
        .split(|field| field.is_empty())
        .filter_map(parse_worktree_fields)
        .collect())
}

fn parse_newline_worktrees(bytes: Vec<u8>) -> Result<Vec<Worktree>, GitError> {
    let fields = bytes.split(|byte| *byte == b'\n').collect::<Vec<_>>();
    Ok(fields
        .split(|line| line.is_empty())
        .filter_map(parse_worktree_fields)
        .collect())
}

fn parse_worktree_fields(fields: &[&[u8]]) -> Option<Worktree> {
    let path = std::str::from_utf8(fields.first()?)
        .ok()?
        .strip_prefix("worktree ")?;
    let mut item = Worktree {
        path: PathBuf::from(path),
        head: String::new(),
        branch: None,
        locked: false,
        prunable: false,
    };
    for field in &fields[1..] {
        let text = std::str::from_utf8(field).ok()?;
        if let Some(head) = text.strip_prefix("HEAD ") {
            item.head = head.to_owned();
        } else if let Some(branch) = text.strip_prefix("branch ") {
            item.branch = Some(branch.to_owned());
        } else if text == "detached" {
        } else if text.starts_with("locked") {
            item.locked = true;
        } else if text.starts_with("prunable") {
            item.prunable = true;
        } else {
            return None;
        }
    }
    Some(item)
}

// Git's porcelain output may use conventional drive paths even when the
// validated repository root is a Windows verbatim path. Normalize the
// existing prefix, including for missing/prunable worktrees, before checking
// the exact managed parent. Never accept a path redirected outside the root.
fn normalize_managed_worktree(root: &Path, mut item: Worktree) -> Option<Worktree> {
    if !item.path.is_absolute()
        || item
            .path
            .as_os_str()
            .to_string_lossy()
            .chars()
            .any(char::is_control)
    {
        return None;
    }
    if reject_path_redirections(&item.path).is_err() {
        return None;
    }
    match std::fs::symlink_metadata(&item.path) {
        Ok(meta) if !meta.is_dir() => return None,
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return None,
    }
    // Normalize the parent first, not the whole path alone: an alias to a
    // different managed job must not acquire that job's identity.
    let name = item.path.file_name()?.to_owned();
    if !name.to_str().is_some_and(valid_id)
        || item
            .path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
        || canonicalize_existing_prefix(item.path.parent()?).ok()? != root
    {
        return None;
    }
    let expected = root.join(name);
    if canonicalize_existing_prefix(&item.path).ok()? != expected {
        return None;
    }
    item.path = expected;
    is_managed_worktree_path(root, &item.path).then_some(item)
}

fn is_managed_worktree_path(root: &Path, path: &Path) -> bool {
    !path
        .as_os_str()
        .to_string_lossy()
        .chars()
        .any(char::is_control)
        && path.parent() == Some(root)
        && path
            .file_name()
            .and_then(OsStr::to_str)
            .is_some_and(valid_id)
}

/// The config every `git` this core runs gets, before its own arguments.
///
/// `safe.directory` is this process's trust decision about the directory it was
/// started for: `validate_workdir` already resolved it to the top of a real
/// checkout, and a container usually serves a mount owned by another user than
/// the one it runs as. Git cannot see that decision, so without the entry every
/// command fails with "dubious ownership": the protocol dies before its `ready`
/// frame and the caller only learns the client was unavailable. Only the
/// directory in use is named - never `*` - and it is a command-line override,
/// not repository config, which this core still does not read (see
/// `git_environment`). Worktree paths passed to git as their own `dir` are
/// named the same way, which is what a root-owned checkout of a mount-owned
/// repository needs.
///
/// The rest are the same kind of per-invocation policy: hooks off, fsmonitor
/// off, no external diff driver.
fn git_config_overrides(dir: &Path) -> Vec<OsString> {
    #[cfg(windows)]
    let safe_directory = git_child_path(dir).to_string_lossy().replace('\\', "/");
    #[cfg(not(windows))]
    let safe_directory = git_child_path(dir).to_string_lossy().into_owned();
    [
        "core.hooksPath=/dev/null".to_owned(),
        "core.fsmonitor=false".to_owned(),
        "core.useBuiltinFSMonitor=false".to_owned(),
        "diff.external=".to_owned(),
        format!("safe.directory={safe_directory}"),
    ]
    .into_iter()
    .flat_map(|value| [OsString::from("-c"), OsString::from(value)])
    .collect()
}

fn git_output<I, S>(dir: &Path, args: I) -> Result<Output, GitError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_output_limited(dir, args, MAX_GIT_OUTPUT_BYTES)
}

fn git_output_limited<I, S>(dir: &Path, args: I, limit: usize) -> Result<Output, GitError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let mut command = Command::new("git");
    command
        .current_dir(git_child_path(dir))
        .env_clear()
        .envs(git_environment())
        .args(git_config_overrides(dir))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|_| GitError::GitFailed)?;
    let stdout = child.stdout.take().ok_or(GitError::GitFailed)?;
    let stderr = child.stderr.take().ok_or(GitError::GitFailed)?;
    let (sender, receiver) = mpsc::channel();
    let stdout_reader = read_limited(stdout, limit, true, sender.clone());
    let stderr_reader = read_limited(stderr, limit, false, sender);
    let mut too_large = false;
    for _ in 0..2 {
        let (_, _, exceeded) = match receiver.recv() {
            Ok(Ok(value)) => value,
            Ok(Err(error)) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(error);
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(GitError::GitFailed);
            }
        };
        if exceeded && !too_large {
            too_large = true;
            let _ = child.kill();
        }
    }
    let status = child.wait().map_err(|_| GitError::GitFailed)?;
    let stdout = stdout_reader
        .join()
        .map_err(|_| GitError::GitFailed)??
        .unwrap_or_default();
    let stderr = stderr_reader
        .join()
        .map_err(|_| GitError::GitFailed)??
        .unwrap_or_default();
    if too_large {
        return Err(GitError::OutputTooLarge);
    }
    Ok(Output {
        status,
        stdout,
        stderr,
    })
}

/// Git for Windows expects conventional drive/UNC paths at process boundaries.
/// Keep verbatim paths inside this core for filesystem validation and identity,
/// and strip only the Win32 extended-length prefix before invoking Git.
#[cfg(windows)]
fn git_child_path(path: &Path) -> PathBuf {
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    const VERBATIM_PREFIX: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const VERBATIM_UNC_PREFIX: [u16; 8] = [
        b'\\' as u16,
        b'\\' as u16,
        b'?' as u16,
        b'\\' as u16,
        b'U' as u16,
        b'N' as u16,
        b'C' as u16,
        b'\\' as u16,
    ];

    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.starts_with(&VERBATIM_UNC_PREFIX) {
        let mut conventional = vec![b'\\' as u16, b'\\' as u16];
        conventional.extend_from_slice(&wide[VERBATIM_UNC_PREFIX.len()..]);
        PathBuf::from(OsString::from_wide(&conventional))
    } else if wide.starts_with(&VERBATIM_PREFIX)
        && wide.len() >= VERBATIM_PREFIX.len() + 3
        && wide[VERBATIM_PREFIX.len() + 1] == b':' as u16
        && wide[VERBATIM_PREFIX.len() + 2] == b'\\' as u16
    {
        PathBuf::from(OsString::from_wide(&wide[VERBATIM_PREFIX.len()..]))
    } else {
        path.to_path_buf()
    }
}

#[cfg(not(windows))]
fn git_child_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

/// The environment every `git` this core runs is given, and nothing else.
///
/// The two config variables are the point: `git worktree add` checks a tree
/// out, and a checkout runs whatever `filter.<name>.smudge` the *config* names,
/// with `core.hooksPath=/dev/null` doing nothing about it. Excluding the system
/// and global config files means a filter, an alias, a credential helper or an
/// `includeIf` planted there cannot turn creating a worktree into running a
/// command.
///
/// A filter defined in the repository's own `.git/config` still runs: git has
/// no switch that turns filters off, and overriding the names found there
/// breaks the legitimate ones (git-lfs is a process filter). That trust is the
/// same one `git status` already places in a checkout the user opened.
fn git_environment() -> Vec<(String, String)> {
    let mut environment: Vec<(String, String)> = ["PATH", "HOME"]
        .into_iter()
        .chain(if cfg!(windows) {
            vec!["SystemRoot", "TEMP", "TMP"]
        } else {
            Vec::new()
        })
        .filter_map(|key| {
            std::env::var(key)
                .ok()
                .map(|value| (key.to_owned(), git_child_environment_value(key, &value)))
        })
        .collect();
    environment.push(("GIT_CONFIG_NOSYSTEM".to_owned(), "1".to_owned()));
    environment.push((
        "GIT_CONFIG_GLOBAL".to_owned(),
        if cfg!(windows) { "NUL" } else { "/dev/null" }.to_owned(),
    ));
    environment
}

/// Normalize only individual filesystem-path environment values before they
/// cross into Git for Windows. PATH is a search list, not a single path, and
/// must remain byte-for-byte unchanged (PATHEXT is not allowlisted either).
fn git_child_environment_value(key: &str, value: &str) -> String {
    match key {
        "HOME" | "USERPROFILE" | "APPDATA" | "LOCALAPPDATA" | "PROGRAMDATA" | "WINDIR"
        | "SystemRoot" | "COMSPEC" | "TEMP" | "TMP" => git_child_path(Path::new(value))
            .to_string_lossy()
            .into_owned(),
        _ => value.to_owned(),
    }
}

fn read_limited<R: Read + Send + 'static>(
    mut reader: R,
    limit: usize,
    is_stdout: bool,
    sender: mpsc::Sender<ReadResult>,
) -> ReadHandle {
    thread::spawn(move || {
        let mut bytes = Vec::new();
        let mut buffer = [0_u8; 8192];
        loop {
            let read = match reader.read(&mut buffer) {
                Ok(read) => read,
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(_) => {
                    // The sibling pipe may stay open indefinitely. Notify the
                    // owner immediately so it can kill and reap the child.
                    let _ = sender.send(Err(GitError::GitFailed));
                    return Err(GitError::GitFailed);
                }
            };
            if read == 0 {
                break;
            }
            let remaining = limit.saturating_sub(bytes.len());
            let copied = read.min(remaining);
            bytes.extend_from_slice(&buffer[..copied]);
            if copied != read {
                sender
                    .send(Ok((is_stdout, bytes, true)))
                    .map_err(|_| GitError::GitFailed)?;
                return Ok(None);
            }
        }
        sender
            .send(Ok((is_stdout, bytes.clone(), false)))
            .map_err(|_| GitError::GitFailed)?;
        Ok(Some(bytes))
    })
}

fn git_bytes<I, S>(dir: &Path, args: I) -> Result<Vec<u8>, GitError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_bytes_limited(dir, args, MAX_GIT_OUTPUT_BYTES)
}

fn git_bytes_limited<I, S>(dir: &Path, args: I, limit: usize) -> Result<Vec<u8>, GitError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let output = git_output_limited(dir, args, limit)?;
    if output.status.success() {
        Ok(output.stdout)
    } else {
        Err(GitError::GitFailed)
    }
}

fn git_text<I, S>(dir: &Path, args: I) -> Result<String, GitError>
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    let value = git_bytes(dir, args)?;
    let text = std::str::from_utf8(&value).map_err(|_| GitError::GitFailed)?;
    Ok(text.trim_end_matches(['\r', '\n']).to_owned())
}

fn git_status<I, S>(dir: &Path, args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    git_output(dir, args).is_ok_and(|output| output.status.success())
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct TestRepo {
        path: PathBuf,
    }

    impl TestRepo {
        fn new() -> Self {
            Self::new_in(&std::env::temp_dir())
        }

        fn new_in(parent: &Path) -> Self {
            static COUNTER: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let path = parent.join(format!(
                "gajae-core-git-test-{}-{}-{}",
                std::process::id(),
                COUNTER.fetch_add(1, std::sync::atomic::Ordering::Relaxed),
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir(&path).unwrap();
            // Canonicalize so expected paths match git's canonical worktree
            // output (macOS resolves /var -> /private/var).
            let path = std::fs::canonicalize(&path).unwrap();
            assert!(
                Command::new("git")
                    .args(["init", "--quiet"])
                    .current_dir(&path)
                    .status()
                    .unwrap()
                    .success()
            );
            std::fs::write(path.join("tracked.txt"), "before\n").unwrap();
            assert!(
                Command::new("git")
                    .args(["add", "tracked.txt"])
                    .current_dir(&path)
                    .status()
                    .unwrap()
                    .success()
            );
            assert!(
                Command::new("git")
                    .args([
                        "-c",
                        "user.name=Gajae Test",
                        "-c",
                        "user.email=gajae@example.test",
                        "commit",
                        "--quiet",
                        "-m",
                        "initial",
                    ])
                    .current_dir(&path)
                    .status()
                    .unwrap()
                    .success()
            );
            Self { path }
        }
    }

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn validate_workdir_canonicalizes_git_reported_top_level_before_comparing() {
        let repo = TestRepo::new();
        let canonical = std::fs::canonicalize(&repo.path).unwrap();
        let reported = git_text(&canonical, ["rev-parse", "--show-toplevel"]).unwrap();
        let reported = PathBuf::from(reported);

        assert!(reported.is_absolute());
        assert_eq!(canonicalize_git_toplevel(&reported).unwrap(), canonical);
        assert_eq!(validate_workdir(&repo.path).unwrap(), canonical);
    }

    #[cfg(windows)]
    #[test]
    fn canonicalize_git_toplevel_normalizes_verbatim_and_conventional_windows_paths() {
        let repo = TestRepo::new();
        let canonical = std::fs::canonicalize(&repo.path).unwrap();
        let text = canonical.to_string_lossy();
        let conventional = if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            PathBuf::from(format!(r"\\{unc}"))
        } else if let Some(drive) = text.strip_prefix(r"\\?\") {
            PathBuf::from(drive)
        } else {
            panic!("Windows canonicalize should return a verbatim path: {text}");
        };

        assert_ne!(canonical, conventional);
        assert_eq!(canonicalize_git_toplevel(&conventional).unwrap(), canonical);
        assert_eq!(validate_workdir(&repo.path).unwrap(), canonical);
    }

    fn request_frame(length: usize) -> Vec<u8> {
        let mut request = json!({
            "protocolVersion": 1,
            "kind": "request",
            "id": "frame-test",
            "method": "unknown",
            "params": {"padding": ""},
        });
        let empty_length = serde_json::to_vec(&request).unwrap().len();
        request["params"]["padding"] = Value::String("x".repeat(length - empty_length));
        let frame = serde_json::to_vec(&request).unwrap();
        assert_eq!(frame.len(), length);
        frame
    }

    #[test]
    fn create_reports_stage_for_initial_worktree_list_failure() {
        let repo = TestRepo::new();
        let params = json!({
            "jobId": "job-1",
            "branch": "job/job-1",
            "path": repo.path.join(".gjc-worktrees/job-1"),
        });
        std::fs::remove_dir_all(repo.path.join(".git")).unwrap();

        let error = create(&repo.path, &params).unwrap_err();
        assert_eq!(error.code(), "git_failed");
        assert_eq!(error.stage(), Some("worktree.create.list"));
    }

    #[test]
    fn worktree_create_stage_mapping_tags_initial_list_failure_and_preserves_other_errors() {
        let list_error = git_failed_at(GitError::GitFailed, "worktree.create.list");
        assert_eq!(list_error.code(), "git_failed");
        assert_eq!(list_error.stage(), Some("worktree.create.list"));

        let lookup_error = git_failed_at(GitError::GitFailed, "worktree.create.lookup");
        assert_eq!(lookup_error.code(), "git_failed");
        assert_eq!(lookup_error.stage(), Some("worktree.create.lookup"));

        for error in [
            GitError::InvalidPath,
            GitError::NotRepository,
            GitError::OutputTooLarge,
            GitError::NotManagedWorktree,
        ] {
            let mapped = git_failed_at(error, "worktree.create.list");
            assert_eq!(mapped.code(), error.code());
            assert_eq!(mapped.stage(), None);
        }

        let unknown_stage = git_failed_at(GitError::GitFailed, "arbitrary.detail");
        assert_eq!(unknown_stage.code(), "git_failed");
        assert_eq!(unknown_stage.stage(), None);
    }

    #[test]
    fn semantic_git_error_serializes_only_allowlisted_stages() {
        for stage in [
            "worktree.create.base_lookup",
            "worktree.create.add",
            "worktree.create.list",
            "worktree.create.lookup",
        ] {
            let error = GitError::GitFailedAt(stage);
            assert_eq!(error.code(), "git_failed");
            assert_eq!(error.stage(), Some(stage));
            assert_eq!(
                serde_json::to_value(Error::from(error)).unwrap(),
                json!({"code": "git_failed", "stage": stage})
            );
        }
        for error in [
            GitError::GitFailed,
            GitError::GitFailedAt("/private/repository"),
            GitError::GitFailedAt("worktree.create.add extra detail"),
            GitError::GitFailedAt(""),
        ] {
            assert_eq!(error.stage(), None);
            assert_eq!(
                serde_json::to_value(Error::from(error)).unwrap(),
                json!({"code": "git_failed"})
            );
        }
        assert_eq!(
            serde_json::to_value(Error::from(GitError::InvalidPath)).unwrap(),
            json!({"code": "invalid_path"})
        );
    }

    fn porcelain_item(path: PathBuf, prunable: bool) -> Worktree {
        Worktree {
            path,
            head: "deadbeef".into(),
            branch: Some("refs/heads/job/job-1".into()),
            locked: false,
            prunable,
        }
    }

    #[test]
    fn normalized_managed_paths_have_stable_identity_and_preserve_missing_entries() {
        let repo = TestRepo::new();
        let root = repo.path.join(".gjc-worktrees");
        let path = root.join("job-1");
        let missing =
            normalize_managed_worktree(&root, porcelain_item(path.clone(), true)).unwrap();
        assert!(missing.prunable);
        assert_eq!(missing.path.as_os_str(), path.as_os_str());
        #[cfg(windows)]
        let ordinary = {
            let text = path.to_str().unwrap();
            if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
                PathBuf::from(format!(r"\\{unc}"))
            } else {
                PathBuf::from(text.strip_prefix(r"\\?\").unwrap())
            }
        };
        #[cfg(windows)]
        {
            let missing_ordinary =
                normalize_managed_worktree(&root, porcelain_item(ordinary.clone(), true)).unwrap();
            assert!(missing_ordinary.prunable);
            assert_eq!(missing_ordinary.path.as_os_str(), path.as_os_str());
        }
        std::fs::create_dir_all(&path).unwrap();
        let existing =
            normalize_managed_worktree(&root, porcelain_item(path.join(""), false)).unwrap();
        assert_eq!(existing.path.as_os_str(), path.as_os_str());
        assert_eq!(existing.branch.as_deref(), Some("refs/heads/job/job-1"));
        assert_eq!(existing.head, "deadbeef");
        assert!(!existing.prunable);
        #[cfg(windows)]
        {
            assert_eq!(
                normalize_managed_worktree(&root, porcelain_item(ordinary, false))
                    .unwrap()
                    .path
                    .as_os_str(),
                path.as_os_str()
            );
        }
    }

    #[test]
    fn normalized_managed_paths_reject_outside_nested_relative_and_control_paths() {
        let repo = TestRepo::new();
        let root = repo.path.join(".gjc-worktrees");
        std::fs::create_dir_all(&root).unwrap();
        for path in [
            repo.path.join("outside"),
            root.join("nested/job-1"),
            root.join("../outside"),
            root.join("bad name"),
            root.join("bad\nname"),
            root.join("bad\0name"),
            PathBuf::from("job-1"),
            root.clone(),
        ] {
            assert!(
                normalize_managed_worktree(&root, porcelain_item(path.clone(), true)).is_none(),
                "accepted {path:?}"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn normalized_managed_paths_reject_symlink_leaves_and_redirected_root() {
        use std::os::unix::fs::symlink;
        let repo = TestRepo::new();
        let root = repo.path.join(".gjc-worktrees");
        let outside = repo.path.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(root.join("job-2")).unwrap();
        for target in [&outside, &root.join("job-2"), &repo.path.join("missing")] {
            let alias = root.join("job-1");
            symlink(target, &alias).unwrap();
            assert!(
                normalize_managed_worktree(&root, porcelain_item(alias.clone(), true)).is_none()
            );
            std::fs::remove_file(alias).unwrap();
        }
        std::fs::remove_dir_all(&root).unwrap();
        symlink(&outside, &root).unwrap();
        assert!(
            normalize_managed_worktree(&root, porcelain_item(root.join("job-1"), true)).is_none()
        );
        assert!(managed_root(&repo.path).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn git_child_path_converts_verbatim_drive_and_unc_paths_only() {
        assert_eq!(
            git_child_path(Path::new(r"\\?\C:\repo\worktree")),
            PathBuf::from(r"C:\repo\worktree")
        );
        assert_eq!(
            git_child_path(Path::new(r"\\?\UNC\server\share\repo\worktree")),
            PathBuf::from(r"\\server\share\repo\worktree")
        );
        let volume = Path::new(r"\\?\Volume{01234567-89ab-cdef-0123-456789abcdef}\repo");
        assert_eq!(git_child_path(volume), volume);
    }

    #[cfg(windows)]
    #[test]
    fn create_and_list_accept_verbatim_and_conventional_worktree_paths() {
        let workspace = std::env::current_dir().unwrap();
        let repo = TestRepo::new_in(&workspace);
        let canonical = repo.path.join(".gjc-worktrees/job-1");
        let conventional = git_child_path(&canonical);
        assert_ne!(canonical, conventional);

        let params = |path: PathBuf| {
            json!({
                "jobId": "job-1",
                "branch": "job/job-1",
                "path": path,
            })
        };
        let created = create(&repo.path, &params(canonical.clone())).unwrap();
        assert_eq!(created["created"], true);
        assert_eq!(created["path"], json!(canonical));

        let existing = create(&repo.path, &params(conventional)).unwrap();
        assert_eq!(existing["created"], false);
        assert_eq!(existing["path"], json!(canonical));

        let mut stream = Vec::new();
        let result = list(&repo.path, "list-test", &json!({}), &mut stream).unwrap();
        assert_eq!(result["count"], 1);
        assert_eq!(stream[0]["item"]["path"], json!(canonical));
    }

    #[cfg(windows)]
    fn create_directory_junction(link: &Path, target: &Path) {
        // Rust canonicalize returns verbatim `\\?\` paths on Windows. The
        // cmd.exe `mklink` builtin expects conventional drive/UNC paths.
        let cmd_path = |path: &Path| {
            let path = path.to_string_lossy();
            if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
                format!(r"\\{unc}")
            } else if let Some(drive) = path.strip_prefix(r"\\?\") {
                drive.to_owned()
            } else {
                path.into_owned()
            }
        };
        let command = format!("mklink /J \"{}\" \"{}\"", cmd_path(link), cmd_path(target));
        let output = Command::new("cmd").arg("/C").arg(command).output().unwrap();
        assert!(
            output.status.success(),
            "mklink /J failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    #[cfg(windows)]
    #[test]
    fn normalized_managed_paths_reject_windows_junctions_at_root_and_existing_prefixes() {
        // The Windows runner's TEMP may be a different volume from its
        // workspace. Junctions require local volume paths, so keep the link
        // and target under the checkout's local working directory.
        let workspace = std::env::current_dir().unwrap();
        let repo = TestRepo::new_in(&workspace);
        let root = repo.path.join(".gjc-worktrees");
        let outside = repo.path.join("outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let leaf = root.join("job-1");
        create_directory_junction(&leaf, &outside);
        assert!(reject_path_redirections(&leaf).is_err());
        assert!(normalize_managed_worktree(&root, porcelain_item(leaf.clone(), true)).is_none());
        assert!(registered(&repo.path, "job-1", "job/job-1", &leaf).is_err());
        std::fs::remove_dir(&leaf).unwrap();

        let redirected_parent = root.join("redirected-parent");
        create_directory_junction(&redirected_parent, &outside);
        let missing_descendant = redirected_parent.join("job-2");
        assert!(reject_path_redirections(&missing_descendant).is_err());
        assert!(
            normalize_managed_worktree(&root, porcelain_item(missing_descendant.clone(), true))
                .is_none()
        );
        assert!(registered(&repo.path, "job-2", "job/job-2", &missing_descendant).is_err());
        std::fs::remove_dir(&redirected_parent).unwrap();

        std::fs::remove_dir(&root).unwrap();
        create_directory_junction(&root, &outside);
        let redirected_leaf = root.join("job-3");
        assert!(managed_root(&repo.path).is_err());
        assert!(reject_path_redirections(&redirected_leaf).is_err());
        assert!(
            normalize_managed_worktree(&root, porcelain_item(redirected_leaf.clone(), true))
                .is_none()
        );
        assert!(registered(&repo.path, "job-3", "job/job-3", &redirected_leaf).is_err());
        std::fs::remove_dir(&root).unwrap();
    }

    #[test]
    fn diff_returns_patch_chunks_for_a_managed_worktree() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        let params = json!({
            "jobId": "job-1",
            "branch": "job/job-1",
            "path": path,
        });
        let created = create(&repo.path, &params).unwrap();
        let mut list_stream = Vec::new();
        let list_result = list(&repo.path, "list-test", &json!({}), &mut list_stream).unwrap();
        assert_eq!(list_result["count"], 1);
        assert_eq!(list_stream[0]["item"]["jobId"], "job-1");
        assert_eq!(list_stream[0]["item"]["path"], path.to_str().unwrap());
        std::fs::write(path.join("tracked.txt"), "after\n").unwrap();

        let mut stream = Vec::new();
        let result = diff(
            &repo.path,
            "diff-test",
            &json!({
                "jobId": "job-1",
                "branch": "job/job-1",
                "path": path,
                "mode": "base",
                "baseCommit": created["worktree"]["head"],
            }),
            &mut stream,
        )
        .unwrap();

        assert_eq!(result["chunks"], 1);
        let patch = STANDARD
            .decode(stream[0]["data"].as_str().unwrap())
            .unwrap();
        assert!(patch.starts_with(b"diff --git "));
        assert!(
            patch
                .windows(b"-before".len())
                .any(|part| part == b"-before")
        );
        assert!(patch.windows(b"+after".len()).any(|part| part == b"+after"));
    }

    #[test]
    fn diff_rejects_options_as_base_commits_without_writing_files() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        create(
            &repo.path,
            &json!({"jobId":"job-1", "branch":"job/job-1", "path":path}),
        )
        .unwrap();
        std::fs::write(path.join("tracked.txt"), "after\n").unwrap();
        let outside = repo.path.join("must-not-overwrite.txt");
        std::fs::write(&outside, "preserve me\n").unwrap();
        let result = diff(
            &repo.path,
            "malicious-base",
            &json!({
                "jobId":"job-1", "branch":"job/job-1", "path":path,
                "mode":"base", "baseCommit":format!("--output={}", outside.display()),
            }),
            &mut Vec::new(),
        );
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), "preserve me\n");
        assert!(matches!(result, Err(GitError::InvalidRequest)));
    }

    #[test]
    fn refresh_replays_job_commits_onto_the_current_base() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        let params = json!({"jobId":"job-1", "branch":"job/job-1", "path":path});
        create(&repo.path, &params).unwrap();
        commit_in(&path, "job.txt", "job work");
        commit_in(&repo.path, "main.txt", "upstream work");

        let refreshed = refresh(&repo.path, &params).unwrap();
        assert_eq!(refreshed["refreshed"], true);
        let base = git_text(&repo.path, ["rev-parse", "HEAD"]).unwrap();
        assert_eq!(refreshed["baseCommit"], base);
        assert_eq!(git_text(&path, ["rev-parse", "HEAD^"]).unwrap(), base);
        assert_eq!(
            std::fs::read_to_string(path.join("job.txt")).unwrap(),
            "job work\n"
        );
        assert!(path.join("main.txt").exists());

        // The branch now contains the base: a second refresh has nothing to do.
        let again = refresh(&repo.path, &params).unwrap();
        assert_eq!(again["refreshed"], false);
    }

    #[test]
    fn refresh_refuses_a_dirty_tree_and_aborts_a_conflicted_rebase() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        let params = json!({"jobId":"job-1", "branch":"job/job-1", "path":path});
        create(&repo.path, &params).unwrap();
        std::fs::write(path.join("tracked.txt"), "dirty\n").unwrap();
        assert!(matches!(
            refresh(&repo.path, &params),
            Err(GitError::DirtyWorktree)
        ));
        std::fs::write(path.join("tracked.txt"), "before\n").unwrap();

        // Both sides rewrite the same line, so the replay cannot apply.
        commit_in(&path, "tracked.txt", "job edit");
        commit_in(&repo.path, "tracked.txt", "upstream edit");
        let before = git_text(&path, ["rev-parse", "HEAD"]).unwrap();
        assert!(matches!(
            refresh(&repo.path, &params),
            Err(GitError::RefreshConflict)
        ));
        assert_eq!(git_text(&path, ["rev-parse", "HEAD"]).unwrap(), before);
        // The abort restored a clean checkout with no rebase left in progress.
        assert!(
            git_bytes(&path, ["status", "--porcelain=v1"])
                .unwrap()
                .is_empty()
        );
    }

    fn branch_exists(repo: &TestRepo, branch: &str) -> bool {
        git_status(
            &repo.path,
            [
                "show-ref",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ],
        )
    }

    fn commit_in(dir: &Path, file: &str, message: &str) {
        std::fs::write(dir.join(file), format!("{message}\n")).unwrap();
        for args in [
            vec!["add", file],
            vec![
                "-c",
                "user.name=Gajae Test",
                "-c",
                "user.email=gajae@example.test",
                "commit",
                "--quiet",
                "-m",
                message,
            ],
        ] {
            assert!(
                Command::new("git")
                    .args(args)
                    .current_dir(dir)
                    .status()
                    .unwrap()
                    .success()
            );
        }
    }

    #[test]
    fn prune_preserves_ignored_files_and_reaps_a_branch_with_nothing_of_its_own() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        let params = json!({"jobId":"job-1", "branch":"job/job-1", "path":path, "confirmed":true});
        create(&repo.path, &params).unwrap();
        std::fs::write(repo.path.join(".git/info/exclude"), ".env\n").unwrap();
        std::fs::write(path.join(".env"), "local-only-value\n").unwrap();
        let result = prune(&repo.path, &params);
        assert!(
            path.join(".env").exists(),
            "ignored user data must survive pruning"
        );
        assert!(matches!(result, Err(GitError::DirtyWorktree)));
        std::fs::remove_file(path.join(".env")).unwrap();
        let pruned = prune(&repo.path, &params).unwrap();
        assert_eq!(pruned["pruned"], true);
        assert!(!path.exists());
        // The branch still pointed at the base commit, which main holds: a ref
        // to nothing of its own is noise, and it goes with the worktree.
        assert_eq!(pruned["branchRetained"], false);
        assert!(!branch_exists(&repo, "job/job-1"));
    }

    #[test]
    fn prune_retains_a_branch_whose_commits_exist_nowhere_else() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        let params = json!({"jobId":"job-1", "branch":"job/job-1", "path":path, "confirmed":true});
        create(&repo.path, &params).unwrap();
        commit_in(&path, "work.txt", "unlanded work");
        let pruned = prune(&repo.path, &params).unwrap();
        assert_eq!(pruned["pruned"], true);
        assert!(!path.exists());
        assert_eq!(
            pruned["branchRetained"], true,
            "unlanded commits are evidence, not noise"
        );
        assert!(branch_exists(&repo, "job/job-1"));
    }

    #[test]
    fn reap_deletes_orphaned_job_refs_whose_commits_landed_and_keeps_the_rest() {
        let repo = TestRepo::new();
        // job-empty: created and its worktree removed by hand; the ref points
        // at the base commit main already holds.
        let empty = repo.path.join(".gjc-worktrees/job-empty");
        create(
            &repo.path,
            &json!({"jobId":"job-empty", "branch":"job/job-empty", "path":empty}),
        )
        .unwrap();
        // job-landed: committed on the branch, merged into main, worktree gone.
        let landed = repo.path.join(".gjc-worktrees/job-landed");
        create(
            &repo.path,
            &json!({"jobId":"job-landed", "branch":"job/job-landed", "path":landed}),
        )
        .unwrap();
        commit_in(&landed, "landed.txt", "landed work");
        // job-unlanded: committed on the branch and nowhere else.
        let unlanded = repo.path.join(".gjc-worktrees/job-unlanded");
        create(
            &repo.path,
            &json!({"jobId":"job-unlanded", "branch":"job/job-unlanded", "path":unlanded}),
        )
        .unwrap();
        commit_in(&unlanded, "orphan.txt", "unlanded work");
        // job-live: its worktree is still registered, whatever its commits.
        let live = repo.path.join(".gjc-worktrees/job-live");
        create(
            &repo.path,
            &json!({"jobId":"job-live", "branch":"job/job-live", "path":live}),
        )
        .unwrap();
        for path in [&empty, &landed, &unlanded] {
            assert!(git_status(
                &repo.path,
                [
                    "worktree",
                    "remove",
                    "--force",
                    "--",
                    path.to_str().unwrap()
                ]
            ));
        }
        assert!(git_status(
            &repo.path,
            ["merge", "--quiet", "--no-edit", "job/job-landed"]
        ));

        let result = reap(&repo.path, &json!({})).unwrap();
        let names = |key: &str| -> Vec<String> {
            result[key]
                .as_array()
                .unwrap()
                .iter()
                .map(|value| value.as_str().unwrap().to_owned())
                .collect()
        };
        let mut reaped = names("reaped");
        reaped.sort();
        assert_eq!(reaped, ["job/job-empty", "job/job-landed"]);
        let mut retained = names("retained");
        retained.sort();
        assert_eq!(retained, ["job/job-live", "job/job-unlanded"]);
        assert!(!branch_exists(&repo, "job/job-empty"));
        assert!(!branch_exists(&repo, "job/job-landed"));
        assert!(branch_exists(&repo, "job/job-unlanded"));
        assert!(branch_exists(&repo, "job/job-live"));
        assert!(live.exists(), "a registered worktree is never touched");

        // A second pass finds nothing new to do and changes nothing.
        let again = reap(&repo.path, &json!({})).unwrap();
        assert!(again["reaped"].as_array().unwrap().is_empty());
        assert!(matches!(
            reap(&repo.path, &json!({"jobId":"job-live"})),
            Err(GitError::InvalidRequest)
        ));
    }

    #[test]
    fn reap_leaves_branches_outside_the_job_namespace_alone() {
        let repo = TestRepo::new();
        assert!(git_status(&repo.path, ["branch", "feature/empty"]));
        assert!(git_status(&repo.path, ["branch", "jobs"]));
        let result = reap(&repo.path, &json!({})).unwrap();
        assert!(result["reaped"].as_array().unwrap().is_empty());
        assert!(result["retained"].as_array().unwrap().is_empty());
        assert!(branch_exists(&repo, "feature/empty"));
        assert!(branch_exists(&repo, "jobs"));
    }

    #[test]
    fn registered_worktree_rejects_a_replaced_git_pointer() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        create(
            &repo.path,
            &json!({"jobId":"job-1", "branch":"job/job-1", "path":path}),
        )
        .unwrap();
        let other = TestRepo::new();
        std::fs::write(
            path.join(".git"),
            format!("gitdir: {}\n", other.path.join(".git").display()),
        )
        .unwrap();
        assert!(matches!(
            registered(&repo.path, "job-1", "job/job-1", &path),
            Err(GitError::NotManagedWorktree)
        ));
        assert!(matches!(
            create(
                &repo.path,
                &json!({"jobId":"job-1", "branch":"job/job-1", "path":path})
            ),
            Err(GitError::NotManagedWorktree)
        ));
    }

    #[test]
    fn newline_porcelain_rejects_an_injected_managed_entry() {
        let root = PathBuf::from("/repo/.gjc-worktrees");
        let output = b"worktree /repo/.gjc-worktrees/unsafe\nworktree /repo/.gjc-worktrees/job-1\nHEAD deadbeef\nbranch refs/heads/job/job-1\n\n";
        let entries = parse_newline_worktrees(output.to_vec()).unwrap();
        assert!(entries.is_empty());
        assert!(is_managed_worktree_path(
            &root,
            Path::new("/repo/.gjc-worktrees/job-1")
        ));
    }
    #[test]
    fn newline_porcelain_rejects_double_newline_injected_managed_entry() {
        let repo = TestRepo::new();
        let injected_path = repo.path.join(".gjc-worktrees/job-1");
        std::fs::create_dir_all(&injected_path).unwrap();
        let output = format!(
            "worktree /unsafe\n\nworktree {}\nHEAD deadbeef\nbranch refs/heads/job/job-1\n\n",
            injected_path.display()
        );
        let entries = parse_newline_worktrees(output.as_bytes().to_vec()).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[1].path, injected_path);
        assert!(
            parse_registered_newline_worktrees(&repo.path, output.into_bytes())
                .unwrap()
                .is_empty()
        );
    }
    #[test]
    fn newline_porcelain_rejects_forged_registered_worktree_pointer() {
        let repo = TestRepo::new();
        let registered_path = repo.path.join(".gjc-worktrees/registered");
        create(
            &repo.path,
            &json!({
                "jobId": "registered",
                "branch": "job/registered",
                "path": registered_path,
            }),
        )
        .unwrap();

        let forged_path = repo.path.join(".gjc-worktrees/job-1");
        std::fs::create_dir_all(&forged_path).unwrap();
        std::fs::copy(registered_path.join(".git"), forged_path.join(".git")).unwrap();
        let output = format!(
            "worktree /unsafe\n\nworktree {}\nHEAD deadbeef\nbranch refs/heads/job/job-1\n\n",
            forged_path.display()
        );

        assert!(
            parse_registered_newline_worktrees(&repo.path, output.into_bytes())
                .unwrap()
                .is_empty()
        );
    }

    #[test]
    fn newline_porcelain_accepts_registered_managed_worktree() {
        let repo = TestRepo::new();
        let path = repo.path.join(".gjc-worktrees/job-1");
        create(
            &repo.path,
            &json!({
                "jobId": "job-1",
                "branch": "job/job-1",
                "path": path,
            }),
        )
        .unwrap();
        let output = format!(
            "worktree {}\nHEAD deadbeef\nbranch refs/heads/job/job-1\n\n",
            path.display()
        );
        let entries = parse_registered_newline_worktrees(&repo.path, output.into_bytes()).unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].path, path);
    }

    #[test]
    fn git_config_overrides_name_only_the_directory_git_runs_in() {
        let overrides: Vec<String> = git_config_overrides(Path::new("/mounted/checkout"))
            .into_iter()
            .map(|value| value.to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            overrides
                .iter()
                .filter(|value| value.as_str() == "-c")
                .count(),
            5
        );
        assert!(
            overrides.contains(&"safe.directory=/mounted/checkout".to_owned()),
            "a checkout owned by the mount user must still be readable"
        );
        assert!(!overrides.iter().any(|value| value == "safe.directory=*"));
    }

    #[test]
    fn git_environment_is_an_allowlist_that_excludes_system_and_global_config() {
        let environment = git_environment();
        assert!(environment.iter().all(|(key, _)| matches!(
            key.as_str(),
            "PATH"
                | "HOME"
                | "SystemRoot"
                | "TEMP"
                | "TMP"
                | "GIT_CONFIG_NOSYSTEM"
                | "GIT_CONFIG_GLOBAL"
        )));
        // A checkout runs the smudge filters the config names, and hooksPath
        // does nothing about that: a filter planted in the system or global
        // config would run when a managed worktree is created.
        assert_eq!(
            environment
                .iter()
                .find(|(key, _)| key == "GIT_CONFIG_NOSYSTEM")
                .map(|(_, value)| value.as_str()),
            Some("1")
        );
        assert!(
            environment
                .iter()
                .any(|(key, value)| key == "GIT_CONFIG_GLOBAL" && !value.is_empty())
        );
    }

    #[cfg(windows)]
    #[test]
    fn git_child_environment_normalizes_paths_but_not_search_lists() {
        let verbatim = r"\\?\C:\Users\runner\AppData";
        let conventional = r"C:\Users\runner\AppData";
        for key in [
            "HOME",
            "USERPROFILE",
            "APPDATA",
            "LOCALAPPDATA",
            "PROGRAMDATA",
            "WINDIR",
            "SystemRoot",
            "COMSPEC",
            "TEMP",
            "TMP",
        ] {
            assert_eq!(
                git_child_environment_value(key, verbatim),
                conventional,
                "{key} is a single filesystem path"
            );
        }
        for key in ["PATH", "PATHEXT"] {
            assert_eq!(
                git_child_environment_value(key, verbatim),
                verbatim,
                "{key} must not be treated as a single filesystem path"
            );
        }
    }

    #[test]
    fn a_filter_in_the_users_gitconfig_is_not_visible_to_this_core() {
        // `core.hooksPath=/dev/null` disables hooks, not checkout filters: a
        // `filter.<name>.smudge` in the user's own gitconfig runs when
        // `git worktree add` checks the tree out. The config this core's git
        // reads must therefore not include it.
        let repo = TestRepo::new();
        let home = repo.path.join("fake-home");
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(
            home.join(".gitconfig"),
            "[filter \"hostile\"]\n\tsmudge = sh -c 'touch /tmp/gajae-smudge-ran && cat'\n",
        )
        .unwrap();

        let read_filter = |environment: Vec<(String, String)>| {
            let child_home = git_child_environment_value("HOME", &home.to_string_lossy());
            let mut command = std::process::Command::new("git");
            command
                .current_dir(git_child_path(&repo.path))
                .env_clear()
                .envs(environment)
                .env("HOME", child_home)
                .args(["config", "--get", "filter.hostile.smudge"]);
            let output = command.output().unwrap();
            String::from_utf8_lossy(&output.stdout).trim().to_owned()
        };

        // The fixture is real: a git that reads the user's gitconfig finds it.
        let unguarded: Vec<(String, String)> = git_environment()
            .into_iter()
            .filter(|(key, _)| key != "GIT_CONFIG_GLOBAL")
            .collect();
        assert!(read_filter(unguarded).contains("gajae-smudge-ran"));

        assert_eq!(read_filter(git_environment()), "");
    }

    #[test]
    fn frame_at_64_kib_is_accepted() {
        let repo = TestRepo::new();
        let mut input = request_frame(MAX_FRAME_BYTES);
        input.push(b'\n');
        assert!(run(&repo.path, Cursor::new(input), Vec::new()));
    }

    #[test]
    fn frame_over_64_kib_is_rejected() {
        let repo = TestRepo::new();
        let mut input = request_frame(MAX_FRAME_BYTES + 1);
        input.push(b'\n');
        assert!(!run(&repo.path, Cursor::new(input), Vec::new()));
    }

    #[test]
    fn unterminated_frame_is_rejected() {
        let repo = TestRepo::new();
        assert!(!run(&repo.path, Cursor::new(b"{".to_vec()), Vec::new()));
    }

    #[test]
    fn read_limit_reports_overflow_without_returning_truncated_output() {
        let (sender, receiver) = mpsc::channel();
        let reader = read_limited(Cursor::new(b"12345".to_vec()), 4, true, sender);
        assert_eq!(
            receiver.recv().unwrap().unwrap(),
            (true, b"1234".to_vec(), true)
        );
        assert_eq!(reader.join().unwrap().unwrap(), None);
    }

    #[test]
    fn a_failed_pipe_reader_notifies_the_waiter_while_the_other_pipe_is_open() {
        struct FailedReader;
        impl Read for FailedReader {
            fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
                Err(std::io::Error::other("failed pipe read"))
            }
        }
        let (sender, receiver) = mpsc::channel();
        let reader = read_limited(FailedReader, 32, true, sender.clone());
        assert!(matches!(reader.join().unwrap(), Err(GitError::GitFailed)));
        assert!(matches!(receiver.try_recv(), Ok(Err(GitError::GitFailed))));
        drop(sender);
    }

    #[test]
    fn interrupted_pipe_reads_retry_without_losing_output() {
        struct InterruptedReader {
            interrupted: bool,
            remaining: Cursor<Vec<u8>>,
        }
        impl Read for InterruptedReader {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                if !self.interrupted {
                    self.interrupted = true;
                    return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
                }
                self.remaining.read(buffer)
            }
        }
        let (sender, receiver) = mpsc::channel();
        let reader = read_limited(
            InterruptedReader {
                interrupted: false,
                remaining: Cursor::new(b"ok".to_vec()),
            },
            2,
            true,
            sender,
        );
        assert!(matches!(receiver.recv(), Ok(Ok((true, bytes, false))) if bytes == b"ok"));
        assert_eq!(reader.join().unwrap().unwrap(), Some(b"ok".to_vec()));
    }
}
