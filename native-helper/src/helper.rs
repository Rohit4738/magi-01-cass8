//! NDJSON protocol implementation and process supervision.

use crate::json::{self, Json};
use crate::jobj;
use crate::telemetry::Sampler;
use crate::win;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::os::windows::io::FromRawHandle;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, Receiver, SyncSender, TrySendError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_LINE: usize = 1024 * 1024;
const QUEUE_CAPACITY: usize = 256;
const CHUNK: usize = 64 * 1024;

pub fn run() {
    let (out, writer) = Output::start();
    let seq = Arc::new(AtomicU64::new(1));
    out.send(event_line(&seq, "ready", ready_fields()));

    let map: ProcMap = Arc::new(Mutex::new(HashMap::new()));
    let telemetry = TelemetryCtl::new();
    let stdin = std::io::stdin();
    let mut reader = BufReader::new(stdin.lock());

    loop {
        let mut buf = Vec::new();
        match reader.read_until(b'\n', &mut buf) {
            Ok(0) => {
                shutdown_all(&map, &out, &seq, &telemetry, 3000, None);
                break;
            }
            Ok(_) => {}
            Err(_) => {
                shutdown_all(&map, &out, &seq, &telemetry, 3000, None);
                break;
            }
        }
        if buf.len() > MAX_LINE {
            out.send(event_line(
                &seq,
                "helper.warning",
                vec![
                    ("code", "LINE_TOO_LONG".into()),
                    ("message", "request exceeded 1 MiB and was discarded".into()),
                ],
            ));
            continue;
        }
        while matches!(buf.last(), Some(b'\n') | Some(b'\r')) {
            buf.pop();
        }
        if buf.is_empty() {
            continue;
        }
        let text = match std::str::from_utf8(&buf) {
            Ok(s) => s,
            Err(_) => {
                out.send(event_line(
                    &seq,
                    "helper.warning",
                    vec![
                        ("code", "INVALID_UTF8".into()),
                        ("message", "request was not valid UTF-8".into()),
                    ],
                ));
                continue;
            }
        };
        let req = match json::parse(text) {
            Ok(v) => v,
            Err(e) => {
                out.send(event_line(
                    &seq,
                    "helper.warning",
                    vec![
                        ("code", "INVALID_JSON".into()),
                        ("message", e.into()),
                    ],
                ));
                continue;
            }
        };
        let id = req.get("id").and_then(Json::as_str).unwrap_or("").to_string();
        let version = req.get("v").and_then(Json::as_f64).unwrap_or(1.0);
        if version != 1.0 {
            reply_err(&out, &id, "PROTOCOL_VERSION", "v must be 1", 0);
            continue;
        }
        let cmd = req.get("cmd").and_then(Json::as_str).unwrap_or("");
        match cmd {
            "spawn" => cmd_spawn(&req, &id, &out, &map, &seq),
            "write" => cmd_write(&req, &id, &out, &map),
            "stop" => cmd_stop(&req, &id, &out, &map),
            "kill" => cmd_kill(&req, &id, &out, &map),
            "status" => cmd_status(&req, &id, &out, &map, &telemetry),
            "telemetry.start" => cmd_telemetry_start(&req, &id, &out, &map, &telemetry, &seq),
            "telemetry.stop" => cmd_telemetry_stop(&id, &out, &telemetry),
            "shutdown" => {
                let grace = req.get("graceMs").and_then(Json::as_f64).unwrap_or(3000.0);
                let grace = clamp_u64(grace, 0, 30000);
                shutdown_all(&map, &out, &seq, &telemetry, grace, Some(&id));
                break;
            }
            _ => reply_err(&out, &id, "UNKNOWN_COMMAND", "unknown cmd", 0),
        }
    }
    drop(out);
    let _ = writer.join();
}

type ProcMap = Arc<Mutex<HashMap<String, Arc<Managed>>>>;

