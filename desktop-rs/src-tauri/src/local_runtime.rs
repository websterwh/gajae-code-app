//! Owns the private loopback server for standalone desktop sessions.
#[cfg(windows)]
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::{
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpStream},
    path::Path,
    process::{Child, Command, Stdio},
    sync::mpsc,
    time::{Duration, Instant},
};
use url::Url;

pub struct LocalRuntime {
    child: Child,
    process_group: u32,
    #[cfg(windows)]
    job: Option<OwnedHandle>,
    pub origin: String,
    pub bootstrap: Url,
    pub(crate) key: String,
    supervisor_key: String,
}
impl Drop for LocalRuntime {
    fn drop(&mut self) {
        if request_graceful_shutdown(&self.origin, &self.supervisor_key) {
            let _ = wait_for_child_exit(&mut self.child, Duration::from_secs(8));
        }
        terminate_process_tree(&mut self.child, self.process_group);
        #[cfg(windows)]
        self.job.take();
    }
}

fn request_graceful_shutdown(origin: &str, key: &str) -> bool {
    let Ok(url) = Url::parse(origin) else {
        return false;
    };
    if url.scheme() != "http" || url.host_str() != Some("127.0.0.1") {
        return false;
    }
    let Some(port) = url.port() else {
        return false;
    };
    let address = SocketAddr::from(([127, 0, 0, 1], port));
    let Ok(mut stream) = TcpStream::connect_timeout(&address, Duration::from_millis(500)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let _ = stream.set_write_timeout(Some(Duration::from_secs(1)));
    let request = format!(
        "POST /desktop/shutdown HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: http://127.0.0.1:{port}\r\nX-Gajae-Supervisor-Key: {key}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut status = String::new();
    if BufReader::new(stream).read_line(&mut status).is_err() {
        return false;
    }
    status.starts_with("HTTP/1.1 202 ")
}

fn wait_for_child_exit(child: &mut Child, timeout: Duration) -> bool {
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => return true,
            Ok(None) => {}
            Err(_) => return false,
        }
        if Instant::now() >= deadline {
            return false;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn ensure_runtime_directory(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|error| error.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let metadata = std::fs::symlink_metadata(path).map_err(|error| error.to_string())?;
        if metadata.file_type().is_symlink() || !metadata.is_dir() {
            return Err("The standalone runtime data path must be a real directory.".into());
        }
        let mut permissions = metadata.permissions();
        permissions.set_mode(0o700);
        std::fs::set_permissions(path, permissions).map_err(|error| error.to_string())?;
    }
    Ok(())
}

impl LocalRuntime {
    pub fn alive(&mut self) -> bool {
        match self.child.try_wait() {
            Ok(None) => true,
            Ok(Some(_)) | Err(_) => {
                // Node can exit while its native GJC/Bun workers are still
                // alive. They share this private process group, so reap the
                // complete runtime before the supervisor starts a replacement.
                #[cfg(windows)]
                self.job.take();
                #[cfg(unix)]
                terminate_process_group(self.process_group);
                false
            }
        }
    }
    pub fn start(payload: &Path, data: &Path, home: &Path) -> Result<Self, String> {
        let executable = payload.join(if cfg!(windows) { "node.exe" } else { "node" });
        let entry = payload.join("dist-server/server/index.js");
        if !executable.is_file() || !entry.is_file() {
            return Err("The bundled local Gajae runtime is missing. Reinstall the complete desktop package.".into());
        }
        // Database, agent, session and workspace roots contain private user
        // state. Keep their directory entries inaccessible to other local
        // accounts, and make every subsequently-created file owner-only.
        ensure_runtime_directory(data)?;
        ensure_runtime_directory(home)?;
        let nonce = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let key = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let supervisor_key = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        #[cfg(windows)]
        let job = create_runtime_job()
            .map_err(|error| format!("Could not create local runtime job object: {error}"))?;
        let mut command = Command::new(executable);
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
            unsafe {
                command.pre_exec(|| {
                    libc::umask(0o077);
                    Ok(())
                });
            }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0000_0200); // CREATE_NEW_PROCESS_GROUP
                                                 // Do not let Node spawn any worker before it belongs to the
                                                 // supervisor's KILL_ON_JOB_CLOSE job. The private stdin byte is
                                                 // released only after AssignProcessToJobObject succeeds.
            command.args([
                "--input-type=module",
                "-e",
                "import { pathToFileURL } from 'node:url'; const entry = process.argv[1]; if (!entry) process.exit(1); process.stdin.once('data', () => { process.stdin.destroy(); import(pathToFileURL(entry).href).catch(error => { console.error(error); process.exitCode = 1; }); });",
            ]);
            command.arg(&entry);
        }
        #[cfg(unix)]
        command.arg(&entry);
        let mut child = command
            .current_dir(payload)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .env_remove("API_KEY")
            .env_remove("GAJAE_HOST_CONTROL")
            .env_remove("NO_AUTH")
            .env_remove("GAJAE_NO_AUTH")
            .env("NODE_ENV", "production")
            .env("HOST", "127.0.0.1")
            .env("SERVER_PORT", "0")
            .env("GJC_DESKTOP", "1")
            .env("GJC_DESKTOP_API_KEY", &key)
            .env("GJC_DESKTOP_SUPERVISOR_KEY", &supervisor_key)
            .env("GJC_DESKTOP_BOOTSTRAP_NONCE", &nonce)
            .env("DATABASE_PATH", data.join("auth.db"))
            .env("GJC_LIVE_SESSION_DIR", data.join("sessions"))
            .env("GJC_WORKER_AGENT_DIR", data.join("agent"))
            .env("GJC_CODING_AGENT_DIR", data.join("agent"))
            // MCP configuration is managed by the bundled GJC CLI. Do not
            // depend on a host-installed `gjc`/`bun` or Windows .cmd shim.
            .env(
                "GJC_CLI_PATH",
                payload.join(if cfg!(windows) {
                    "dist-native/bun.exe"
                } else {
                    "dist-native/bun"
                }),
            )
            .env(
                "GJC_CLI_ENTRY",
                payload.join("node_modules/@gajae-code/coding-agent/bin/gjc.js"),
            )
            .env("WORKSPACES_ROOT", home)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .stdin(if cfg!(windows) {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .spawn()
            .map_err(|e| format!("Could not start local Gajae: {e}"))?;
        #[cfg(windows)]
        if let Err(error) = assign_runtime_job(&job, &child) {
            let process_group = child.id();
            terminate_process_tree(&mut child, process_group);
            return Err(format!(
                "Could not attach local Gajae to its process-tree job: {error}"
            ));
        }
        #[cfg(windows)]
        {
            let Some(mut stdin) = child.stdin.take() else {
                let group = child.id();
                terminate_process_tree(&mut child, group);
                return Err("Could not release the supervised local runtime startup gate".into());
            };
            if let Err(error) = stdin.write_all(b"start\n") {
                let group = child.id();
                terminate_process_tree(&mut child, group);
                return Err(format!(
                    "Could not release the local runtime startup gate: {error}"
                ));
            }
        }
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&line) {
                    if v["kind"] == "gajae-desktop-ready" {
                        let _ = tx.send(v);
                    }
                }
            }
        });
        let deadline = Instant::now() + Duration::from_secs(45);
        let result = loop {
            if Instant::now() >= deadline {
                break Err("Local Gajae startup timed out".to_owned());
            }
            if let Ok(Some(status)) = child.try_wait() {
                terminate_process_group(child.id());
                break Err(format!("Local Gajae exited: {status}"));
            }
            match rx.recv_timeout(Duration::from_millis(250)) {
                Ok(v) => {
                    let port = v["port"].as_u64().filter(|p| *p > 0 && *p <= 65535);
                    if v["host"] != "127.0.0.1"
                        || v["pid"].as_u64() != Some(child.id() as u64)
                        || v["protocolVersion"] != 1
                        || port.is_none()
                    {
                        break Err("Invalid local runtime readiness response".into());
                    }
                    let origin = format!("http://127.0.0.1:{}/", port.unwrap());
                    let mut bootstrap = Url::parse(&origin)
                        .unwrap()
                        .join("desktop/bootstrap")
                        .unwrap();
                    bootstrap.query_pairs_mut().append_pair("nonce", &nonce);
                    break Ok((origin, bootstrap));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    break Err("Local runtime closed its readiness channel".into())
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {}
            }
        };
        match result {
            Ok((origin, bootstrap)) => Ok(Self {
                process_group: child.id(),
                child,
                origin,
                bootstrap,
                key,
                supervisor_key,
                #[cfg(windows)]
                job: Some(job),
            }),
            Err(e) => {
                let process_group = child.id();
                terminate_process_tree(&mut child, process_group);
                Err(e)
            }
        }
    }
}

