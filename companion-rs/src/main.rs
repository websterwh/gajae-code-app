//! Outbound-only agent-desktop companion.
//!
//! Rust port of `app/companion/cua-companion.mjs`, retargeted from CUA
//! Driver to `agent-desktop mcp` as the backing driver, and compiled to a
//! native binary per platform instead of running under Bun's JIT (which is
//! what the AVX2 workaround at the top of the old `.mjs` exists to fight).
//!
//! Desktop commands and explicitly enabled local tools have separate allowlists.

mod driver;
mod install;
mod local;
mod protocol;
mod state;
mod tools;
mod update;

use driver::Driver;
use futures_util::{SinkExt, StreamExt};
use protocol::{Incoming, Outgoing, Readiness, PROTOCOL_VERSION};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::Mutex;
use tokio_tungstenite::tungstenite::{
    client::IntoClientRequest,
    http::{header::USER_AGENT, HeaderValue},
    Message,
};

// Keep the inbound WebSocket pump responsive while expensive desktop calls run.
// Driver calls still serialize over their own MCP connection; independent
// folder requests, ping/close/cancel and result delivery never wait behind it.
const MAX_IN_FLIGHT_CALLS: usize = 8;
const MAX_RECENT_REQUEST_IDS: usize = 8192;
const MAX_REMOTE_CALL_MS: u64 = 180_000;

#[derive(Default)]
struct RecentRequestIds {
    seen: HashSet<String>,
    order: VecDeque<String>,
}

impl RecentRequestIds {
    fn insert(&mut self, id: &str) -> bool {
        if !self.seen.insert(id.to_owned()) {
            return false;
        }
        self.order.push_back(id.to_owned());
        if self.order.len() > MAX_RECENT_REQUEST_IDS {
            if let Some(old) = self.order.pop_front() {
                self.seen.remove(&old);
            }
        }
        true
    }
}

// Aborting all remote work when the socket exits is essential: a revoked
// connection may not leave a detached tool invocation running on the desktop.
#[derive(Default)]
struct ActiveCalls(HashMap<String, tokio::task::JoinHandle<()>>);

impl Drop for ActiveCalls {
    fn drop(&mut self) {
        for (_, task) in self.0.drain() {
            task.abort();
        }
    }
}

struct Args {
    server: String,
    pairing_token: Option<String>,
    device_name: String,
    state_path: std::path::PathBuf,
    executable: String,
    help: bool,
    grant_permissions: bool,
    install_agent_desktop: bool,
    local_shell: bool,
    folders: Vec<std::path::PathBuf>,
    update: bool,
    version: bool,
    no_auto_update: bool,
}

const HELP_TEXT: &str = r#"gajae-agent-desktop-companion - outbound-only remote computer-use companion

USAGE:
  agent-desktop-companion --server=<host> --pair=<token> [options]
  agent-desktop-companion --server=<host> [options]        (reconnect with a stored credential)
  agent-desktop-companion --server=<host> --shell    (also allow shell/file access to this machine)
  agent-desktop-companion --install-agent-desktop           (download and install agent-desktop itself)
  agent-desktop-companion --grant-permissions               (macOS/Linux: check/request accessibility access)
  agent-desktop-companion --update                       (update this companion executable)
  agent-desktop-companion --version
  agent-desktop-companion --help

OPTIONS:
  --server=<host>        Required to connect. Bare domain (e.g. gjc.example.com) is
                          expanded to wss://<host>/remote automatically. Pass a full
                          ws://... or wss://... URL instead for a non-default port/path,
                          or ws://localhost for local development (plain ws:// is refused
                          for any other host).

  --pair=<token>         Pairing token from the server's Settings > Automation > Remote
                          devices page. Retried on every connection attempt, not just the
                          first - a stored credential is tried first if one exists, and
                          this token is only consumed as a fallback if that credential is
                          dead (device removed/untrusted too long), or if no credential is
                          stored yet at all. A token-paired device is trusted immediately;
                          a --server-only registration (no --pair) still needs to be
                          Trusted in Settings before it can run anything.
  --name=<name>          Device name shown in the server's device list. Defaults to this
                          machine's hostname.
  --state=<path>         Where the paired device credential is stored. Defaults to this
                          OS's standard config directory.
  --executable=<path>    Path to the agent-desktop CLI. Defaults to a prior
                          --install-agent-desktop's location if one exists, otherwise
                          plain "agent-desktop" (resolved via PATH).
  --install-agent-desktop
                          Downloads the latest agent-desktop release directly from
                          https://github.com/vercel-labs/agent-desktop (no Node/npm
                          required), verifies its published sha256, and installs it
                          under this OS's config directory. Does not require --server
                          or --pair. Once installed, --executable defaults to it
                          automatically - no PATH changes or npm/brew install needed.
  --grant-permissions    Checks current OS automation/accessibility permission state and,
                          if not already granted, performs harmless read-only desktop
                          actions to trigger the OS permission prompts. Does not require
                          --server or --pair; safe to run on its own before pairing, or
                          again later if a tool call ever fails with a permission error.
                          On the normal --server connect path this also runs automatically,
                          exactly once, right after this device is approved in Settings -
                          never before approval.
  --folder=<path>       Allow only local file reads, writes, listing, and search in
                          this absolute directory. Repeat the flag for multiple folders.
                          Folder mode keeps reviewed desktop commands enabled;
                          it disables automatic updates and never enables a shell.
  --shell          Also let the paired app use this machine's shell and files,
                          the way running the GJC CLI here would: local_exec (a shell
                          command), local_read_file, local_write_file,
                          local_list_files and local_search. Off by default and never
                          enabled by any other flag. With --shell, filesystem access
                          is unrestricted by folder grants.
                          Only use it with a server you would trust with this machine:
                          it gives the agent the reach your own terminal has, within
                          the documented command, write, output and timeout caps.
  --update, -u           Download the latest stable companion release for this platform,\n                          verify SHA-256, and replace this executable. Keeps pairing and\n                          agent-desktop installation intact. Stop other instances first.\n  --no-auto-update       Skip the automatic startup update check.\n  --version, -V          Print the companion version.\n  --help                 Show this message.