struct Managed {
    proc_id: String,
    pid: u32,
    process: win::HANDLE,
    job: win::HANDLE,
    stdin: Mutex<Option<win::HANDLE>>,
    exit_event: win::HANDLE,
    created_filetime: u64,
    started: Instant,
    forced: AtomicBool,
    readers: AtomicUsize,
    dropped: AtomicUsize,
    kill_tree: bool,
    graceful: Graceful,
    grace_timeout: u32,
}

unsafe impl Send for Managed {}
unsafe impl Sync for Managed {}

impl Drop for Managed {
    fn drop(&mut self) {
        if let Ok(mut stdin) = self.stdin.lock() {
            if let Some(h) = stdin.take() {
                win::close_handle(h);
            }
        }
        win::close_handle(self.process);
        win::close_handle(self.job);
        win::close_handle(self.exit_event);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Graceful {
    Auto,
    StdinEof,
    WmClose,
    None,
}

// ---------------------------------------------------------------------------
// Output queue

enum OutMsg {
    Line {
        line: String,
        ack: Option<SyncSender<()>>,
    },
}

#[derive(Clone)]
struct Output {
    tx: SyncSender<OutMsg>,
    depth: Arc<AtomicUsize>,
}

impl Output {
    fn start() -> (Self, thread::JoinHandle<()>) {
        let (tx, rx) = sync_channel::<OutMsg>(QUEUE_CAPACITY);
        let depth = Arc::new(AtomicUsize::new(0));
        let writer_depth = depth.clone();
        let writer = thread::spawn(move || writer_loop(rx, writer_depth));
        (
            Self {
                tx,
                depth,
            },
            writer,
        )
    }

    fn send(&self, line: String) -> bool {
        self.depth.fetch_add(1, Ordering::SeqCst);
        if self
            .tx
            .send(OutMsg::Line { line, ack: None })
            .is_err()
        {
            self.depth.fetch_sub(1, Ordering::SeqCst);
            return false;
        }
        true
    }

    fn send_ack(&self, line: String) -> bool {
        let (ack_tx, ack_rx) = sync_channel::<()>(0);
        self.depth.fetch_add(1, Ordering::SeqCst);
        if self
            .tx
            .send(OutMsg::Line {
                line,
                ack: Some(ack_tx),
            })
            .is_err()
        {
            self.depth.fetch_sub(1, Ordering::SeqCst);
            return false;
        }
        ack_rx.recv_timeout(Duration::from_secs(2)).is_ok()
    }

    fn try_send(&self, line: String) -> bool {
        self.depth.fetch_add(1, Ordering::SeqCst);
        match self.tx.try_send(OutMsg::Line { line, ack: None }) {
            Ok(()) => true,
            Err(TrySendError::Full(_)) | Err(TrySendError::Disconnected(_)) => {
                self.depth.fetch_sub(1, Ordering::SeqCst);
                false
            }
        }
    }

    fn depth(&self) -> usize {
        self.depth.load(Ordering::Relaxed)
    }
}

fn writer_loop(rx: Receiver<OutMsg>, depth: Arc<AtomicUsize>) {
    let stdout = std::io::stdout();
    let mut writer = std::io::BufWriter::new(stdout.lock());
    while let Ok(OutMsg::Line { line, ack }) = rx.recv() {
        let _ = writer.write_all(line.as_bytes());
        let _ = writer.write_all(b"\n");
        let _ = writer.flush();
        depth.fetch_sub(1, Ordering::SeqCst);
        if let Some(ack) = ack {
            let _ = ack.send(());
        }
    }
}

// ---------------------------------------------------------------------------
// Events and replies

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn event_line(seq: &AtomicU64, evt: &str, fields: Vec<(&str, Json)>) -> String {
    let mut pairs: Vec<(String, Json)> = vec![
        ("v".into(), 1.0.into()),
        ("evt".into(), evt.into()),
        ("seq".into(), seq.fetch_add(1, Ordering::SeqCst).into()),
        ("ts".into(), now_ms().into()),
    ];
    for (k, v) in fields {
        pairs.push((k.to_string(), v));
    }
    Json::Obj(pairs).stringify()
}

fn ready_fields() -> Vec<(&'static str, Json)> {
    vec![
        ("helperVersion", env!("CARGO_PKG_VERSION").into()),
        ("protocol", 1.0.into()),
        ("arch", format!(
            "{}-pc-windows-{}",
            std::env::consts::ARCH,
            if cfg!(target_env = "gnu") {
                "gnu"
            } else if cfg!(target_env = "msvc") {
                "msvc"
            } else {
                "unknown"
            }
        ).into()),
        (
            "capabilities",
            jobj! {
                "jobObjects" => true,
                "breakawayFromJob" => false,
                "telemetry" => jobj! {
                    "pdh" => true,
                    "dxgi" => true,
                    "nvml" => false
                }
            },
        ),
    ]
}

fn reply_ok(out: &Output, id: &str, fields: Vec<(&str, Json)>) {
    let mut pairs: Vec<(String, Json)> = vec![
        ("v".into(), 1.0.into()),
        ("id".into(), id.into()),
        ("ok".into(), true.into()),
    ];
    for (k, v) in fields {
        pairs.push((k.to_string(), v));
    }
    out.send(Json::Obj(pairs).stringify());
}

fn reply_err(out: &Output, id: &str, code: &str, message: &str, win32: u32) {
    let mut err = vec![
        ("code".to_string(), code.into()),
        ("message".to_string(), message.into()),
    ];
    if win32 != 0 {
        err.push(("win32".to_string(), win32.into()));
    }
    let pairs = vec![
        ("v".to_string(), 1.0.into()),
        ("id".to_string(), id.into()),
        ("ok".to_string(), false.into()),
        ("error".to_string(), Json::Obj(err)),
    ];
    out.send(Json::Obj(pairs).stringify());
}

// ---------------------------------------------------------------------------
// Commands

fn cmd_spawn(req: &Json, id: &str, out: &Output, map: &ProcMap, seq: &Arc<AtomicU64>) {
    let proc_id = match req.get("procId").and_then(Json::as_str) {
        Some(s) if !s.is_empty() => s.to_string(),
        _ => return reply_err(out, id, "INVALID_ARGUMENT", "procId is required", 0),
    };
    if map.lock().unwrap().contains_key(&proc_id) {
        return reply_err(out, id, "PROC_EXISTS", "procId is already live", 0);
    }
    let exe = match req.get("exe").and_then(Json::as_str) {
        Some(s) => s.to_string(),
        None => return reply_err(out, id, "INVALID_ARGUMENT", "exe is required", 0),
    };
    let cwd = match req.get("cwd").and_then(Json::as_str) {
        Some(s) => s.to_string(),
        None => return reply_err(out, id, "INVALID_ARGUMENT", "cwd is required", 0),
    };
    let args = match req.get("args") {
        None => Vec::new(),
        Some(Json::Arr(items)) => {
            let mut args = Vec::new();
            for item in items {
                match item.as_str() {
                    Some(s) => args.push(s.to_string()),
                    None => {
                        return reply_err(out, id, "INVALID_ARGUMENT", "args must be strings", 0)
                    }
                }
            }
            args
        }
        _ => return reply_err(out, id, "INVALID_ARGUMENT", "args must be an array", 0),
    };
    let mut env = Vec::new();
    if let Some(Json::Obj(pairs)) = req.get("env") {
        for (k, v) in pairs {
            match v.as_str() {
                Some(s) => env.push((k.clone(), s.to_string())),
                None => return reply_err(out, id, "ENV_INVALID", "env values must be strings", 0),
            }
        }
    } else if req.get("env").is_some() {
        return reply_err(out, id, "ENV_INVALID", "env must be an object", 0);
    }
    let env_mode = match req.get("envMode").and_then(Json::as_str) {
        Some("replace") => win::EnvMode::Replace,
        _ => win::EnvMode::Inherit,
    };
    let stdin = req.get("stdin").and_then(Json::as_bool).unwrap_or(true);
    let stdout = req.get("stdout").and_then(Json::as_bool).unwrap_or(true);
    let stderr = req.get("stderr").and_then(Json::as_bool).unwrap_or(true);
    let no_window = req.get("noWindow").and_then(Json::as_bool).unwrap_or(true);
    let kill_tree = req
        .get("killTreeOnRootExit")
        .and_then(Json::as_bool)
        .unwrap_or(true);
    let (graceful, grace_timeout) = parse_graceful(req.get("graceful"));

    let opts = win::SpawnOptions {
        exe,
        args,
        cwd,
        env,
        env_mode,
        stdin,
        stdout,
        stderr,
        no_window,
        kill_tree_on_root_exit: kill_tree,
    };
    let spawned = match win::spawn(&opts) {
        Ok(s) => s,
        Err(e) => return reply_err(out, id, e.code, &e.message, e.win32),
    };
    let exit_event = win::create_event().unwrap_or(std::ptr::null_mut());
    let managed = Arc::new(Managed {
        proc_id: proc_id.clone(),
        pid: spawned.pid,
        process: spawned.process,
        job: spawned.job,
        stdin: Mutex::new(spawned.stdin),
        exit_event,
        created_filetime: spawned.created_filetime,
        started: Instant::now(),
        forced: AtomicBool::new(false),
        readers: AtomicUsize::new(0),
        dropped: AtomicUsize::new(0),
        kill_tree,
        graceful,
        grace_timeout,
    });
    map.lock().unwrap().insert(proc_id.clone(), managed.clone());

    reply_ok(
        out,
        id,
        vec![
            ("procId", proc_id.as_str().into()),
            ("pid", spawned.pid.into()),
            ("createdAt", spawned.created_at.as_str().into()),
            (
                "createdAtFiletime",
                spawned.created_filetime.to_string().into(),
            ),
            ("isolated", true.into()),
        ],
    );

    if let Some(handle) = spawned.stdout {
        start_reader(handle, managed.clone(), out.clone(), seq.clone(), "proc.stdout");
    }
    if let Some(handle) = spawned.stderr {
        start_reader(handle, managed.clone(), out.clone(), seq.clone(), "proc.stderr");
    }
    let wait_map = map.clone();
    let wait_out = out.clone();
    let wait_seq = seq.clone();
    thread::spawn(move || wait_proc(managed, wait_map, wait_out, wait_seq));
}

fn parse_graceful(value: Option<&Json>) -> (Graceful, u32) {
    let Some(obj) = value else {
        return (Graceful::Auto, 3000);
    };
    let method = match obj.get("method").and_then(Json::as_str) {
        Some("stdin_eof") => Graceful::StdinEof,
        Some("wm_close") => Graceful::WmClose,
        Some("none") => Graceful::None,
        _ => Graceful::Auto,
    };
    let timeout = clamp_u64(
        obj.get("timeoutMs")
            .and_then(Json::as_f64)
            .unwrap_or(3000.0),
        0,
        30000,
    ) as u32;
    (method, timeout)
}

fn start_reader(
    handle: win::HANDLE,
    proc: Arc<Managed>,
    out: Output,
    seq: Arc<AtomicU64>,
    evt: &'static str,
) {
    proc.readers.fetch_add(1, Ordering::SeqCst);
    let proc_id = proc.proc_id.clone();
    let raw_handle = handle as usize;
    thread::spawn(move || {
        let mut file = unsafe { std::fs::File::from_raw_handle(raw_handle as win::HANDLE as _) };
        let mut buf = vec![0u8; CHUNK];
        loop {
            match file.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let data = b64_encode(&buf[..n]);
                    let line = event_line(
                        &seq,
                        evt,
                        vec![
                            ("procId", proc_id.as_str().into()),
                            ("data", data.into()),
                            ("encoding", "base64".into()),
                            ("truncated", false.into()),
                        ],
                    );
                    if !out.try_send(line) {
                        proc.dropped.fetch_add(n, Ordering::Relaxed);
                    }
                }
                Err(e) => {
                    if e.raw_os_error() != Some(win::ERROR_BROKEN_PIPE as i32)
                        && e.raw_os_error() != Some(win::ERROR_PIPE_NOT_CONNECTED as i32)
                    {
                        let line = event_line(
                            &seq,
                            "helper.warning",
                            vec![
                                ("code", "READ_FAILED".into()),
                                ("procId", proc_id.as_str().into()),
                                ("message", e.to_string().into()),
                            ],
                        );
                        let _ = out.try_send(line);
                    }
                    break;
                }
            }
        }
        proc.readers.fetch_sub(1, Ordering::SeqCst);
    });
}