#[cfg(windows)]
fn create_runtime_job() -> std::io::Result<OwnedHandle> {
    use std::{ffi::c_void, mem::size_of};
    use windows_sys::Win32::{
        Foundation::CloseHandle,
        System::JobObjects::{
            CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        },
    };

    let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
    if handle.is_null() {
        return Err(std::io::Error::last_os_error());
    }
    let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let configured = unsafe {
        SetInformationJobObject(
            handle,
            JobObjectExtendedLimitInformation,
            &limits as *const _ as *const c_void,
            size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
    };
    if configured == 0 {
        let error = std::io::Error::last_os_error();
        unsafe { CloseHandle(handle) };
        return Err(error);
    }
    Ok(unsafe { OwnedHandle::from_raw_handle(handle) })
}

#[cfg(windows)]
fn assign_runtime_job(job: &OwnedHandle, child: &Child) -> std::io::Result<()> {
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    let assigned = unsafe { AssignProcessToJobObject(job.as_raw_handle(), child.as_raw_handle()) };
    if assigned == 0 {
        Err(std::io::Error::last_os_error())
    } else {
        Ok(())
    }
}

#[cfg(unix)]
fn terminate_process_group(group: u32) {
    signal_process_group(group, 15);
    wait_for_process_group(group, None);
}

#[cfg(unix)]
fn signal_process_group(group: u32, signal: i32) {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    unsafe {
        let _ = kill(-(group as i32), signal);
    }
}

#[cfg(unix)]
fn process_group_exists(group: u32) -> bool {
    unsafe extern "C" {
        fn kill(pid: i32, signal: i32) -> i32;
    }
    unsafe {
        kill(-(group as i32), 0) == 0 || std::io::Error::last_os_error().raw_os_error() == Some(1)
    }
}

#[cfg(unix)]
fn wait_for_process_group(group: u32, mut leader: Option<&mut Child>) {
    // A clean server shutdown closes its websocket clients, native jobs
    // authority and GJC worker before exiting. Reap the leader while waiting:
    // an unreaped zombie would otherwise keep kill(-pgid, 0) reporting that
    // the group still exists until the hard-kill deadline.
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        if let Some(child) = leader.as_deref_mut() {
            let _ = child.try_wait();
        }
        if !process_group_exists(group) {
            return;
        }
        if Instant::now() >= deadline {
            signal_process_group(group, 9); // SIGKILL after bounded graceful shutdown
            return;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

#[cfg(windows)]
fn terminate_process_group(group: u32) {
    let _ = Command::new("taskkill")
        .args(["/PID", &group.to_string(), "/T", "/F"])
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

fn terminate_process_tree(child: &mut Child, group: u32) {
    #[cfg(unix)]
    {
        signal_process_group(group, 15);
        wait_for_process_group(group, Some(child));
    }
    #[cfg(windows)]
    if child.try_wait().ok().flatten().is_none() {
        terminate_process_group(group);
    }
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{os::unix::process::CommandExt, process::Command};

    #[test]
    fn runtime_cleanup_terminates_descendants_in_its_private_process_group() {
        unsafe extern "C" {
            fn kill(pid: i32, signal: i32) -> i32;
        }
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "sleep 30 & wait"]);
        command.process_group(0);
        let mut child = command.spawn().expect("spawn process-group fixture");
        let group = child.id();
        std::thread::sleep(Duration::from_millis(100));
        terminate_process_tree(&mut child, group);
        std::thread::sleep(Duration::from_millis(100));
        let still_exists = unsafe { kill(-(group as i32), 0) == 0 };
        assert!(
            !still_exists,
            "runtime descendants survived process-group cleanup"
        );
    }

    #[test]
    fn runtime_cleanup_allows_graceful_shutdown_before_force_kill() {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "trap 'sleep 0.4; exit 0' TERM; while :; do sleep 1; done",
        ]);
        command.process_group(0);
        let mut child = command
            .spawn()
            .expect("spawn graceful process-group fixture");
        let group = child.id();
        std::thread::sleep(Duration::from_millis(50));
        let started = Instant::now();
        terminate_process_tree(&mut child, group);
        assert!(
            started.elapsed() >= Duration::from_millis(350),
            "runtime cleanup force-killed the group before its graceful handler completed"
        );
        assert!(child.try_wait().expect("read child status").is_some());
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;

    #[test]
    fn node_runtime_waits_for_job_ownership_before_starting_server_code() {
        let marker = std::env::temp_dir().join(format!(
            "gajae-runtime-job-gate-{}.txt",
            uuid::Uuid::new_v4()
        ));
        let script = "import fs from 'node:fs'; process.stdin.once('data', () => { fs.writeFileSync(process.argv[1], 'started'); process.stdin.destroy(); });";
        let job = create_runtime_job().expect("create kill-on-close runtime job");
        let mut child = Command::new("node")
            .args(["--input-type=module", "-e", script])
            .arg(&marker)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn gated Node runtime");
        assign_runtime_job(&job, &child).expect("assign Node before releasing startup gate");
        std::thread::sleep(Duration::from_millis(150));
        assert!(
            !marker.exists(),
            "Node executed server code before its kill-on-close job was assigned"
        );
        child
            .stdin
            .take()
            .expect("private startup gate pipe")
            .write_all(b"start\n")
            .expect("release startup gate after job assignment");
        let deadline = Instant::now() + Duration::from_secs(5);
        while !marker.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        assert!(
            marker.is_file(),
            "Node did not start after job ownership was established"
        );
        let status = child.wait().expect("reap gated Node runtime");
        assert!(
            status.success(),
            "gated Node runtime exited unsuccessfully: {status}"
        );
        drop(job);
        let _ = std::fs::remove_file(marker);
    }
}

#[cfg(test)]
mod supervisor_shutdown_tests {
    use super::*;
    use std::{io::BufRead, net::TcpListener};

    #[test]
    fn graceful_shutdown_uses_only_the_private_loopback_supervisor_header() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind loopback fixture");
        let port = listener.local_addr().expect("read fixture address").port();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().expect("accept supervisor request");
            let mut reader = BufReader::new(stream.try_clone().expect("clone request stream"));
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                reader.read_line(&mut line).expect("read request header");
                headers.push_str(&line);
                if line == "\r\n" || line.is_empty() {
                    break;
                }
            }
            drop(reader);
            assert!(headers.starts_with("POST /desktop/shutdown HTTP/1.1\r\n"));
            assert!(headers.contains(&format!("Origin: http://127.0.0.1:{port}\r\n")));
            assert!(headers.contains("X-Gajae-Supervisor-Key: fixture-secret\r\n"));
            stream
                .write_all(
                    b"HTTP/1.1 202 Accepted\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                )
                .expect("write accepted response");
        });
        let origin = format!("http://127.0.0.1:{port}/");
        assert!(request_graceful_shutdown(&origin, "fixture-secret"));
        server.join().expect("supervisor fixture completed");
        assert!(!request_graceful_shutdown(
            "http://example.com:43123/",
            "fixture-secret"
        ));
    }
}

