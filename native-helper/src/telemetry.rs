//! Hardware telemetry: CPU, RAM, per-LUID GPU utilization and VRAM.
//!
//! GPU data comes from DXGI (adapter identity/total VRAM) plus PDH
//! (`GPU Engine` utilization, `GPU Adapter Memory` usage). Missing counters are
//! reported as `null`, never fabricated as zero.

use crate::json::Json;
use crate::jobj;
use crate::win;
use std::collections::HashMap;
use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::{null, null_mut};
use std::time::Instant;

const PDH_FMT_DOUBLE: u32 = 0x0000_0200;
const PDH_FMT_LARGE: u32 = 0x0000_0400;
const PDH_MORE_DATA: i32 = 0x8000_07D2u32 as i32;
const PDH_CSTATUS_VALID_DATA: u32 = 0x0000_0000;
const PDH_CSTATUS_NEW_DATA: u32 = 0x0000_0001;

type PdhQuery = *mut c_void;
type PdhCounter = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy)]
union PdhFmtValue {
    double_value: f64,
    large_value: i64,
    long_value: i32,
}

#[repr(C)]
#[derive(Clone, Copy)]
struct PdhFmtCounterValue {
    status: u32,
    value: PdhFmtValue,
}

#[repr(C)]
struct PdhFmtCounterValueItemW {
    sz_name: *mut u16,
    fmt_value: PdhFmtCounterValue,
}

