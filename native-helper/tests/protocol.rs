//! End-to-end NDJSON tests for the compiled helper.
//!
//! These tests spawn the real helper binary and a few harmless Windows console
//! children (`cmd.exe` + `echo`/`more`/`ping`). No network or project files.

use magi_helper::json::{self, Json};
use magi_helper::jobj;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::os::windows::process::CommandExt;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::thread;
use std::time::{Duration, Instant};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CMD: &str = r"C:\Windows\System32\cmd.exe";

struct Proc {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Json>,
    pending: RefCell<VecDeque<Json>>,
    _reader: thread::JoinHandle<()>,
}

impl Proc {
    fn spawn() -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_magi-win32-helper"))
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .expect("spawn helper");
        let stdin = child.stdin.take().expect("helper stdin");
        let stdout = child.stdout.take().expect("helper stdout");
        let (tx, rx) = channel();
        let reader = thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                let value = json::parse(&line).expect("valid JSON from helper");
                if tx.send(value).is_err() {
                    break;
                }
            }
        });
        Self {
            child,
            stdin,
            rx,
            pending: RefCell::new(VecDeque::new()),
            _reader: reader,
        }
    }

    fn send(&mut self, value: Json) {
        self.stdin
            .write_all(value.stringify().as_bytes())
            .expect("write request");
        self.stdin.write_all(b"\n").expect("write newline");
        self.stdin.flush().expect("flush request");
    }

    fn wait_for<F>(&self, timeout: Duration, pred: F) -> Json
    where
        F: Fn(&Json) -> bool,
    {
        let deadline = Instant::now() + timeout;
        loop {
            let pos = self.pending.borrow().iter().position(&pred);
            if let Some(pos) = pos {
                return self.pending.borrow_mut().remove(pos).unwrap();
            }
            let now = Instant::now();
            if now >= deadline {
                panic!("timed out waiting for helper event");
            }
            match self.rx.recv_timeout(deadline - now) {
                Ok(value) => {
                    if pred(&value) {
                        return value;
                    }
                    self.pending.borrow_mut().push_back(value);
                }
                Err(e) => panic!("helper event channel: {e}"),
            }
        }
    }

    fn ready(&self) -> Json {
        self.wait_for(Duration::from_secs(5), |v| {
            v.get("evt").and_then(Json::as_str) == Some("ready")
        })
    }

    fn reply(&self, id: &str) -> Json {
        self.wait_for(Duration::from_secs(5), |v| {
            v.get("id").and_then(Json::as_str) == Some(id)
        })
    }

    fn event(&self, evt: &str) -> Json {
        self.wait_for(Duration::from_secs(10), |v| {
            v.get("evt").and_then(Json::as_str) == Some(evt)
        })
    }

    fn spawn_cmd(&mut self, id: &str, proc_id: &str, command: &str) {
        self.send(jobj! {
            "v" => 1,
            "id" => id,
            "cmd" => "spawn",
            "procId" => proc_id,
            "exe" => CMD,
            "args" => vec![Json::from("/Q"), Json::from("/D"), Json::from("/C"), Json::from(command)],
            "cwd" => std::env::current_dir().unwrap().to_string_lossy().to_string(),
            "graceful" => jobj! { "method" => "auto", "timeoutMs" => 500 }
        });
    }

    fn kill_all(&mut self, id: &str) {
        self.send(jobj! {
            "v" => 1,
            "id" => id,
            "cmd" => "kill",
            "all" => true
        });
    }
}

impl Drop for Proc {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn ok(value: &Json) -> bool {
    value.get("ok").and_then(Json::as_bool).unwrap_or(false)
}

fn b64_decode(data: &str) -> Vec<u8> {
    let mut out = Vec::new();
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
            _ => return out,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    out
}

#[test]
fn ready_and_spawn_echo() {
    let mut helper = Proc::spawn();
    let ready = helper.ready();
    assert_eq!(
        ready
            .get("capabilities")
            .and_then(|c| c.get("jobObjects"))
            .and_then(Json::as_bool),
        Some(true)
    );

    helper.spawn_cmd("s1", "echo", "echo hello");
    let spawned = helper.reply("s1");
    assert!(ok(&spawned), "spawn failed: {}", spawned.stringify());

    let output = helper.event("proc.stdout");
    let bytes = b64_decode(output.get("data").and_then(Json::as_str).unwrap());
    assert!(
        String::from_utf8_lossy(&bytes).contains("hello"),
        "stdout was {:?}",
        String::from_utf8_lossy(&bytes)
    );

    let exited = helper.event("proc.exited");
    assert_eq!(
        exited.get("procId").and_then(Json::as_str),
        Some("echo")
    );
}

#[test]
fn write_reaches_child_stdin() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.spawn_cmd("w1", "more", "more");
    assert!(ok(&helper.reply("w1")));