#[cfg(test)]
mod runtime_crash_recovery_tests {
    use super::*;
    use std::{
        fs,
        path::PathBuf,
        time::{Duration, Instant},
    };

    fn process_is_alive(pid: u32) -> bool {
        #[cfg(unix)]
        {
            std::process::Command::new("/bin/kill")
                .args(["-0", &pid.to_string()])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status()
                .is_ok_and(|status| status.success())
        }
        #[cfg(windows)]
        {
            use windows_sys::Win32::{
                Foundation::{CloseHandle, WAIT_TIMEOUT},
                System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
            };
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            if handle.is_null() {
                return false;
            }
            let state = unsafe { WaitForSingleObject(handle, 0) };
            unsafe { CloseHandle(handle) };
            state == WAIT_TIMEOUT
        }
    }

    fn wait_for_process_exit(pid: u32, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while process_is_alive(pid) && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(25));
        }
        !process_is_alive(pid)
    }

    fn node_source() -> PathBuf {
        let executable = if cfg!(windows) { "node.exe" } else { "node" };
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
            .map(|directory| directory.join(executable))
            .find(|candidate| candidate.is_file())
            .and_then(|candidate| fs::canonicalize(candidate).ok())
            .expect("the desktop test runner must provide the pinned Node runtime on PATH")
    }

    fn fixture_root() -> PathBuf {
        std::env::temp_dir().join(format!("gajae-runtime-crash-{}", uuid::Uuid::new_v4()))
    }

    fn worker_pid(data: &Path) -> u32 {
        fs::read_to_string(data.join("worker.pid"))
            .expect("fake runtime wrote worker PID")
            .trim()
            .parse()
            .expect("worker PID is numeric")
    }

    #[test]
    fn unexpected_node_exit_reaps_active_workers_before_a_supervised_restart() {
        let root = fixture_root();
        let payload = root.join("payload");
        let data = root.join("data");
        let home = root.join("home");
        fs::create_dir_all(payload.join("dist-server/server")).expect("create payload layout");
        fs::create_dir_all(&home).expect("create workspace home");

        let node = if cfg!(windows) {
            let target = payload.join("node.exe");
            fs::copy(node_source(), &target).expect("copy Node executable into fake payload");
            target
        } else {
            let target = payload.join("node");
            #[cfg(unix)]
            std::os::unix::fs::symlink(node_source(), &target)
                .expect("link Node executable into fake payload");
            target
        };
        assert!(node.is_file());

        let pid_file =
            serde_json::to_string(&data.join("worker.pid").to_string_lossy().to_string())
                .expect("serialize worker pid path");
        let entry = format!(
            r#"
import {{ spawn }} from 'node:child_process';
import {{ createServer }} from 'node:http';
import {{ writeFileSync }} from 'node:fs';
const worker = spawn(process.execPath, ['-e', 'setInterval(() => {{}}, 1000)'], {{ stdio: 'ignore' }});
writeFileSync({pid_file}, String(worker.pid));
const server = createServer((request, response) => {{
  if (request.url !== '/desktop/shutdown' || request.headers['x-gajae-supervisor-key'] !== process.env.GJC_DESKTOP_SUPERVISOR_KEY) {{
    response.writeHead(401); response.end(); return;
  }}
  response.writeHead(202, {{ 'content-length': '0', connection: 'close' }}); response.end();
  setTimeout(() => {{ worker.kill(); server.close(() => process.exit(0)); }}, 10);
}});
server.listen(0, '127.0.0.1', () => console.log(JSON.stringify({{
  kind: 'gajae-desktop-ready', host: '127.0.0.1', port: server.address().port,
  pid: process.pid, protocolVersion: 1,
}})));
"#
        );
        fs::write(payload.join("dist-server/server/index.js"), entry)
            .expect("write fake server entry");

        let mut runtime =
            LocalRuntime::start(&payload, &data, &home).expect("start supervised fake runtime");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&data)
                    .expect("runtime data metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o700,
                "runtime databases and credentials must live in a private directory"
            );
            assert_eq!(
                fs::metadata(&home)
                    .expect("workspace metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o700,
                "standalone workspace root must be private"
            );
            assert_eq!(
                fs::metadata(data.join("worker.pid"))
                    .expect("worker pid metadata")
                    .permissions()
                    .mode()
                    & 0o777,
                0o600,
                "runtime-created files must inherit the owner-only umask"
            );
        }
        assert_ne!(
            runtime.key, runtime.supervisor_key,
            "workspace and supervisor privileges must be separate"
        );
        let first_worker = worker_pid(&data);
        assert!(
            process_is_alive(first_worker),
            "worker must be alive before the simulated Node crash"
        );

        runtime
            .child
            .kill()
            .expect("simulate unexpected Node process crash");
        assert!(
            wait_for_child_exit(&mut runtime.child, Duration::from_secs(5)),
            "Node process must exit after simulated crash"
        );
        assert!(
            !runtime.alive(),
            "the supervisor must detect the unexpected Node exit"
        );
        assert!(
            wait_for_process_exit(first_worker, Duration::from_secs(5)),
            "the supervisor must reap workers that outlive the crashed Node parent"
        );
        drop(runtime);

        let mut restarted = LocalRuntime::start(&payload, &data, &home)
            .expect("supervisor must be able to restart the local runtime after cleanup");
        let second_worker = worker_pid(&data);
        assert_ne!(
            first_worker, second_worker,
            "restart must not reuse the old worker process"
        );
        assert!(
            process_is_alive(second_worker),
            "restarted runtime worker must be alive"
        );
        assert!(
            restarted.alive(),
            "restarted server must remain running until graceful shutdown"
        );
        drop(restarted);
        assert!(
            wait_for_process_exit(second_worker, Duration::from_secs(8)),
            "graceful shutdown after recovery must reap the restarted worker"
        );

        let _ = fs::remove_dir_all(root);
    }
}