fn wait_proc(proc: Arc<Managed>, map: ProcMap, out: Output, seq: Arc<AtomicU64>) {
    win::wait_event(proc.process, win::INFINITE);
    if proc.kill_tree {
        win::terminate_job(proc.job);
        if !win::wait_job_empty(proc.job, 2000) {
            let line = event_line(
                &seq,
                "helper.warning",
                vec![
                    ("code", "JOB_NOT_EMPTY".into()),
                    ("procId", proc.proc_id.as_str().into()),
                    ("message", "job still has active processes after root exit".into()),
                ],
            );
            out.send(line);
            win::terminate_job(proc.job);
        }
    } else if !win::wait_job_empty(proc.job, 10000) {
        let line = event_line(
            &seq,
            "helper.warning",
            vec![
                ("code", "JOB_NOT_EMPTY".into()),
                ("procId", proc.proc_id.as_str().into()),
                ("message", "child processes remain; terminating job".into()),
            ],
        );
        out.send(line);
        win::terminate_job(proc.job);
        win::wait_job_empty(proc.job, 1000);
    }

    // Let the pipe readers drain the tail before the exit event.
    let drain_start = Instant::now();
    while proc.readers.load(Ordering::SeqCst) > 0 && drain_start.elapsed() < Duration::from_millis(500)
    {
        thread::sleep(Duration::from_millis(10));
    }

    let code = win::exit_code(proc.process);
    let forced = proc.forced.load(Ordering::SeqCst);
    let dropped = proc.dropped.load(Ordering::SeqCst);
    let line = event_line(
        &seq,
        "proc.exited",
        vec![
            ("procId", proc.proc_id.as_str().into()),
            ("pid", proc.pid.into()),
            ("createdAtFiletime", proc.created_filetime.to_string().into()),
            ("exitCode", code.into()),
            ("reason", if forced { "killed".into() } else { "exited".into() }),
            ("forced", forced.into()),
            ("uptimeMs", (proc.started.elapsed().as_millis() as u64).into()),
            ("droppedBytes", dropped.into()),
        ],
    );
    out.send(line);
    win::set_event(proc.exit_event);
    map.lock().unwrap().remove(&proc.proc_id);
}