    helper.send(jobj! {
        "v" => 1,
        "id" => "w2",
        "cmd" => "write",
        "procId" => "more",
        "data" => "hello-from-stdin\r\n",
        "encoding" => "utf8"
    });
    assert!(ok(&helper.reply("w2")));

    helper.send(jobj! {
        "v" => 1,
        "id" => "w3",
        "cmd" => "stop",
        "procId" => "more",
        "graceMs" => 2000
    });
    let stopped = helper.reply("w3");
    assert!(ok(&stopped));

    let output = helper.event("proc.stdout");
    let bytes = b64_decode(output.get("data").and_then(Json::as_str).unwrap());
    assert!(
        String::from_utf8_lossy(&bytes).contains("hello-from-stdin"),
        "stdout was {:?}",
        String::from_utf8_lossy(&bytes)
    );
}

#[test]
fn stop_times_out_then_kill_succeeds() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.spawn_cmd("p1", "ping", "ping -n 60 127.0.0.1 >nul");
    assert!(ok(&helper.reply("p1")));

    helper.send(jobj! {
        "v" => 1,
        "id" => "p2",
        "cmd" => "stop",
        "procId" => "ping",
        "graceMs" => 200
    });
    let stopped = helper.reply("p2");
    assert!(ok(&stopped));
    assert_eq!(stopped.get("exited").and_then(Json::as_bool), Some(false));

    helper.send(jobj! {
        "v" => 1,
        "id" => "p3",
        "cmd" => "kill",
        "procId" => "ping"
    });
    let killed = helper.reply("p3");
    assert!(ok(&killed), "kill failed: {}", killed.stringify());
    assert_eq!(killed.get("forced").and_then(Json::as_bool), Some(true));

    let exited = helper.event("proc.exited");
    assert_eq!(
        exited.get("procId").and_then(Json::as_str),
        Some("ping")
    );
    assert_eq!(
        exited.get("forced").and_then(Json::as_bool),
        Some(true)
    );
}

#[test]
fn kill_all_stops_every_child() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.spawn_cmd("a1", "ping-a", "ping -n 60 127.0.0.1 >nul");
    assert!(ok(&helper.reply("a1")));
    helper.spawn_cmd("a2", "ping-b", "ping -n 60 127.0.0.1 >nul");
    assert!(ok(&helper.reply("a2")));

    helper.kill_all("a3");
    let killed = helper.reply("a3");
    assert!(ok(&killed));
    let list = killed.get("killed").and_then(Json::as_arr).unwrap();
    assert_eq!(list.len(), 2);
    assert!(list.iter().all(|v| {
        v.get("exited")
            .and_then(Json::as_bool)
            .unwrap_or(false)
    }));
}

#[test]
fn telemetry_tick_has_real_containers() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.send(jobj! {
        "v" => 1,
        "id" => "t1",
        "cmd" => "telemetry.start",
        "intervalMs" => 1000
    });
    assert!(ok(&helper.reply("t1")));

    let tick = helper.event("telemetry");
    let sample = tick.get("sample").expect("sample");
    let cpus = sample
        .get("cpu")
        .and_then(|c| c.get("logicalCpus"))
        .and_then(Json::as_f64)
        .unwrap_or(0.0);
    assert!(cpus >= 1.0, "logicalCpus missing");
    let total = sample
        .get("memory")
        .and_then(|m| m.get("totalBytes"))
        .and_then(Json::as_f64)
        .unwrap_or(0.0);
    assert!(total > 0.0, "memory total missing");
    assert!(sample.get("gpus").and_then(Json::as_arr).is_some());

    helper.send(jobj! {
        "v" => 1,
        "id" => "t2",
        "cmd" => "telemetry.stop"
    });
    assert!(ok(&helper.reply("t2")));
}

#[test]
fn spawn_failure_is_fail_closed() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.send(jobj! {
        "v" => 1,
        "id" => "f1",
        "cmd" => "spawn",
        "procId" => "missing",
        "exe" => r"C:\definitely-not-a-real\magi.exe",
        "cwd" => std::env::temp_dir().to_string_lossy().to_string()
    });
    let reply = helper.reply("f1");
    assert!(!ok(&reply));
    let code = reply
        .get("error")
        .and_then(|e| e.get("code"))
        .and_then(Json::as_str)
        .unwrap_or("");
    assert_eq!(code, "EXE_NOT_FOUND");
}

#[test]
fn status_and_shutdown_are_clean() {
    let mut helper = Proc::spawn();
    helper.ready();
    helper.send(jobj! { "v" => 1, "id" => "q1", "cmd" => "status" });
    let status = helper.reply("q1");
    assert!(ok(&status));
    assert!(status.get("procs").and_then(Json::as_arr).is_some());
    assert!(status.get("telemetry").is_some());

    helper.send(jobj! {
        "v" => 1,
        "id" => "q2",
        "cmd" => "shutdown",
        "graceMs" => 200
    });
    let reply = helper.reply("q2");
    assert!(ok(&reply));
    let _ = helper.child.wait();
}