#[cfg(all(test, windows))]
mod windows_job_tests {
    use super::*;
    use std::{fs, process::Stdio};
    use windows_sys::Win32::{
        Foundation::{CloseHandle, WAIT_TIMEOUT},
        System::Threading::{OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE},
    };

    fn process_is_alive(pid: u32) -> bool {
        let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
        if handle.is_null() {
            return false;
        }
        let state = unsafe { WaitForSingleObject(handle, 0) };
        unsafe { CloseHandle(handle) };
        state == WAIT_TIMEOUT
    }

    #[test]
    fn closing_runtime_job_terminates_the_server_and_its_later_descendants() {
        let child_pid_path =
            std::env::temp_dir().join(format!("gajae-job-child-{}.txt", uuid::Uuid::new_v4()));
        let escaped_path = child_pid_path.to_string_lossy().replace('\'', "''");
        let script = format!(
            "Start-Sleep -Milliseconds 500; $child = Start-Process -FilePath 'cmd.exe' -ArgumentList '/C ping -n 30 127.0.0.1 >NUL' -PassThru -WindowStyle Hidden; Set-Content -LiteralPath '{escaped_path}' -Value $child.Id; Start-Sleep -Seconds 30"
        );
        let job = create_runtime_job().expect("create runtime job");
        let mut parent = Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("start delayed process tree");
        assign_runtime_job(&job, &parent).expect("assign runtime to kill-on-close job");
        let parent_pid = parent.id();
        let deadline = Instant::now() + Duration::from_secs(10);
        let descendant_pid = loop {
            if let Ok(value) = fs::read_to_string(&child_pid_path) {
                if let Ok(pid) = value.trim().parse::<u32>() {
                    break pid;
                }
            }
            assert!(
                Instant::now() < deadline,
                "PowerShell did not create the descendant fixture"
            );
            std::thread::sleep(Duration::from_millis(50));
        };
        assert!(
            process_is_alive(parent_pid),
            "supervised parent should be alive before job close"
        );
        assert!(
            process_is_alive(descendant_pid),
            "supervised descendant should be alive before job close"
        );

        drop(job);
        let deadline = Instant::now() + Duration::from_secs(5);
        while (process_is_alive(parent_pid) || process_is_alive(descendant_pid))
            && Instant::now() < deadline
        {
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = parent.try_wait();
        let _ = fs::remove_file(&child_pid_path);
        assert!(
            !process_is_alive(parent_pid),
            "closing the runtime job must kill the server process"
        );
        assert!(
            !process_is_alive(descendant_pid),
            "closing the runtime job must kill server descendants"
        );
    }
}