fn cmd_write(req: &Json, id: &str, out: &Output, map: &ProcMap) {
    let Some(proc_id) = req.get("procId").and_then(Json::as_str) else {
        return reply_err(out, id, "INVALID_ARGUMENT", "procId is required", 0);
    };
    let Some(data) = req.get("data").and_then(Json::as_str) else {
        return reply_err(out, id, "INVALID_ARGUMENT", "data is required", 0);
    };
    let bytes = match req.get("encoding").and_then(Json::as_str).unwrap_or("utf8") {
        "base64" => match b64_decode(data) {
            Ok(v) => v,
            Err(e) => return reply_err(out, id, "INVALID_ARGUMENT", &e, 0),
        },
        "utf8" => data.as_bytes().to_vec(),
        _ => return reply_err(out, id, "INVALID_ARGUMENT", "encoding must be utf8 or base64", 0),
    };
    let proc = map.lock().unwrap().get(proc_id).cloned();
    let Some(proc) = proc else {
        return reply_err(out, id, "PROC_NOT_FOUND", "unknown procId", 0);
    };
    let stdin = proc.stdin.lock().unwrap();
    let Some(handle) = *stdin else {
        return reply_err(out, id, "STDIN_CLOSED", "stdin is closed for this process", 0);
    };
    match win::write_all(handle, &bytes) {
        Ok(()) => reply_ok(out, id, vec![]),
        Err(e) => reply_err(out, id, "WRITE_FAILED", "WriteFile failed", e),
    }
}