#[link(name = "pdh")]
extern "system" {
    fn PdhOpenQueryW(data_source: *const u16, user_data: usize, query: *mut PdhQuery) -> i32;
    fn PdhAddEnglishCounterW(
        query: PdhQuery,
        path: *const u16,
        user_data: usize,
        counter: *mut PdhCounter,
    ) -> i32;
    fn PdhCollectQueryData(query: PdhQuery) -> i32;
    fn PdhGetFormattedCounterArrayW(
        counter: PdhCounter,
        format: u32,
        buffer_size: *mut u32,
        item_count: *mut u32,
        items: *mut PdhFmtCounterValueItemW,
    ) -> i32;
    fn PdhCloseQuery(query: PdhQuery) -> i32;
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Guid {
    data1: u32,
    data2: u16,
    data3: u16,
    data4: [u8; 8],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct Luid {
    low_part: u32,
    high_part: i32,
}

#[repr(C)]
struct DxgiAdapterDesc1 {
    description: [u16; 128],
    vendor_id: u32,
    device_id: u32,
    sub_sys_id: u32,
    revision: u32,
    dedicated_video_memory: usize,
    dedicated_system_memory: usize,
    shared_system_memory: usize,
    adapter_luid: Luid,
    flags: u32,
}

const IID_IDXGIFACTORY1: Guid = Guid {
    data1: 0x770a_ae78,
    data2: 0xf26f,
    data3: 0x4dba,
    data4: [0xa8, 0x29, 0x25, 0x3c, 0x83, 0xd1, 0xb3, 0x87],
};

#[link(name = "dxgi")]
extern "system" {
    fn CreateDXGIFactory1(riid: *const Guid, factory: *mut *mut c_void) -> i32;
}

pub struct GpuInfo {
    pub luid_high: u32,
    pub luid_low: u32,
    pub name: String,
    pub kind: &'static str,
    pub total_bytes: u64,
}

#[derive(Default)]
struct PdhSample {
    util: HashMap<(u32, u32), f64>,
    dedicated: HashMap<(u32, u32), u64>,
    shared: HashMap<(u32, u32), u64>,
}

struct PdhSampler {
    query: PdhQuery,
    engine: Option<PdhCounter>,
    dedicated: Option<PdhCounter>,
    shared: Option<PdhCounter>,
}

impl PdhSampler {
    fn open() -> Result<Self, String> {
        let mut query: PdhQuery = null_mut();
        let status = unsafe { PdhOpenQueryW(null(), 0, &mut query) };
        if status != 0 || query.is_null() {
            return Err(format!("PdhOpenQueryW status {status:#x}"));
        }
        let engine = Self::add(query, r"\GPU Engine(*)\Utilization Percentage");
        let dedicated = Self::add(query, r"\GPU Adapter Memory(*)\Dedicated Usage");
        let shared = Self::add(query, r"\GPU Adapter Memory(*)\Shared Usage");
        if engine.is_none() && dedicated.is_none() && shared.is_none() {
            unsafe {
                PdhCloseQuery(query);
            }
            return Err("GPU PDH counters are unavailable".into());
        }
        let mut this = Self {
            query,
            engine,
            dedicated,
            shared,
        };
        // Prime the rate counters; the first GPU sample otherwise reads zero.
        this.collect();
        std::thread::sleep(std::time::Duration::from_millis(100));
        this.collect();
        Ok(this)
    }

    fn add(query: PdhQuery, path: &str) -> Option<PdhCounter> {
        let wide = win::wide(path);
        let mut counter: PdhCounter = null_mut();
        let status = unsafe { PdhAddEnglishCounterW(query, wide.as_ptr(), 0, &mut counter) };
        if status == 0 && !counter.is_null() {
            Some(counter)
        } else {
            None
        }
    }

    fn collect(&mut self) {
        if !self.query.is_null() {
            unsafe {
                PdhCollectQueryData(self.query);
            }
        }
    }

    fn sample(&mut self) -> Result<PdhSample, String> {
        let status = unsafe { PdhCollectQueryData(self.query) };
        if status != 0 {
            return Err(format!("PdhCollectQueryData status {status:#x}"));
        }
        let mut sample = PdhSample::default();
        if let Some(counter) = self.engine {
            for (name, value) in read_array(counter, PDH_FMT_DOUBLE)? {
                if let Some(luid) = parse_luid(&name) {
                    let value = value.clamp(0.0, 100.0);
                    let entry = sample.util.entry(luid).or_insert(0.0);
                    if value > *entry {
                        *entry = value;
                    }
                }
            }
        }
        if let Some(counter) = self.dedicated {
            for (name, value) in read_array(counter, PDH_FMT_LARGE)? {
                if let Some(luid) = parse_luid(&name) {
                    let value = value.max(0.0) as u64;
                    let entry = sample.dedicated.entry(luid).or_insert(0);
                    if value > *entry {
                        *entry = value;
                    }
                }
            }
        }
        if let Some(counter) = self.shared {
            for (name, value) in read_array(counter, PDH_FMT_LARGE)? {
                if let Some(luid) = parse_luid(&name) {
                    let value = value.max(0.0) as u64;
                    let entry = sample.shared.entry(luid).or_insert(0);
                    if value > *entry {
                        *entry = value;
                    }
                }
            }
        }
        Ok(sample)
    }
}

impl Drop for PdhSampler {
    fn drop(&mut self) {
        if !self.query.is_null() {
            unsafe {
                PdhCloseQuery(self.query);
            }
            self.query = null_mut();
        }
    }
}

fn read_array(counter: PdhCounter, format: u32) -> Result<Vec<(String, f64)>, String> {
    let mut size = 0u32;
    let mut count = 0u32;
    let status = unsafe {
        PdhGetFormattedCounterArrayW(counter, format, &mut size, &mut count, null_mut())
    };
    if status != PDH_MORE_DATA && status != 0 {
        return Err(format!("PdhGetFormattedCounterArrayW size status {status:#x}"));
    }
    if size == 0 || count == 0 {
        return Ok(Vec::new());
    }
    let words = (size as usize + size_of::<u64>() - 1) / size_of::<u64>();
    let mut buf = vec![0u64; words.max(1)];
    let status = unsafe {
        PdhGetFormattedCounterArrayW(
            counter,
            format,
            &mut size,
            &mut count,
            buf.as_mut_ptr() as *mut PdhFmtCounterValueItemW,
        )
    };
    if status != 0 {
        return Err(format!("PdhGetFormattedCounterArrayW data status {status:#x}"));
    }
    let mut out = Vec::with_capacity(count as usize);
    let base = buf.as_ptr() as *const PdhFmtCounterValueItemW;
    for i in 0..count as usize {
        let item = unsafe { &*base.add(i) };
        if item.sz_name.is_null() {
            continue;
        }
        let name = wide_to_string(item.sz_name);
        let value = match format {
            PDH_FMT_DOUBLE => {
                if item.fmt_value.status == PDH_CSTATUS_VALID_DATA
                    || item.fmt_value.status == PDH_CSTATUS_NEW_DATA
                {
                    Some(unsafe { item.fmt_value.value.double_value })
                } else {
                    None
                }
            }
            PDH_FMT_LARGE => {
                if item.fmt_value.status == PDH_CSTATUS_VALID_DATA
                    || item.fmt_value.status == PDH_CSTATUS_NEW_DATA
                {
                    Some(unsafe { item.fmt_value.value.large_value as f64 })
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(value) = value {
            out.push((name, value));
        }
    }
    Ok(out)
}

fn wide_to_string(ptr: *const u16) -> String {
    let mut len = 0usize;
    unsafe {
        while *ptr.add(len) != 0 {
            len += 1;
        }
        String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
    }
}

fn parse_luid(instance: &str) -> Option<(u32, u32)> {
    let lower = instance.to_ascii_lowercase();
    let start = lower.find("luid_")? + 5;
    let rest = &lower[start..];
    let end = rest
        .find("_phys")
        .or_else(|| rest.find("_eng"))
        .unwrap_or(rest.len());
    let mut parts = rest[..end].split('_');
    let high = parts.next()?.strip_prefix("0x")?;
    let low = parts.next()?.strip_prefix("0x")?;
    Some((
        u32::from_str_radix(high, 16).ok()?,
        u32::from_str_radix(low, 16).ok()?,
    ))
}

fn dxgi_adapters() -> Result<Vec<GpuInfo>, String> {
    let mut factory: *mut c_void = null_mut();
    let hr = unsafe { CreateDXGIFactory1(&IID_IDXGIFACTORY1, &mut factory) };
    if hr != 0 || factory.is_null() {
        return Err(format!("CreateDXGIFactory1 failed {hr:#x}"));
    }
    let mut out = Vec::new();
    let mut index = 0u32;
    loop {
        let mut adapter: *mut c_void = null_mut();
        let hr = unsafe { enum_adapters1(factory, index, &mut adapter) };
        if hr != 0 || adapter.is_null() {
            break;
        }
        let mut desc: DxgiAdapterDesc1 = unsafe { zeroed() };
        let hr = unsafe { adapter_get_desc1(adapter, &mut desc) };
        if hr == 0 {
            let len = desc
                .description
                .iter()
                .position(|c| *c == 0)
                .unwrap_or(desc.description.len());
            let mut name = String::from_utf16_lossy(&desc.description[..len]);
            if name.trim().is_empty() {
                name = "Unknown adapter".to_string();
            }
            let pass = classify(&name, desc.dedicated_video_memory as u64);
            let total = if pass == "dgpu" {
                desc.dedicated_video_memory as u64
            } else if pass == "igpu" {
                desc.shared_system_memory as u64
            } else {
                (desc.dedicated_video_memory as u64).max(desc.shared_system_memory as u64)
            };
            out.push(GpuInfo {
                luid_high: desc.adapter_luid.high_part as u32,
                luid_low: desc.adapter_luid.low_part,
                name,
                kind: pass,
                total_bytes: total,
            });
        }
        unsafe {
            com_release(adapter);
        }
        index += 1;
    }
    unsafe {
        com_release(factory);
    }
    if out.is_empty() {
        Err("DXGI reported no adapters".into())
    } else {
        Ok(out)
    }
}

fn classify(name: &str, dedicated: u64) -> &'static str {
    let n = name.to_ascii_lowercase();
    if n.contains("nvidia")
        || n.contains("geforce")
        || n.contains("quadro")
        || n.contains("rtx")
        || n.contains("gtx")
    {
        return "dgpu";
    }
    if n.contains("intel") && n.contains("arc") {
        return "dgpu";
    }
    if n.contains("radeon") && (n.contains("rx ") || n.contains("pro ")) {
        return "dgpu";
    }
    if n.contains("intel")
        || n.contains("radeon")
        || n.contains("uhd")
        || n.contains("iris")
        || n.contains("vega")
    {
        return "igpu";
    }
    if dedicated >= 1024 * 1024 * 1024 {
        "dgpu"
    } else {
        "igpu"
    }
}

unsafe fn enum_adapters1(
    factory: *mut c_void,
    index: u32,
    out: *mut *mut c_void,
) -> i32 {
    let vtable = *(factory as *mut *mut *mut c_void);
    let f: unsafe extern "system" fn(*mut c_void, u32, *mut *mut c_void) -> i32 =
        std::mem::transmute(*vtable.add(12));
    f(factory, index, out)
}

unsafe fn adapter_get_desc1(adapter: *mut c_void, desc: *mut DxgiAdapterDesc1) -> i32 {
    let vtable = *(adapter as *mut *mut *mut c_void);
    let f: unsafe extern "system" fn(*mut c_void, *mut DxgiAdapterDesc1) -> i32 =
        std::mem::transmute(*vtable.add(10));
    f(adapter, desc)
}

unsafe fn com_release(obj: *mut c_void) {
    if obj.is_null() {
        return;
    }
    let vtable = *(obj as *mut *mut *mut c_void);
    let f: unsafe extern "system" fn(*mut c_void) -> u32 =
        std::mem::transmute(*vtable.add(2));
    f(obj);
}

struct ProcPrev {
    kernel: u64,
    user: u64,
    at: Instant,
}

pub struct Sampler {
    logical_cpus: u32,
    prev_cpu: Option<(u64, u64, u64)>,
    pdh: Option<PdhSampler>,
    pdh_error: Option<String>,
    gpus: Vec<GpuInfo>,
    gpu_error: Option<String>,
    proc_prev: HashMap<String, ProcPrev>,
}

impl Sampler {
    pub fn new() -> Self {
        let logical_cpus = win::logical_cpus();
        let prev_cpu = win::system_times();
        let (pdh, pdh_error) = match PdhSampler::open() {
            Ok(p) => (Some(p), None),
            Err(e) => (None, Some(e)),
        };
        let (gpus, gpu_error) = match dxgi_adapters() {
            Ok(g) => (g, None),
            Err(e) => (Vec::new(), Some(e)),
        };
        Self {
            logical_cpus,
            prev_cpu,
            pdh,
            pdh_error,
            gpus,
            gpu_error,
            proc_prev: HashMap::new(),
        }
    }

    pub fn sample(
        &mut self,
        procs: &[(String, u32, win::HANDLE)],
        include_gpu: bool,
        include_processes: bool,
    ) -> Json {
        let mut errors: Vec<Json> = Vec::new();

        let cpu = match win::system_times() {
            Some((idle, kernel, user)) => {
                let percent = if let Some((prev_idle, prev_kernel, prev_user)) = self.prev_cpu {
                    let d_idle = idle.saturating_sub(prev_idle);
                    let d_kernel = kernel.saturating_sub(prev_kernel);
                    let d_user = user.saturating_sub(prev_user);
                    let total = d_kernel.saturating_add(d_user);
                    let busy = total.saturating_sub(d_idle);
                    if total > 0 {
                        Some((busy as f64 / total as f64 * 100.0).clamp(0.0, 100.0))
                    } else {
                        None
                    }
                } else {
                    None
                };
                self.prev_cpu = Some((idle, kernel, user));
                percent
            }
            None => {
                errors.push(error_json("process", "SAMPLE_FAILED", "GetSystemTimes failed"));
                None
            }
        };

        let memory = win::memory_status().map(|(total, available)| {
            let used = total.saturating_sub(available);
            let percent = if total > 0 {
                used as f64 / total as f64 * 100.0
            } else {
                0.0
            };
            jobj! {
                "totalBytes" => total,
                "availableBytes" => available,
                "usedBytes" => used,
                "percent" => round1(percent)
            }
        });

        let pdh_sample = if include_gpu {
            if let Some(pdh) = self.pdh.as_mut() {
                match pdh.sample() {
                    Ok(s) => Some(s),
                    Err(e) => {
                        errors.push(error_json("pdh", "SAMPLE_FAILED", &e));
                        None
                    }
                }
            } else {
                if let Some(e) = &self.pdh_error {
                    errors.push(error_json("pdh", "COUNTER_MISSING", e));
                }
                None
            }
        } else {
            None
        };

        let mut gpu_json = Vec::new();
        if include_gpu {
            for gpu in &self.gpus {
                let key = (gpu.luid_high, gpu.luid_low);
                let util = pdh_sample.as_ref().and_then(|s| s.util.get(&key).copied());
                let dedicated = pdh_sample
                    .as_ref()
                    .and_then(|s| s.dedicated.get(&key).copied());
                let shared = pdh_sample
                    .as_ref()
                    .and_then(|s| s.shared.get(&key).copied());
                let used = if gpu.kind == "igpu" {
                    shared
                } else {
                    dedicated
                };
                let source = if util.is_some() || dedicated.is_some() || shared.is_some() {
                    "pdh+dxgi"
                } else {
                    "dxgi"
                };
                gpu_json.push(jobj! {
                    "luid" => format!("0x{:08x}:0x{:08x}", gpu.luid_high, gpu.luid_low),
                    "name" => gpu.name.as_str(),
                    "kind" => gpu.kind,
                    "utilPercent" => util.map(round1),
                    "vram" => jobj! {
                        "totalBytes" => gpu.total_bytes,
                        "usedBytes" => used,
                        "sharedUsedBytes" => shared
                    },
                    "source" => source
                });
            }
            if self.gpus.is_empty() {
                if let Some(e) = &self.gpu_error {
                    errors.push(error_json("dxgi", "NO_ADAPTER", e));
                }
            }
        }

        let mut process_json = Vec::new();
        if include_processes {
            let mut seen: Vec<String> = Vec::with_capacity(procs.len());
            for (proc_id, pid, handle) in procs {
                seen.push(proc_id.clone());
                let times = win::process_times(*handle);
                let memory = win::process_working_set(*handle);
                let mut cpu_percent = 0.0f64;
                if let Some((kernel, user)) = times {
                    let now = Instant::now();
                    if let Some(prev) = self.proc_prev.get(proc_id) {
                        let d_kernel = kernel.saturating_sub(prev.kernel);
                        let d_user = user.saturating_sub(prev.user);
                        let elapsed_100ns = now.duration_since(prev.at).as_nanos() / 100;
                        if elapsed_100ns > 0 {
                            cpu_percent = (d_kernel.saturating_add(d_user) as f64
                                / elapsed_100ns as f64
                                * 100.0
                                / self.logical_cpus as f64)
                                .clamp(0.0, 100.0);
                        }
                    }
                    self.proc_prev.insert(
                        proc_id.clone(),
                        ProcPrev {
                            kernel,
                            user,
                            at: now,
                        },
                    );
                }
                process_json.push(jobj! {
                    "procId" => proc_id.as_str(),
                    "pid" => *pid,
                    "cpuPercent" => round1(cpu_percent),
                    "workingSetBytes" => memory
                });
            }
            self.proc_prev.retain(|k, _| seen.iter().any(|s| s == k));
        } else {
            self.proc_prev.clear();
        }

        jobj! {
            "cpu" => jobj! {
                "percent" => cpu.map(round1),
                "logicalCpus" => self.logical_cpus
            },
            "memory" => match memory {
                Some(m) => m,
                None => {
                    errors.push(error_json("process", "SAMPLE_FAILED", "GlobalMemoryStatusEx failed"));
                    Json::Null
                }
            },
            "gpus" => gpu_json,
            "processes" => process_json,
            "errors" => errors
        }
    }
}

fn error_json(source: &str, code: &str, message: &str) -> Json {
    jobj! {
        "source" => source,
        "code" => code,
        "message" => message
    }
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn luid_parsing() {
        assert_eq!(
            parse_luid("pid_1_luid_0x00000000_0x0000fc64_phys_0_eng_0_engtype_3d"),
            Some((0, 0xfc64))
        );
        assert_eq!(
            parse_luid("luid_0x00000000_0x000109cf_phys_0"),
            Some((0, 0x109cf))
        );
        assert_eq!(parse_luid("not-a-counter"), None);
    }

    #[test]
    fn classification() {
        assert_eq!(classify("NVIDIA GeForce RTX 3050 Laptop GPU", 0), "dgpu");
        assert_eq!(classify("AMD Radeon(TM) Graphics", 0), "igpu");
    }
}