EXAMPLES:
  agent-desktop-companion --install-agent-desktop
  agent-desktop-companion --server=gjc.example.com --pair=AbCdEf123...
  agent-desktop-companion --server=gjc.example.com
  agent-desktop-companion --grant-permissions
  agent-desktop-companion --server=gjc.example.com --pair=AbCdEf123... --shell
"#;

fn parse_args() -> Args {
    let mut server = String::new();
    let mut pairing_token = None;
    let mut device_name = hostname();
    let mut state_path = state::default_state_path();
    // A prior --install-agent-desktop takes effect with no further flags
    // needed: an explicit --executable (checked below, after this loop)
    // still overrides it.
    let mut executable = install::find_installed()
        .map(|path| path.display().to_string())
        .unwrap_or_else(|| "agent-desktop".to_string());
    let mut help = false;
    let mut grant_permissions = false;
    let mut install_agent_desktop = false;
    let mut local_shell = false;
    let mut folders = Vec::new();
    let mut update = false;
    let mut version = false;
    let mut no_auto_update = false;
    for arg in std::env::args().skip(1) {
        if arg == "--help" || arg == "-h" {
            help = true;
        } else if arg == "--update" || arg == "-u" {
            update = true;
        } else if arg == "--no-auto-update" {
            no_auto_update = true;
        } else if arg == "--version" || arg == "-V" {
            version = true;
        } else if arg == "--grant-permissions" {
            grant_permissions = true;
        } else if arg == "--install-agent-desktop" {
            install_agent_desktop = true;
        } else if arg == "--shell" {
            local_shell = true;
        } else if arg == "--folder" {
            folders.push(std::path::PathBuf::new());
        } else if let Some(value) = arg.strip_prefix("--folder=") {
            folders.push(value.into());
        } else if let Some(value) = arg.strip_prefix("--server=") {
            server = value.to_string();
        } else if let Some(value) = arg.strip_prefix("--pair=") {
            pairing_token = Some(value.to_string());
        } else if let Some(value) = arg.strip_prefix("--name=") {
            device_name = value.to_string();
        } else if let Some(value) = arg.strip_prefix("--state=") {
            state_path = std::path::PathBuf::from(value);
        } else if let Some(value) = arg.strip_prefix("--executable=") {
            executable = value.to_string();
        }
    }
    Args {
        server,
        pairing_token,
        device_name,
        state_path,
        executable,
        help,
        grant_permissions,
        install_agent_desktop,
        local_shell,
        folders,
        update,
        version,
        no_auto_update,
    }
}

/// Real device hostname, used as the default `--name`. Neither `HOSTNAME`
/// nor `COMPUTERNAME` is set in a typical interactive macOS/Linux shell
/// (confirmed live: every macOS pairing without an explicit `--name` showed
/// up server-side as "unknown-device"), so this shells out to the platform's
/// own hostname lookup instead of relying on environment variables that are
/// mostly a Windows-only convention.
fn hostname() -> String {
    if let Ok(value) = std::env::var("COMPUTERNAME") {
        if !value.trim().is_empty() {
            return value;
        }
    }
    if let Ok(output) = std::process::Command::new("hostname").output() {
        if output.status.success() {
            let name = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if !name.is_empty() {
                return name;
            }
        }
    }
    if let Ok(value) = std::env::var("HOSTNAME") {
        if !value.trim().is_empty() {
            return value;
        }
    }
    "unknown-device".to_string()
}

fn os_label() -> String {
    format!("{} {}", std::env::consts::OS, std::env::consts::ARCH)
}

/// `--server` accepts a bare domain; `wss://` and the `/remote` path are
/// filled in automatically so the user never has to know the wire shape.
/// Pass a full URL instead (non-default port/path, or explicit `ws://` for
/// local development) and it is used as given. Mirrors the equivalent logic
/// in the retired `cua-companion.mjs`.
fn normalize_server_url(server: &str) -> Result<url::Url, String> {
    let candidate = if server.starts_with("ws://") || server.starts_with("wss://") {
        server.to_string()
    } else {
        format!("wss://{server}")
    };
    let mut parsed =
        url::Url::parse(&candidate).map_err(|cause| format!("invalid --server value: {cause}"))?;
    if parsed.path() == "/" || parsed.path().is_empty() {
        parsed.set_path("/remote");
    }
    if parsed.scheme() == "ws" {
        let host = parsed.host_str().unwrap_or("");
        let is_localhost = host == "localhost" || host == "127.0.0.1" || host == "::1";
        if !is_localhost {
            return Err(
                "ws:// is limited to localhost development; use wss:// for any other host."
                    .to_string(),
            );
        }
    }
    Ok(parsed)
}