fn cmd_stop(req: &Json, id: &str, out: &Output, map: &ProcMap) {
    let Some(proc_id) = req.get("procId").and_then(Json::as_str) else {
        return reply_err(out, id, "INVALID_ARGUMENT", "procId is required", 0);
    };
    let proc = map.lock().unwrap().get(proc_id).cloned();
    let Some(proc) = proc else {
        return reply_err(out, id, "PROC_NOT_FOUND", "unknown procId", 0);
    };
    let grace = clamp_u64(
        req.get("graceMs")
            .and_then(Json::as_f64)
            .unwrap_or(proc.grace_timeout as f64),
        0,
        30000,
    ) as u32;
    let method = graceful_stop(&proc);
    let exited = if !proc.exit_event.is_null() {
        win::wait_event(proc.exit_event, grace)
    } else {
        win::wait_event(proc.process, grace)
    };
    reply_ok(
        out,
        id,
        vec![
            ("procId", proc_id.into()),
            ("exited", exited.into()),
            ("method", method.into()),
        ],
    );
}

fn graceful_stop(proc: &Managed) -> &'static str {
    let mut try_stdin = matches!(proc.graceful, Graceful::Auto | Graceful::StdinEof);
    let mut try_wm = matches!(proc.graceful, Graceful::Auto | Graceful::WmClose);
    if proc.graceful == Graceful::None {
        try_stdin = false;
        try_wm = false;
    }
    if try_stdin {
        if let Ok(mut stdin) = proc.stdin.lock() {
            if let Some(h) = stdin.take() {
                win::close_handle(h);
                return "stdin_eof";
            }
        }
    }
    if try_wm {
        let hwnd = win::window_for_pid(proc.pid);
        if win::post_close(hwnd) {
            return "wm_close";
        }
    }
    "none"
}

fn cmd_kill(req: &Json, id: &str, out: &Output, map: &ProcMap) {
    let all = req.get("all").and_then(Json::as_bool).unwrap_or(false);
    if all {
        let procs: Vec<Arc<Managed>> = map.lock().unwrap().values().cloned().collect();
        let mut killed = Vec::new();
        for proc in &procs {
            force_kill(proc);
        }
        for proc in &procs {
            let exited = if !proc.exit_event.is_null() {
                win::wait_event(proc.exit_event, 2000)
            } else {
                win::wait_event(proc.process, 2000)
            };
            let mut exited = exited;
            if !exited {
                win::terminate_process(proc.process);
                exited = if !proc.exit_event.is_null() {
                    win::wait_event(proc.exit_event, 1000)
                } else {
                    win::wait_event(proc.process, 1000)
                };
            }
            killed.push(jobj! {
                "procId" => proc.proc_id.as_str(),
                "exited" => exited,
                "exitCode" => win::exit_code(proc.process)
            });
        }
        return reply_ok(
            out,
            id,
            vec![("killed", Json::Arr(killed)), ("forced", true.into())],
        );
    }
    let Some(proc_id) = req.get("procId").and_then(Json::as_str) else {
        return reply_err(out, id, "INVALID_ARGUMENT", "procId or all:true is required", 0);
    };
    let proc = map.lock().unwrap().get(proc_id).cloned();
    let Some(proc) = proc else {
        return reply_err(out, id, "PROC_NOT_FOUND", "unknown procId", 0);
    };
    force_kill(&proc);
    let mut exited = if !proc.exit_event.is_null() {
        win::wait_event(proc.exit_event, 2000)
    } else {
        win::wait_event(proc.process, 2000)
    };
    if !exited {
        win::terminate_process(proc.process);
        exited = if !proc.exit_event.is_null() {
            win::wait_event(proc.exit_event, 1000)
        } else {
            win::wait_event(proc.process, 1000)
        };
    }
    reply_ok(
        out,
        id,
        vec![
            ("procId", proc_id.into()),
            ("exited", exited.into()),
            ("exitCode", win::exit_code(proc.process).into()),
            ("forced", true.into()),
        ],
    );
}