#[tokio::main]
async fn main() {
    // rustls needs an explicit default crypto provider installed once at
    // startup; without it, the first TLS (wss://) connect panics instead of
    // erroring - only observable by actually making a real wss:// connection.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let args = parse_args();
    if args.help {
        println!("{HELP_TEXT}");
        std::process::exit(0);
    }
    if args.version {
        println!("{}", update::version());
        return;
    }
    if args.update {
        if let Err(cause) = update::run().await {
            eprintln!("[error] {cause}");
            std::process::exit(1);
        }
        return;
    }
    if args.install_agent_desktop {
        match install::install().await {
            Ok(_) => std::process::exit(0),
            Err(cause) => {
                eprintln!("[error] {cause}");
                std::process::exit(1);
            }
        }
    }
    if args.grant_permissions {
        let driver = Arc::new(Driver::new(args.executable.clone()));
        grant_permissions(&driver).await;
        std::process::exit(0);
    }
    if args.server.is_empty() {
        eprintln!("[error] --server is required: pass your Gajae server's address, e.g. --server=gjc.example.com (run with --help for all options).");
        std::process::exit(1);
    }
    if let Err(cause) = normalize_server_url(&args.server) {
        eprintln!("[error] {cause}");
        std::process::exit(1);
    }
    let folders = match local::FolderGrants::new(&args.folders) {
        Ok(folders) => folders,
        Err(cause) => {
            eprintln!("[error] {cause}");
            std::process::exit(1);
        }
    };
    // Update before connecting so an active tool call is never interrupted.
    // A slow or unavailable GitHub must not prevent this companion connecting.
    if !args.no_auto_update && args.folders.is_empty() {
        // Resolve the path before replacing the running image. On Linux
        // /proc/self/exe can point at the deleted inode after replacement.
        let restart_path = std::env::current_exe();
        match tokio::time::timeout(std::time::Duration::from_secs(10), update::run()).await {
            Ok(Ok(true)) => {
                if let Err(cause) = restart_path
                    .map_err(|e| e.to_string())
                    .and_then(|path| update::restart(&path))
                {
                    eprintln!("[warn] Updated, but could not restart: {cause}. Continuing with the current process; restart manually.");
                }
            }
            Ok(Ok(false)) => {}
            Ok(Err(cause)) => eprintln!("[warn] Automatic update skipped: {cause}"),
            Err(_) => eprintln!("[warn] Automatic update check timed out; connecting normally."),
        }
    }
    // No agent-desktop permission probe runs here: this would touch the
    // local machine (and can pop a native OS permission dialog) before the
    // connection is even authenticated, let alone approved. It is deferred
    // to the first post-approval pong inside connect_once instead.
    let driver = Arc::new(Driver::new(args.executable.clone()));
    let state = Arc::new(Mutex::new(state::load(&args.state_path).await));

    loop {
        match connect_once(&args, &driver, &state, &folders).await {
            Ok(()) => {}
            Err(cause) if cause.starts_with("rejected:") => {
                eprintln!("[error] {}", cause.trim_start_matches("rejected:"));
                eprintln!("[error] The server rejected this connection (bad pairing token, or the server itself refused it). Exiting instead of retrying forever against a connection that cannot succeed. If --pair=<token> was used, get a fresh token and try again; otherwise just run with --server again to register.");
                std::process::exit(1);
            }
            Err(cause) => {
                eprintln!("[info] Disconnected ({cause}). Retrying in 2s...");
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    }
}

async fn connect_once(
    args: &Args,
    driver: &Arc<Driver>,
    state: &Arc<Mutex<Option<state::DeviceState>>>,
    folders: &local::FolderGrants,
) -> Result<(), String> {
    // The server may revoke/replace this connection while MCP is still
    // executing a command. Every exit path, including protocol/transport
    // failures, must kill that child before we reconnect or leave.
    let result = connect_once_inner(args, driver, state, folders).await;
    driver.close().await;
    result
}

async fn connect_once_inner(
    args: &Args,
    driver: &Arc<Driver>,
    state: &Arc<Mutex<Option<state::DeviceState>>>,
    folders: &local::FolderGrants,
) -> Result<(), String> {
    let url = normalize_server_url(&args.server)?;
    let folder_only = !args.local_shell && !folders.is_empty();
    // Identify the native client explicitly. Some reverse proxies reject
    // requests without a User-Agent even though WebSocket does not require it.
    let mut request = url
        .as_str()
        .into_client_request()
        .map_err(|cause| format!("invalid WebSocket request: {cause}"))?;
    request.headers_mut().insert(
        USER_AGENT,
        HeaderValue::from_str(&format!(
            "Gajae-Agent-Desktop-Companion/{}",
            update::version()
        ))
        .map_err(|cause| format!("invalid companion version: {cause}"))?,
    );
    let (socket, response) = tokio_tungstenite::connect_async(request)
        .await
        .map_err(|cause| match cause {
            tokio_tungstenite::tungstenite::Error::Http(response)
                if matches!(response.status().as_u16(), 401 | 403) =>
            {
                // Only selected infrastructure headers, never the body, cookies,
                // redirect URL or any credential-bearing request headers.
                let diagnostic = ["server", "cf-ray", "cf-mitigated"]
                    .iter()
                    .filter_map(|name| response.headers().get(*name)
                        .and_then(|value| value.to_str().ok())
                        .map(|value| format!("{name}={value}")))
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("rejected:WebSocket handshake returned HTTP {} before device authentication. Response headers: [{}]. Check that /remote bypasses browser SSO and that the server trusts its TLS-terminating proxy.", response.status(), diagnostic)
            }
            cause => format!("connect failed: {cause}"),
        })?;
    if response.status().as_u16() >= 400 {
        return Err(format!(
            "rejected:server rejected the connection (HTTP {})",
            response.status()
        ));
    }
    let (mut write, mut read) = socket.split();
    println!("[info] Connected. Authenticating...");

    let current_state = state.lock().await.clone();
    // An explicit --pair=<token> is always sent, even when a stored
    // credential exists: typing a fresh --pair token is a deliberate
    // "start over" signal from the user, and the previous behavior of only
    // ever sending it when no local state file existed meant a stale
    // stored credential (left behind by a device that was later removed or
    // revoked) silently discarded any token the user had just typed in -
    // the companion kept authenticating with the dead credential instead
    // and the token went completely unused. The server tries the stored
    // credential first regardless and only falls back to the token if that
    // credential turns out to be dead, so a *working* stored credential is
    // still never displaced by an incidental leftover --pair flag.
    let hello = Outgoing::Hello {
        protocol_version: PROTOCOL_VERSION,
        device_id: current_state.as_ref().map(|s| s.device_id.clone()),
        credential: current_state.as_ref().map(|s| s.credential.clone()),
        pairing_token: args.pairing_token.clone(),
        device_name: Some(args.device_name.clone()),
        os: Some(os_label()),
    };
    send(&mut write, &hello).await?;

    let mut recent_requests = RecentRequestIds::default();
    let mut active_calls = ActiveCalls::default();
    let (result_tx, mut result_rx) = tokio::sync::mpsc::unbounded_channel::<(String, Outgoing)>();
    let mut printed_pending_notice = false;
    let mut permissions_checked = false;
    let mut approved = false;

    loop {
        // No long-running driver or filesystem operation executes inside this
        // receive loop. WebSocket control frames and revocation are handled
        // while tool requests are working, including on a busy MCP driver.
        let message = tokio::select! {
            received = read.next() => {
                match received {
                    Some(message) => message,
                    None => break,
                }
            }
            completed = result_rx.recv() => {
                if let Some((request_id, response)) = completed {
                    // Ignore a result that was cancelled after its worker
                    // finished but before the queue was drained.
                    if active_calls.0.remove(&request_id).is_some() {
                        send(&mut write, &response).await?;
                    }
                }
                continue;
            }
        };
        let message = message.map_err(|cause| cause.to_string())?;
        if let Message::Close(frame) = &message {
            let code = frame.as_ref().map(|f| u16::from(f.code)).unwrap_or(0);
            let reason = frame
                .as_ref()
                .map(|f| f.reason.to_string())
                .unwrap_or_default();
            // 1008 (policy violation) is this server's rejection code for a
            // bad/expired/already-used pairing token or an unknown, revoked,
            // or disabled device credential - none of those become true by
            // retrying unchanged, so surface it as a terminal rejection
            // instead of looping "Disconnected ... Retrying in 2s" forever
            // (previously indistinguishable from a transient network blip).
            if code == 1008 {
                return Err(format!("rejected:server closed the connection: {reason}"));
            }
            continue;
        }
        let Message::Text(text) = message else {
            continue;
        };
        let Ok(incoming) = serde_json::from_str::<Incoming>(&text) else {
            continue;
        };
        if incoming.protocol_version() != PROTOCOL_VERSION {
            return Err(
                "rejected:server sent an incompatible remote-control protocol version".into(),
            );
        }
        match incoming {
            Incoming::Paired {
                device_id,
                credential,
                ..
            } => {
                let new_state = state::DeviceState {
                    device_id: device_id.clone(),
                    credential: credential.clone(),
                };
                state::save(&args.state_path, &new_state)
                    .await
                    .map_err(|cause| cause.to_string())?;
                *state.lock().await = Some(new_state);
                // No readiness probe here: approval state is reported by the
                // pong that follows immediately after, and agent-desktop is
                // never touched for an unapproved device (see below).
            }
            Incoming::Pong {
                pending_approval, ..
            } => {
                approved = !pending_approval;
                if pending_approval {
                    if !printed_pending_notice {
                        println!("[info] Connected but not yet approved - check the web UI's Settings > Automation > Remote devices page and Trust this device.");
                        printed_pending_notice = true;
                    }
                    // Never probes agent-desktop (no tool call, no
                    // permission prompt, nothing loaded) for a device that
                    // cannot dispatch anything yet - there is no reason to
                    // touch the local machine at all before a human has
                    // actually approved this connection.
                    continue;
                }
                if printed_pending_notice {
                    println!("[info] Approved.");
                    printed_pending_notice = false;
                }
                if !permissions_checked {
                    // Deferred from startup: the very first thing this
                    // device does with agent-desktop (and the only place
                    // that can pop a native OS permission dialog) happens
                    // only now, once per run, after a human has actually
                    // approved this connection - never before approval,
                    // and never repeated every reconnect/readiness round.
                    permissions_checked = true;
                    maybe_prompt_permissions(driver).await;
                }
                if state.lock().await.is_some() {
                    send_readiness(&mut write, args, driver, folder_only).await?;
                }
            }
            Incoming::Disconnect { reason, .. } => {
                println!("[info] Server disconnected this device: {reason}");
                return Ok(());
            }
            Incoming::Approved { .. } => {
                approved = true;
                // Pushed live the instant Trust is clicked on an
                // already-connected pending device - without this there is
                // no other signal in between reconnects.
                if printed_pending_notice {
                    println!("[info] Approved.");
                    printed_pending_notice = false;
                }
                if !permissions_checked {
                    permissions_checked = true;
                    maybe_prompt_permissions(driver).await;
                }
                if state.lock().await.is_some() {
                    send_readiness(&mut write, args, driver, folder_only).await?;
                }
            }
            Incoming::Cancel {
                request_id,
                device_id,
                ..
            } => {
                // A cancellation never grants a new capability. Drop its
                // queued result and abort any still-running worker; this also
                // releases its driver queue position when it has not started.
                if state
                    .lock()
                    .await
                    .as_ref()
                    .is_some_and(|value| value.device_id == device_id)
                {
                    if let Some(task) = active_calls.0.remove(&request_id) {
                        task.abort();
                    }
                }
            }
            Incoming::ComputerRequest {
                request_id,
                device_id,
                tool,
                arguments,
                deadline,
                ..
            } => {
                let already = !recent_requests.insert(&request_id);
                let active_device_id = state.lock().await.as_ref().map(|s| s.device_id.clone());
                let now_ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap()
                    .as_millis() as i64;
                let refusal = if active_device_id.as_deref() != Some(device_id.as_str()) {
                    Some("device ID mismatch".to_string())
                } else if !approved {
                    // A peer must not drive even read-only desktop tools
                    // before the server has acknowledged owner approval.
                    Some("computer use requires an approved connection".to_string())
                } else if already || active_calls.0.contains_key(&request_id) {
                    Some("duplicate request ID".to_string())
                } else if now_ms >= deadline {
                    Some("expired deadline".to_string())
                } else if !(tools::is_safe_command(&tool)
                    || local::allowed(&tool, args.local_shell, folder_only))
                {
                    Some("cua_policy_denied: command not in companion allowlist".to_string())
                } else if active_calls.0.len() >= MAX_IN_FLIGHT_CALLS {
                    Some("too many concurrent remote requests".to_string())
                } else {
                    None
                };
                if let Some(reason) = refusal {
                    eprintln!("[warn] Refused {tool}: {reason}");
                    send(
                        &mut write,
                        &Outgoing::ComputerResult {
                            protocol_version: PROTOCOL_VERSION,
                            request_id,
                            device_id,
                            result: None,
                            error: Some(reason),
                        },
                    )
                    .await?;
                    continue;
                }
                let driver = Arc::clone(driver);
                let grants = folders.clone();
                let shell = args.local_shell;
                let results = result_tx.clone();
                let request_key = request_id.clone();
                let active_id = request_id.clone();
                // The deadline is checked again around actual execution: a
                // request queued behind a busy MCP child may expire before
                // its tool starts. Bound even a maliciously large deadline.
                let timeout_ms = (deadline - now_ms).max(1) as u64;
                let handle = tokio::spawn(async move {
                    println!("[info] Running {tool} ...");
                    let outcome = tokio::time::timeout(
                        std::time::Duration::from_millis(timeout_ms.min(MAX_REMOTE_CALL_MS)),
                        async {
                            if local::is_local_tool(&tool) {
                                local::call(&tool, &arguments, shell, &grants).await
                            } else {
                                driver.call(&tool, arguments).await
                            }
                        },
                    )
                    .await
                    .unwrap_or_else(|_| Err("remote computer request deadline exceeded".into()));
                    match &outcome {
                        Ok(_) => println!("[info] {tool} completed."),
                        Err(cause) => eprintln!("[error] {tool} failed: {cause}"),
                    }
                    let response = Outgoing::ComputerResult {
                        protocol_version: PROTOCOL_VERSION,
                        request_id,
                        device_id,
                        result: outcome.as_ref().ok().cloned(),
                        error: outcome.err(),
                    };
                    let _ = results.send((request_key, response));
                });
                active_calls.0.insert(active_id, handle);
            }
        }
    }
    Ok(())
}

/// Runs once at startup on the connect path (never for a standalone
/// `--grant-permissions` invocation, which calls `grant_permissions`
/// directly), and only after this device has actually been approved
/// (exactly once per run, on the first non-pending pong) so a device that
/// is not yet trusted never touches agent-desktop or pops a native OS
/// permission dialog before a human has approved it in Settings.
/// Best-effort and non-fatal: a probe failure here just falls through to
/// the normal in-session readiness reporting, and `--grant-permissions`
/// remains available to run manually at any time.
async fn maybe_prompt_permissions(driver: &Arc<Driver>) {
    let granted = driver
        .call("desktop_permissions", serde_json::json!({}))
        .await
        .ok()
        .and_then(|value| all_permissions_granted(&value));
    if granted == Some(false) {
        eprintln!("[warn] The OS is blocking agent-desktop on this machine (a permission is reported as denied).");
        grant_permissions(driver).await;
    }
}

/// Reads current permission state via the `desktop_permissions` MCP tool
/// and, if anything is missing, calls it again with `request: true` (and
/// `guide: true` on macOS). This is the tool's own documented request
/// mechanism - confirmed against its real input schema, which accepts
/// exactly these two booleans - not a side-effecting read-only action
/// that happens to also touch the accessibility API. The companion's
/// earlier approach (calling `desktop_list_apps`, then `desktop_snapshot`/
/// `desktop_screenshot`) never actually requested anything: `list_apps`
/// never touches the accessibility API at all, and even the AX-tree/
/// screen-capture calls only *preflight* existing access on macOS, they
/// do not drive the OS consent flow the way `request: true` does -
/// `guide: true` additionally opens System Settings with an on-screen
/// walkthrough of exactly which app to allow.
async fn grant_permissions(driver: &Arc<Driver>) {
    if report_permissions(driver).await == Some(true) {
        println!("[info] All required permissions are already granted.");
        return;
    }
    println!("[info] Requesting missing permissions...");
    let args = if std::env::consts::OS == "macos" {
        serde_json::json!({ "request": true, "guide": true })
    } else {
        serde_json::json!({ "request": true })
    };
    match driver.call("desktop_permissions", args).await {
        Ok(_) => {
            println!("[info] Request completed. If a system permission dialog or System Settings window appeared, approve it, then re-run --grant-permissions to confirm.");
            report_permissions(driver).await;
        }
        Err(cause) => println!("[warn] Request failed ({cause}). Approve permissions manually in System Settings (macOS: Privacy & Security > Accessibility and Screen Recording) or your Linux desktop's permission manager, then re-run --grant-permissions to confirm."),
    }
}

/// Prints the current per-permission state and returns whether everything
/// required is granted (`None` if the response shape was unrecognized).
async fn report_permissions(driver: &Arc<Driver>) -> Option<bool> {
    match driver
        .call("desktop_permissions", serde_json::json!({}))
        .await
    {
        Ok(value) => {
            if let Some(data) = value
                .get("structuredContent")
                .and_then(|v| v.get("data"))
                .and_then(serde_json::Value::as_object)
            {
                let mut undetermined = Vec::new();
                for (name, entry) in data {
                    let state = entry
                        .get("state")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("unknown");
                    println!("[info]   {name}: {state}");
                    if is_undetermined(state) {
                        undetermined.push(name.as_str());
                    }
                }
                if !undetermined.is_empty() {
                    println!(
                        "[info] {} could not be determined by agent-desktop. That is not a denial - macOS only reports a permission as denied once it is actually blocking agent-desktop, and this background check never prompts for consent. Ignore it unless a tool call fails with PERM_DENIED.",
                        undetermined.join(", ")
                    );
                }
            } else {
                println!("[info] Current permission state: {value}");
            }
            all_permissions_granted(&value)
        }
        Err(cause) => {
            println!("[warn] Could not read current permission state: {cause}");
            None
        }
    }
}

/// The states agent-desktop reports when the OS is actively blocking it.
/// Everything else - `granted`, `not_required`, and `unknown` - is not a
/// denial. `unknown` in particular is a statement about the *check*, not
/// about the permission: macOS reports automation access (and others) as
/// unknown whenever it cannot determine the state on its own, and treating
/// that as "missing" made the companion claim the machine was missing
/// permissions that were already granted, then request them again and print
/// the same unknown state - three misleading lines per connect.
const DENIED_PERMISSION_STATES: &[&str] =
    &["denied", "not_granted", "missing", "blocked", "restricted"];

fn is_undetermined(state: &str) -> bool {
    let normalized = state.trim().to_ascii_lowercase();
    normalized.is_empty() || normalized == "unknown"
}

/// `desktop_permissions`'s envelope nests the real check under
/// `structuredContent.data`, each field shaped `{state: "granted" | ...}`.
/// Returns `None` when the shape is unrecognized (treated as "unknown", not
/// "denied", by callers) and `Some(false)` only when a field explicitly
/// reports a blocking (denied) state.
fn all_permissions_granted(value: &serde_json::Value) -> Option<bool> {
    let data = value.get("structuredContent")?.get("data")?.as_object()?;
    if data.is_empty() {
        return None;
    }
    Some(data.values().all(|entry| {
        let state = entry
            .get("state")
            .and_then(serde_json::Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        !DENIED_PERMISSION_STATES.contains(&state.as_str())
    }))
}

async fn send_readiness(
    write: &mut (impl SinkExt<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin),
    args: &Args,
    driver: &Arc<Driver>,
    folder_only: bool,
) -> Result<(), String> {
    // A cheap read-only probe to report driver availability, matching the
    // old companion's readiness ping. `desktop_list_apps` is the live MCP
    // tool name (not the CLI command name `list-apps`); succeeding proves
    // agent-desktop is installed, speaking MCP, and can reach a display.
    let desktop_ready = driver
        .call("desktop_list_apps", serde_json::json!({}))
        .await
        .is_ok();
    let mut safe_tools = tools::SAFE_COMMANDS.to_vec();
    safe_tools.extend(
        local::LOCAL_TOOLS
            .iter()
            .copied()
            .filter(|tool| local::allowed(tool, args.local_shell, folder_only)),
    );
    let command_count = safe_tools.len();
    let schema_supported = desktop_ready || args.local_shell || folder_only;
    let readiness = Readiness {
        driver_version: None,
        schema_supported,
        daemon: if desktop_ready { "running" } else { "unknown" },
        safe_tools,
        device_name: args.device_name.clone(),
        os: os_label(),
    };
    let state = match (desktop_ready, args.local_shell, folder_only) {
        (true, _, true) => "agent-desktop ready, selected folders enabled",
        (false, _, true) => "selected folders enabled; desktop agent unavailable",
        (true, true, false) => "agent-desktop ready, local shell enabled",
        (true, false, false) => "agent-desktop ready",
        (false, true, false) => {
            "local shell enabled - agent-desktop not available, desktop tool calls will fail"
        }
        (false, false, false) => "agent-desktop not available - tool calls will fail",
    };
    println!(
        "[info] Status: device \"{}\" ({}) - {state} - {} commands reviewed.",
        args.device_name,
        os_label(),
        command_count
    );
    send(
        write,
        &Outgoing::Readiness {
            protocol_version: PROTOCOL_VERSION,
            readiness,
        },
    )
    .await
}

async fn send<S>(write: &mut S, message: &Outgoing) -> Result<(), String>
where
    S: SinkExt<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
{
    let text = serde_json::to_string(message).expect("serializable");
    write
        .send(Message::Text(text))
        .await
        .map_err(|cause| cause.to_string())
}

#[cfg(test)]
mod endpoint_tests {
    use super::normalize_server_url;

    #[test]
    fn bare_host_uses_current_remote_endpoint() {
        assert_eq!(
            normalize_server_url("gjc.example.com").unwrap().as_str(),
            "wss://gjc.example.com/remote"
        );
        assert_eq!(
            normalize_server_url("wss://gjc.example.com:8443/custom")
                .unwrap()
                .as_str(),
            "wss://gjc.example.com:8443/custom"
        );
    }
}

#[cfg(all(test, unix))]
mod connection_tests {
    use super::*;
    use futures_util::{SinkExt, StreamExt};
    use serde_json::{json, Value};
    use std::os::unix::fs::PermissionsExt;
    use tokio::{
        net::TcpListener,
        time::{sleep, timeout, Duration},
    };
    use tokio_tungstenite::{accept_async, WebSocketStream};

    async fn next_json(socket: &mut WebSocketStream<tokio::net::TcpStream>) -> Value {
        loop {
            let frame = timeout(Duration::from_secs(5), socket.next())
                .await
                .expect("companion did not respond")
                .expect("socket closed unexpectedly")
                .expect("invalid websocket frame");
            if let Message::Text(body) = frame {
                return serde_json::from_str(&body).expect("valid JSON frame");
            }
        }
    }

    async fn send_json(socket: &mut WebSocketStream<tokio::net::TcpStream>, message: Value) {
        socket
            .send(Message::Text(message.to_string()))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn a_slow_desktop_call_cannot_block_scoped_file_io_or_cancellation() {
        // Real local WebSocket + native companion + MCP stdio stub. This does
        // not exercise physical desktop permissions or a remote Pocket ID.
        let scratch = std::env::temp_dir().join(format!(
            "gajae-remote-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&scratch).unwrap();
        let root = scratch.canonicalize().unwrap();
        std::fs::write(root.join("note.txt"), b"folder-only-sentinel").unwrap();
        let started = root.join("slow-started");
        let stub = root.join("mock-mcp.py");
        let marker_json = serde_json::to_string(&started.to_string_lossy().to_string()).unwrap();
        let code = format!(
            r#"#!/usr/bin/env python3
import json,sys,time
for line in sys.stdin:
  try: request=json.loads(line)
  except Exception: continue
  ident=request.get('id')
  if ident is None: continue
  method=request.get('method','')
  tool=request.get('params',{{}}).get('name','')
  if tool=='desktop_status':
    with open({marker_json},'w') as marker: marker.write('started')
    time.sleep(8)
  result={{'structuredContent':{{'data':{{'accessibility':{{'state':'granted'}}}}}}}} if tool=='desktop_permissions' else {{'structuredContent':{{'data':[]}}}}
  print(json.dumps({{'jsonrpc':'2.0','id':ident,'result':result}}),flush=True)
"#
        );
        std::fs::write(&stub, code).unwrap();
        std::fs::set_permissions(&stub, std::fs::Permissions::from_mode(0o700)).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let args = Args {
            server: format!("ws://{addr}/remote"),
            pairing_token: None,
            device_name: "local-test".into(),
            state_path: root.join("state.json"),
            executable: stub.to_string_lossy().to_string(),
            help: false,
            grant_permissions: false,
            install_agent_desktop: false,
            local_shell: false,
            folders: vec![root.clone()],
            update: false,
            version: false,
            no_auto_update: true,
        };
        let grants = local::FolderGrants::new(&args.folders).unwrap();
        let driver = Arc::new(Driver::new(args.executable.clone()));
        let device_state = Arc::new(Mutex::new(Some(state::DeviceState {
            device_id: "enrolled-1".into(),
            credential: "owner-only".into(),
        })));
        let for_client = Arc::clone(&driver);
        let client =
            tokio::spawn(
                async move { connect_once(&args, &for_client, &device_state, &grants).await },
            );
        let (stream, _) = timeout(Duration::from_secs(5), listener.accept())
            .await
            .unwrap()
            .unwrap();
        let mut peer = accept_async(stream).await.unwrap();
        let hello = next_json(&mut peer).await;
        assert_eq!(hello["type"], "hello");
        let initial_deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
            + 30_000;
        send_json(
            &mut peer,
            json!({"type":"computer.request", "protocolVersion":1,
            "deviceId":"enrolled-1", "requestId":"unapproved", "appSessionId":"owner",
            "tool":"desktop_status", "arguments":{}, "deadline":initial_deadline}),
        )
        .await;
        let denied = next_json(&mut peer).await;
        assert_eq!(denied["requestId"], "unapproved");
        assert!(denied["error"].as_str().unwrap().contains("approved"));
        assert!(
            !started.exists(),
            "approval gating prevented the driver from starting"
        );
        send_json(&mut peer, json!({"type":"pong", "protocolVersion":1})).await;
        let readiness = next_json(&mut peer).await;
        assert_eq!(readiness["type"], "readiness");
        assert!(readiness["readiness"]["safeTools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool == "local_read_file"));
        assert!(!readiness["readiness"]["safeTools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool == "local_exec"));
        let deadline = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis() as i64
            + 30_000;
        send_json(
            &mut peer,
            json!({"type":"computer.request", "protocolVersion":1,
            "deviceId":"enrolled-1", "requestId":"slow", "appSessionId":"owner",
            "tool":"desktop_status", "arguments":{}, "deadline":deadline}),
        )
        .await;
        timeout(Duration::from_secs(3), async {
            while !started.exists() {
                sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("mock MCP driver never started its slow request");
        send_json(&mut peer, json!({"type":"computer.request", "protocolVersion":1,
            "deviceId":"enrolled-1", "requestId":"file", "appSessionId":"owner",
            "tool":"local_read_file", "arguments":{"path":root.join("note.txt")}, "deadline":deadline})).await;
        let file = timeout(Duration::from_secs(2), next_json(&mut peer))
            .await
            .expect("folder operation was blocked behind slow MCP request");
        assert_eq!(file["requestId"], "file");
        assert!(file["result"]["content"]
            .as_str()
            .unwrap()
            .contains("folder-only-sentinel"));
        // Exercise each capability over the actual companion socket while
        // the slow MCP call is still pending; not merely unit-test helpers.
        for (id, tool, arguments) in [
            (
                "write",
                "local_write_file",
                json!({"path":root.join("written.txt"), "content":"socket-roundtrip"}),
            ),
            ("list", "local_list_files", json!({"path":root})),
            (
                "search",
                "local_search",
                json!({"path":root, "pattern":"socket-roundtrip"}),
            ),
            (
                "shell",
                "local_exec",
                json!({"command":"echo should-never-run"}),
            ),
            (
                "outside",
                "local_read_file",
                json!({"path":root.join("../outside.txt")}),
            ),
        ] {
            send_json(
                &mut peer,
                json!({"type":"computer.request", "protocolVersion":1,
                "deviceId":"enrolled-1", "requestId":id, "appSessionId":"owner",
                "tool":tool, "arguments":arguments, "deadline":deadline}),
            )
            .await;
            let response = timeout(Duration::from_secs(2), next_json(&mut peer))
                .await
                .expect("folder/shell policy response was blocked by MCP");
            assert_eq!(response["requestId"], id);
            match id {
                "write" => assert_eq!(response["result"]["bytes_written"], 16),
                "list" => assert!(response["result"]["entries"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["name"] == "written.txt")),
                "search" => assert!(!response["result"]["matches"].as_array().unwrap().is_empty()),
                "shell" => assert!(response["error"].as_str().unwrap().contains("allowlist")),
                "outside" => assert!(response["error"]
                    .as_str()
                    .unwrap()
                    .contains("parent traversal")),
                _ => unreachable!(),
            }
        }

        send_json(
            &mut peer,
            json!({"type":"cancel", "protocolVersion":1,
            "deviceId":"enrolled-1", "requestId":"slow"}),
        )
        .await;
        send_json(
            &mut peer,
            json!({"type":"computer.request", "protocolVersion":1,
            "deviceId":"enrolled-1", "requestId":"slow", "appSessionId":"owner",
            "tool":"desktop_status", "arguments":{}, "deadline":deadline}),
        )
        .await;
        let duplicate = timeout(Duration::from_secs(2), next_json(&mut peer))
            .await
            .expect("cancel or duplicate handling was blocked");
        assert_eq!(duplicate["requestId"], "slow");
        assert_eq!(duplicate["error"], "duplicate request ID");
        send_json(
            &mut peer,
            json!({"type":"disconnect", "protocolVersion":1, "reason":"revoked"}),
        )
        .await;
        timeout(Duration::from_secs(2), client)
            .await
            .expect("revocation did not stop companion")
            .unwrap()
            .unwrap();
        driver.close().await;
        drop(peer);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn deduplication_is_bounded_for_long_lived_device_connections() {
        let mut ids = RecentRequestIds::default();
        assert!(ids.insert("first"));
        assert!(!ids.insert("first"));
        for id in 0..MAX_RECENT_REQUEST_IDS {
            assert!(ids.insert(&format!("request-{id}")));
        }
        assert_eq!(ids.seen.len(), MAX_RECENT_REQUEST_IDS);
        assert!(ids.insert("first"), "old completed request IDs are evicted");
        assert!(
            !ids.insert("first"),
            "new recent IDs still reject duplicates"
        );
    }
}