fn force_kill(proc: &Managed) {
    proc.forced.store(true, Ordering::SeqCst);
    if !win::terminate_job(proc.job) {
        win::terminate_process(proc.process);
    }
}

fn cmd_status(req: &Json, id: &str, out: &Output, map: &ProcMap, telemetry: &TelemetryCtl) {
    let _ = req;
    let procs: Vec<Json> = map
        .lock()
        .unwrap()
        .values()
        .map(|p| {
            jobj! {
                "procId" => p.proc_id.as_str(),
                "pid" => p.pid,
                "createdAtFiletime" => p.created_filetime.to_string(),
                "isolated" => true,
                "uptimeMs" => p.started.elapsed().as_millis() as u64,
                "readers" => p.readers.load(Ordering::Relaxed),
                "droppedBytes" => p.dropped.load(Ordering::Relaxed)
            }
        })
        .collect();
    reply_ok(
        out,
        id,
        vec![
            ("procs", Json::Arr(procs)),
            ("queueDepth", out.depth().into()),
            (
                "telemetry",
                jobj! {
                    "running" => telemetry.running.load(Ordering::Relaxed),
                    "intervalMs" => telemetry.interval.load(Ordering::Relaxed)
                },
            ),
        ],
    );
}

// ---------------------------------------------------------------------------
// Telemetry control

struct TelemetryCtl {
    running: Arc<AtomicBool>,
    generation: Arc<AtomicU64>,
    interval: Arc<AtomicU64>,
    include_gpu: Arc<AtomicBool>,
    include_processes: Arc<AtomicBool>,
}

impl TelemetryCtl {
    fn new() -> Self {
        Self {
            running: Arc::new(AtomicBool::new(false)),
            generation: Arc::new(AtomicU64::new(0)),
            interval: Arc::new(AtomicU64::new(1500)),
            include_gpu: Arc::new(AtomicBool::new(true)),
            include_processes: Arc::new(AtomicBool::new(true)),
        }
    }
}

fn cmd_telemetry_start(
    req: &Json,
    id: &str,
    out: &Output,
    map: &ProcMap,
    ctl: &TelemetryCtl,
    seq: &Arc<AtomicU64>,
) {
    let interval = clamp_u64(
        req.get("intervalMs").and_then(Json::as_f64).unwrap_or(1500.0),
        1000,
        2000,
    );
    let include_gpu = req
        .get("includeGpu")
        .and_then(Json::as_bool)
        .unwrap_or(true);
    let include_processes = req
        .get("includeProcesses")
        .and_then(Json::as_bool)
        .unwrap_or(true);
    ctl.interval.store(interval, Ordering::SeqCst);
    ctl.include_gpu.store(include_gpu, Ordering::SeqCst);
    ctl.include_processes
        .store(include_processes, Ordering::SeqCst);
    ctl.running.store(true, Ordering::SeqCst);
    let generation = ctl.generation.fetch_add(1, Ordering::SeqCst) + 1;

    let running = ctl.running.clone();
    let gen = ctl.generation.clone();
    let map = map.clone();
    let thread_out = out.clone();
    let seq = seq.clone();
    thread::spawn(move || {
        let mut sampler = Sampler::new();
        loop {
            if !running.load(Ordering::SeqCst) || gen.load(Ordering::SeqCst) != generation {
                break;
            }
            thread::sleep(Duration::from_millis(interval));
            if !running.load(Ordering::SeqCst) || gen.load(Ordering::SeqCst) != generation {
                break;
            }
            let procs: Vec<(String, u32, win::HANDLE)> = map
                .lock()
                .unwrap()
                .values()
                .map(|p| (p.proc_id.clone(), p.pid, p.process))
                .collect();
            let sample = sampler.sample(&procs, include_gpu, include_processes);
            let line = event_line(&seq, "telemetry", vec![("sample", sample)]);
            if !thread_out.try_send(line) {
                // Telemetry is the only droppable stream; the next tick carries
                // a fresh sample. Critical replies/exits use blocking sends.
            }
        }
    });

    reply_ok(
        out,
        id,
        vec![
            ("intervalMs", interval.into()),
            ("includeGpu", include_gpu.into()),
            ("includeProcesses", include_processes.into()),
        ],
    );
}

fn cmd_telemetry_stop(id: &str, out: &Output, ctl: &TelemetryCtl) {
    ctl.running.store(false, Ordering::SeqCst);
    ctl.generation.fetch_add(1, Ordering::SeqCst);
    reply_ok(out, id, vec![("running", false.into())]);
}

fn shutdown_all(
    map: &ProcMap,
    out: &Output,
    _seq: &Arc<AtomicU64>,
    ctl: &TelemetryCtl,
    grace: u64,
    id: Option<&str>,
) {
    ctl.running.store(false, Ordering::SeqCst);
    ctl.generation.fetch_add(1, Ordering::SeqCst);
    let procs: Vec<Arc<Managed>> = map.lock().unwrap().values().cloned().collect();
    for proc in &procs {
        graceful_stop(proc);
    }
    let start = Instant::now();
    for proc in &procs {
        let remaining = grace.saturating_sub(start.elapsed().as_millis() as u64);
        if !proc.exit_event.is_null() {
            win::wait_event(proc.exit_event, remaining as u32);
        }
    }
    let mut killed = 0usize;
    for proc in &procs {
        if win::process_alive(proc.process) {
            force_kill(proc);
            killed += 1;
        }
    }
    for proc in &procs {
        if !proc.exit_event.is_null() {
            win::wait_event(proc.exit_event, 2000);
        }
    }
    let fields = vec![
        ("stopped", procs.len().into()),
        ("killed", killed.into()),
    ];
    if let Some(id) = id {
        let mut pairs: Vec<(String, Json)> = vec![
            ("v".into(), 1.0.into()),
            ("id".into(), id.into()),
            ("ok".into(), true.into()),
        ];
        for (k, v) in fields {
            pairs.push((k.to_string(), v));
        }
        // Ack means the reply is flushed before the process exits.
        out.send_ack(Json::Obj(pairs).stringify());
    }
    std::process::exit(0);
}

// ---------------------------------------------------------------------------
// Encoding helpers

fn b64_encode(data: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity((data.len() + 2) / 3 * 4);
    for chunk in data.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(T[((n >> 18) & 63) as usize] as char);
        out.push(T[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            T[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            T[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn b64_decode(data: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity(data.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u8;
    for c in data.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' => continue,
            b'\r' | b'\n' | b' ' | b'\t' => continue,
            _ => return Err("invalid base64".into()),
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Ok(out)
}

fn clamp_u64(v: f64, min: u64, max: u64) -> u64 {
    if !v.is_finite() {
        return min;
    }
    (v.round() as i64).clamp(min as i64, max as i64) as u64
}
