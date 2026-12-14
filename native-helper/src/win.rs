//! Thin, dependency-free Win32 layer used by the helper.
//!
//! Everything here is `unsafe` at the FFI edge but the public functions keep
//! handle ownership explicit so the protocol layer can stay readable.

use std::collections::BTreeMap;
use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::path::Path;
use std::ptr::{null, null_mut};

pub type HANDLE = *mut c_void;
pub type HWND = *mut c_void;
pub type BOOL = i32;
pub type DWORD = u32;
pub type LPARAM = isize;
pub type WCHAR = u16;
pub type LPCWSTR = *const u16;
pub type LPWSTR = *mut u16;

pub const WAIT_OBJECT_0: u32 = 0;
pub const WAIT_TIMEOUT: u32 = 258;
pub const INFINITE: u32 = 0xFFFF_FFFF;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_ACCESS_DENIED: u32 = 5;
pub const ERROR_BROKEN_PIPE: u32 = 109;
pub const ERROR_PIPE_NOT_CONNECTED: u32 = 233;

const CREATE_SUSPENDED: u32 = 0x0000_0004;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0000_0400;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
const STARTF_USESTDHANDLES: u32 = 0x0000_0100;
const HANDLE_FLAG_INHERIT: u32 = 0x0000_0001;
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION: i32 = 1;
const PROCESS_TERMINATE: u32 = 0x0001;
const FILE_SHARE_READ: u32 = 0x0000_0001;
const FILE_SHARE_WRITE: u32 = 0x0000_0002;
const OPEN_EXISTING: u32 = 3;
const FILE_ATTRIBUTE_NORMAL: u32 = 0x0000_0080;
const GENERIC_READ: u32 = 0x8000_0000;
const GENERIC_WRITE: u32 = 0x4000_0000;
const WM_CLOSE: u32 = 0x0010;
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;

#[repr(C)]
struct SecurityAttributes {
    n_length: u32,
    lp_security_descriptor: *mut c_void,
    b_inherit_handle: BOOL,
}

#[repr(C)]
struct StartupInfoW {
    cb: u32,
    lp_reserved: LPWSTR,
    lp_desktop: LPWSTR,
    lp_title: LPWSTR,
    dw_x: u32,
    dw_y: u32,
    dw_x_size: u32,
    dw_y_size: u32,
    dw_x_count_chars: u32,
    dw_y_count_chars: u32,
    dw_fill_attribute: u32,
    dw_flags: u32,
    w_show_window: u16,
    cb_reserved2: u16,
    lp_reserved2: *mut u8,
    h_std_input: HANDLE,
    h_std_output: HANDLE,
    h_std_error: HANDLE,
}

#[repr(C)]
struct StartupInfoExW {
    startup_info: StartupInfoW,
    lp_attribute_list: *mut c_void,
}

#[repr(C)]
struct ProcessInformation {
    h_process: HANDLE,
    h_thread: HANDLE,
    dw_process_id: u32,
    dw_thread_id: u32,
}

#[repr(C)]
struct FileTime {
    dw_low_date_time: u32,
    dw_high_date_time: u32,
}

#[repr(C)]
struct SystemTime {
    w_year: u16,
    w_month: u16,
    w_day_of_week: u16,
    w_day: u16,
    w_hour: u16,
    w_minute: u16,
    w_second: u16,
    w_milliseconds: u16,
}

#[repr(C)]
struct IoCounters {
    read_operation_count: u64,
    write_operation_count: u64,
    other_operation_count: u64,
    read_transfer_count: u64,
    write_transfer_count: u64,
    other_transfer_count: u64,
}

#[repr(C)]
struct JobBasicLimitInformation {
    per_process_user_time_limit: i64,
    per_job_user_time_limit: i64,
    limit_flags: u32,
    minimum_working_set_size: usize,
    maximum_working_set_size: usize,
    active_process_limit: u32,
    affinity: usize,
    priority_class: u32,
    scheduling_class: u32,
}

#[repr(C)]
struct JobExtendedLimitInformation {
    basic_limit_information: JobBasicLimitInformation,
    io_info: IoCounters,
    process_memory_limit: usize,
    job_memory_limit: usize,
    peak_process_memory_used: usize,
    peak_job_memory_used: usize,
}

#[repr(C)]
struct JobBasicAccountingInformation {
    total_user_time: i64,
    total_kernel_time: i64,
    this_period_total_user_time: i64,
    this_period_total_kernel_time: i64,
    total_page_fault_count: u32,
    total_processes: u32,
    active_processes: u32,
    total_terminated_processes: u32,
}

#[repr(C)]
struct MemoryStatusEx {
    dw_length: u32,
    dw_memory_load: u32,
    ull_total_phys: u64,
    ull_avail_phys: u64,
    ull_total_page_file: u64,
    ull_avail_page_file: u64,
    ull_total_virtual: u64,
    ull_avail_virtual: u64,
    ull_avail_extended_virtual: u64,
}

#[repr(C)]
struct SystemInfo {
    w_processor_architecture: u16,
    w_reserved: u16,
    dw_page_size: u32,
    lp_minimum_application_address: *mut c_void,
    lp_maximum_application_address: *mut c_void,
    dw_active_processor_mask: usize,
    dw_number_of_processors: u32,
    dw_processor_type: u32,
    dw_allocation_granularity: u32,
    w_processor_level: u16,
    w_processor_revision: u16,
}

#[repr(C)]
struct ProcessMemoryCountersEx {
    cb: u32,
    page_fault_count: u32,
    peak_working_set_size: usize,
    working_set_size: usize,
    quota_peak_paged_pool_usage: usize,
    quota_paged_pool_usage: usize,
    quota_peak_non_paged_pool_usage: usize,
    quota_non_paged_pool_usage: usize,
    pagefile_usage: usize,
    peak_pagefile_usage: usize,
    private_usage: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn CloseHandle(h: HANDLE) -> BOOL;
    fn GetLastError() -> u32;
    fn CreatePipe(
        read: *mut HANDLE,
        write: *mut HANDLE,
        attrs: *const SecurityAttributes,
        size: u32,
    ) -> BOOL;
    fn SetHandleInformation(h: HANDLE, mask: u32, flags: u32) -> BOOL;
    fn CreateFileW(
        name: LPCWSTR,
        access: u32,
        share: u32,
        attrs: *const SecurityAttributes,
        creation: u32,
        flags: u32,
        template: HANDLE,
    ) -> HANDLE;
    fn WriteFile(
        file: HANDLE,
        buffer: *const c_void,
        bytes: u32,
        written: *mut u32,
        overlapped: *mut c_void,
    ) -> BOOL;
    fn GetCurrentProcess() -> HANDLE;
    fn IsProcessInJob(process: HANDLE, job: HANDLE, result: *mut BOOL) -> BOOL;
    fn CreateJobObjectW(attrs: *const SecurityAttributes, name: LPCWSTR) -> HANDLE;
    fn SetInformationJobObject(
        job: HANDLE,
        class: i32,
        info: *const c_void,
        len: u32,
    ) -> BOOL;
    fn AssignProcessToJobObject(job: HANDLE, process: HANDLE) -> BOOL;
    fn TerminateJobObject(job: HANDLE, code: u32) -> BOOL;
    fn QueryInformationJobObject(
        job: HANDLE,
        class: i32,
        info: *mut c_void,
        len: u32,
        ret: *mut u32,
    ) -> BOOL;
    fn CreateProcessW(
        application: LPCWSTR,
        command_line: LPWSTR,
        process_attrs: *const SecurityAttributes,
        thread_attrs: *const SecurityAttributes,
        inherit: BOOL,
        flags: u32,
        environment: *const c_void,
        current_directory: LPCWSTR,
        startup_info: *const StartupInfoW,
        process_information: *mut ProcessInformation,
    ) -> BOOL;
    fn ResumeThread(thread: HANDLE) -> u32;
    fn TerminateProcess(process: HANDLE, code: u32) -> BOOL;
    fn WaitForSingleObject(h: HANDLE, ms: u32) -> u32;
    fn GetExitCodeProcess(process: HANDLE, code: *mut u32) -> BOOL;
    fn GetProcessTimes(
        process: HANDLE,
        creation: *mut FileTime,
        exit: *mut FileTime,
        kernel: *mut FileTime,
        user: *mut FileTime,
    ) -> BOOL;
    fn GetSystemTimes(idle: *mut FileTime, kernel: *mut FileTime, user: *mut FileTime) -> BOOL;
    fn GlobalMemoryStatusEx(status: *mut MemoryStatusEx) -> BOOL;
    fn GetSystemInfo(info: *mut SystemInfo);
    fn FileTimeToSystemTime(ft: *const FileTime, st: *mut SystemTime) -> BOOL;
    fn K32GetProcessMemoryInfo(
        process: HANDLE,
        counters: *mut ProcessMemoryCountersEx,
        cb: u32,
    ) -> BOOL;
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> BOOL;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *const c_void,
        size: usize,
        previous: *mut c_void,
        return_size: *mut usize,
    ) -> BOOL;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn CreateEventW(
        attrs: *const SecurityAttributes,
        manual_reset: BOOL,
        initial_state: BOOL,
        name: LPCWSTR,
    ) -> HANDLE;
    fn SetEvent(h: HANDLE) -> BOOL;
}

#[link(name = "user32")]
extern "system" {
    fn EnumWindows(callback: Option<unsafe extern "system" fn(HWND, LPARAM) -> BOOL>, lparam: LPARAM)
        -> BOOL;
    fn GetWindowThreadProcessId(hwnd: HWND, pid: *mut u32) -> u32;
    fn IsWindowVisible(hwnd: HWND) -> BOOL;
    fn PostMessageW(hwnd: HWND, msg: u32, wparam: usize, lparam: isize) -> BOOL;
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

pub fn close_handle(h: HANDLE) {
    if !h.is_null() {
        unsafe {
            CloseHandle(h);
        }
    }
}

pub fn last_error() -> u32 {
    unsafe { GetLastError() }
}

pub fn create_event() -> Option<HANDLE> {
    let h = unsafe { CreateEventW(null(), 1, 0, null()) };
    if h.is_null() { None } else { Some(h) }
}

pub fn set_event(h: HANDLE) {
    if !h.is_null() {
        unsafe {
            SetEvent(h);
        }
    }
}

pub fn wait_event(h: HANDLE, ms: u32) -> bool {
    if h.is_null() {
        return false;
    }
    unsafe { WaitForSingleObject(h, ms) == WAIT_OBJECT_0 }
}

pub fn process_alive(h: HANDLE) -> bool {
    if h.is_null() {
        return false;
    }
    unsafe { WaitForSingleObject(h, 0) == WAIT_TIMEOUT }
}

pub fn exit_code(h: HANDLE) -> u32 {
    let mut code = 0u32;
    if h.is_null() {
        return 0;
    }
    unsafe {
        GetExitCodeProcess(h, &mut code);
    }
    code
}

pub fn terminate_process(h: HANDLE) -> bool {
    if h.is_null() {
        return false;
    }
    unsafe { TerminateProcess(h, 1) != 0 }
}

pub fn terminate_job(job: HANDLE) -> bool {
    if job.is_null() {
        return false;
    }
    unsafe { TerminateJobObject(job, 1) != 0 }
}

pub fn job_active(job: HANDLE) -> u32 {
    if job.is_null() {
        return 0;
    }
    let mut info: JobBasicAccountingInformation = unsafe { zeroed() };
    let ok = unsafe {
        QueryInformationJobObject(
            job,
            JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION,
            &mut info as *mut _ as *mut c_void,
            size_of::<JobBasicAccountingInformation>() as u32,
            null_mut(),
        )
    };
    if ok == 0 { 0 } else { info.active_processes }
}

pub fn wait_job_empty(job: HANDLE, timeout_ms: u64) -> bool {
    let start = std::time::Instant::now();
    loop {
        if job_active(job) == 0 {
            return true;
        }
        if start.elapsed().as_millis() as u64 >= timeout_ms {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

pub fn logical_cpus() -> u32 {
    let mut info: SystemInfo = unsafe { zeroed() };
    unsafe {
        GetSystemInfo(&mut info);
    }
    info.dw_number_of_processors.max(1)
}

/// (idle, kernel, user) in 100 ns units.
pub fn system_times() -> Option<(u64, u64, u64)> {
    let mut idle: FileTime = unsafe { zeroed() };
    let mut kernel: FileTime = unsafe { zeroed() };
    let mut user: FileTime = unsafe { zeroed() };
    let ok = unsafe { GetSystemTimes(&mut idle, &mut kernel, &mut user) };
    if ok == 0 {
        None
    } else {
        Some((ft_u64(&idle), ft_u64(&kernel), ft_u64(&user)))
    }
}

/// (kernel, user) in 100 ns units.
pub fn process_times(h: HANDLE) -> Option<(u64, u64)> {
    let mut creation: FileTime = unsafe { zeroed() };
    let mut exit: FileTime = unsafe { zeroed() };
    let mut kernel: FileTime = unsafe { zeroed() };
    let mut user: FileTime = unsafe { zeroed() };
    let ok = unsafe { GetProcessTimes(h, &mut creation, &mut exit, &mut kernel, &mut user) };
    if ok == 0 {
        None
    } else {
        Some((ft_u64(&kernel), ft_u64(&user)))
    }
}

/// (total bytes, available bytes)
pub fn memory_status() -> Option<(u64, u64)> {
    let mut status: MemoryStatusEx = unsafe { zeroed() };
    status.dw_length = size_of::<MemoryStatusEx>() as u32;
    let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
    if ok == 0 {
        None
    } else {
        Some((status.ull_total_phys, status.ull_avail_phys))
    }
}

pub fn process_working_set(h: HANDLE) -> Option<u64> {
    let mut counters: ProcessMemoryCountersEx = unsafe { zeroed() };
    counters.cb = size_of::<ProcessMemoryCountersEx>() as u32;
    let ok =
        unsafe { K32GetProcessMemoryInfo(h, &mut counters, counters.cb) };
    if ok == 0 {
        None
    } else {
        Some(counters.working_set_size as u64)
    }
}

fn ft_u64(ft: &FileTime) -> u64 {
    ((ft.dw_high_date_time as u64) << 32) | ft.dw_low_date_time as u64
}

fn format_filetime(ft: u64) -> String {
    let filetime = FileTime {
        dw_low_date_time: ft as u32,
        dw_high_date_time: (ft >> 32) as u32,
    };
    let mut st: SystemTime = unsafe { zeroed() };
    let ok = unsafe { FileTimeToSystemTime(&filetime, &mut st) };
    if ok == 0 {
        return String::new();
    }
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        st.w_year,
        st.w_month,
        st.w_day,
        st.w_hour,
        st.w_minute,
        st.w_second,
        st.w_milliseconds
    )
}

pub struct SpawnOptions {
    pub exe: String,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: Vec<(String, String)>,
    pub env_mode: EnvMode,
    pub stdin: bool,
    pub stdout: bool,
    pub stderr: bool,
    pub no_window: bool,
    pub kill_tree_on_root_exit: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum EnvMode {
    Inherit,
    Replace,
}

pub struct SpawnError {
    pub code: &'static str,
    pub message: String,
    pub win32: u32,
}

impl SpawnError {
    fn new(code: &'static str, message: impl Into<String>, win32: u32) -> Self {
        Self {
            code,
            message: message.into(),
            win32,
        }
    }
}

pub struct Spawned {
    pub pid: u32,
    pub process: HANDLE,
    pub job: HANDLE,
    /// Parent's write end of the child's stdin, when requested.
    pub stdin: Option<HANDLE>,
    /// Parent's read end of the child's stdout, when requested.
    pub stdout: Option<HANDLE>,
    /// Parent's read end of the child's stderr, when requested.
    pub stderr: Option<HANDLE>,
    pub created_filetime: u64,
    pub created_at: String,
}

struct HandleBag {
    handles: Vec<HANDLE>,
}

impl HandleBag {
    fn new() -> Self {
        Self { handles: Vec::new() }
    }
    fn add(&mut self, h: HANDLE) -> HANDLE {
        if !h.is_null() {
            self.handles.push(h);
        }
        h
    }
    fn keep(&mut self, h: HANDLE) {
        self.handles.retain(|x| *x != h);
    }
}

impl Drop for HandleBag {
    fn drop(&mut self) {
        for h in self.handles.drain(..) {
            close_handle(h);
        }
    }
}

struct PipeEnds {
    read: HANDLE,
    write: HANDLE,
}

fn create_pipe(bag: &mut HandleBag) -> Result<PipeEnds, SpawnError> {
    let sa = SecurityAttributes {
        n_length: size_of::<SecurityAttributes>() as u32,
        lp_security_descriptor: null_mut(),
        b_inherit_handle: 1,
    };
    let mut read: HANDLE = null_mut();
    let mut write: HANDLE = null_mut();
    let ok = unsafe { CreatePipe(&mut read, &mut write, &sa, 0) };
    if ok == 0 {
        return Err(SpawnError::new(
            "PIPE_FAILED",
            "CreatePipe failed",
            last_error(),
        ));
    }
    bag.add(read);
    bag.add(write);
    Ok(PipeEnds { read, write })
}

fn set_non_inherit(h: HANDLE) -> Result<(), SpawnError> {
    let ok = unsafe { SetHandleInformation(h, HANDLE_FLAG_INHERIT, 0) };
    if ok == 0 {
        Err(SpawnError::new(
            "PIPE_FAILED",
            "SetHandleInformation failed",
            last_error(),
        ))
    } else {
        Ok(())
    }
}

fn open_nul(read: bool, bag: &mut HandleBag) -> Result<HANDLE, SpawnError> {
    let sa = SecurityAttributes {
        n_length: size_of::<SecurityAttributes>() as u32,
        lp_security_descriptor: null_mut(),
        b_inherit_handle: 1,
    };
    let path = wide("NUL");
    let access = if read { GENERIC_READ } else { GENERIC_WRITE };
    let h = unsafe {
        CreateFileW(
            path.as_ptr(),
            access,
            FILE_SHARE_READ | FILE_SHARE_WRITE,
            &sa,
            OPEN_EXISTING,
            FILE_ATTRIBUTE_NORMAL,
            null_mut(),
        )
    };
    if h.is_null() {
        return Err(SpawnError::new(
            "PIPE_FAILED",
            "could not open NUL",
            last_error(),
        ));
    }
    bag.add(h);
    Ok(h)
}

fn build_env(
    env: &[(String, String)],
    mode: EnvMode,
) -> Result<Vec<u16>, SpawnError> {
    let mut map: BTreeMap<String, (String, String)> = BTreeMap::new();
    if mode == EnvMode::Inherit {
        for (k, v) in std::env::vars_os() {
            let key = k.to_string_lossy().to_string();
            if key.is_empty() || key.contains('=') || key.contains('\0') {
                continue;
            }
            let value = v.to_string_lossy().to_string();
            if value.contains('\0') {
                continue;
            }
            map.insert(key.to_ascii_uppercase(), (key, value));
        }
    }
    for (k, v) in env {
        if k.is_empty() || k.contains('=') || k.contains('\0') || v.contains('\0') {
            return Err(SpawnError::new(
                "ENV_INVALID",
                "environment key or value is invalid",
                0,
            ));
        }
        map.insert(k.to_ascii_uppercase(), (k.clone(), v.clone()));
    }
    let mut block: Vec<u16> = Vec::new();
    for (_, (k, v)) in map {
        for c in k.encode_utf16().chain(std::iter::once('=' as u16)).chain(v.encode_utf16()) {
            block.push(c);
        }
        block.push(0);
    }
    block.push(0);
    Ok(block)
}

fn quote_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".to_string();
    }
    if !arg.chars().any(|c| c == ' ' || c == '\t' || c == '"') {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0usize;
    for c in arg.chars() {
        if c == '\\' {
            backslashes += 1;
        } else if c == '"' {
            out.push_str(&"\\".repeat(backslashes * 2 + 1));
            out.push('"');
            backslashes = 0;
        } else {
            out.push_str(&"\\".repeat(backslashes));
            backslashes = 0;
            out.push(c);
        }
    }
    out.push_str(&"\\".repeat(backslashes * 2));
    out.push('"');
    out
}

fn build_command_line(exe: &str, args: &[String]) -> Vec<u16> {
    let mut line = String::new();
    line.push_str(&quote_arg(exe));
    for arg in args {
        line.push(' ');
        line.push_str(&quote_arg(arg));
    }
    line.encode_utf16().chain(std::iter::once(0)).collect()
}

/// # Safety
/// Calls Win32 process APIs. All handle cleanup is handled by the caller's
/// `HandleBag` on the error path.
pub fn spawn(opts: &SpawnOptions) -> Result<Spawned, SpawnError> {
    if !Path::new(&opts.exe).is_file() {
        return Err(SpawnError::new(
            "EXE_NOT_FOUND",
            format!("executable not found: {}", opts.exe),
            0,
        ));
    }
    if !Path::new(&opts.cwd).is_dir() {
        return Err(SpawnError::new(
            "CWD_NOT_FOUND",
            format!("working directory not found: {}", opts.cwd),
            0,
        ));
    }

    let env_block = build_env(&opts.env, opts.env_mode)?;
    let exe_wide = wide(&opts.exe);
    let cwd_wide = wide(&opts.cwd);

    let mut bag = HandleBag::new();

    let stdin_pipe = create_pipe(&mut bag)?;
    let stdout_pipe = create_pipe(&mut bag)?;
    let stderr_pipe = create_pipe(&mut bag)?;

    // Parent ends must not leak into the child.
    set_non_inherit(stdin_pipe.write)?;
    set_non_inherit(stdout_pipe.read)?;
    set_non_inherit(stderr_pipe.read)?;

    let nul_in = open_nul(true, &mut bag)?;
    let nul_out = open_nul(false, &mut bag)?;
    let nul_err = open_nul(false, &mut bag)?;

    let child_stdin = if opts.stdin { stdin_pipe.read } else { nul_in };
    let child_stdout = if opts.stdout { stdout_pipe.write } else { nul_out };
    let child_stderr = if opts.stderr { stderr_pipe.write } else { nul_err };

    let handles = [child_stdin, child_stdout, child_stderr];

    let mut attr_size: usize = 0;
    let init_ok = unsafe {
        InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size)
    };
    if init_ok == 0 && last_error() != ERROR_INSUFFICIENT_BUFFER {
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "InitializeProcThreadAttributeList failed",
            last_error(),
        ));
    }
    let words = (attr_size + size_of::<u64>() - 1) / size_of::<u64>();
    let mut attr_buf = vec![0u64; words.max(1)];
    let attr_ptr = attr_buf.as_mut_ptr() as *mut c_void;
    let ok = unsafe {
        InitializeProcThreadAttributeList(attr_ptr, 1, 0, &mut attr_size)
    };
    if ok == 0 {
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "InitializeProcThreadAttributeList(second) failed",
            last_error(),
        ));
    }
    let update_ok = unsafe {
        UpdateProcThreadAttribute(
            attr_ptr,
            0,
            PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
            handles.as_ptr() as *const c_void,
            size_of::<HANDLE>() * handles.len(),
            null_mut(),
            null_mut(),
        )
    };
    if update_ok == 0 {
        unsafe { DeleteProcThreadAttributeList(attr_ptr) };
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "UpdateProcThreadAttribute failed",
            last_error(),
        ));
    }

    let mut si: StartupInfoExW = unsafe { zeroed() };
    si.startup_info.cb = size_of::<StartupInfoExW>() as u32;
    si.startup_info.dw_flags = STARTF_USESTDHANDLES;
    si.startup_info.h_std_input = child_stdin;
    si.startup_info.h_std_output = child_stdout;
    si.startup_info.h_std_error = child_stderr;
    si.lp_attribute_list = attr_ptr;

    let mut in_job: BOOL = 0;
    unsafe {
        IsProcessInJob(GetCurrentProcess(), null_mut(), &mut in_job);
    }

    let mut flags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NEW_PROCESS_GROUP;
    if opts.no_window {
        flags |= CREATE_NO_WINDOW;
    }
    let mut breakaway = false;
    if in_job != 0 {
        flags |= CREATE_BREAKAWAY_FROM_JOB;
        breakaway = true;
    }

    let mut cmdline = build_command_line(&opts.exe, &opts.args);
    let mut pi: ProcessInformation = unsafe { zeroed() };
    let mut ok = unsafe {
        CreateProcessW(
            exe_wide.as_ptr(),
            cmdline.as_mut_ptr(),
            null(),
            null(),
            1,
            flags | EXTENDED_STARTUPINFO_PRESENT,
            env_block.as_ptr() as *const c_void,
            cwd_wide.as_ptr(),
            &si.startup_info,
            &mut pi,
        )
    };
    if ok == 0 && breakaway && last_error() == ERROR_ACCESS_DENIED {
        // Electron/Chromium can forbid breakaway. Retry without it; Windows 8+
        // supports nested jobs, and assignment below remains fail-closed.
        flags &= !CREATE_BREAKAWAY_FROM_JOB;
        cmdline = build_command_line(&opts.exe, &opts.args);
        pi = unsafe { zeroed() };
        ok = unsafe {
            CreateProcessW(
                exe_wide.as_ptr(),
                cmdline.as_mut_ptr(),
                null(),
                null(),
                1,
                flags | EXTENDED_STARTUPINFO_PRESENT,
                env_block.as_ptr() as *const c_void,
                cwd_wide.as_ptr(),
                &si.startup_info,
                &mut pi,
            )
        };
    }
    let create_error = last_error();
    unsafe { DeleteProcThreadAttributeList(attr_ptr) };

    if ok == 0 {
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "CreateProcessW failed",
            create_error,
        ));
    }
    bag.add(pi.h_process);
    bag.add(pi.h_thread);

    let job = unsafe { CreateJobObjectW(null(), null()) };
    if job.is_null() {
        unsafe {
            TerminateProcess(pi.h_process, 1);
            WaitForSingleObject(pi.h_process, 2000);
        }
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "CreateJobObjectW failed",
            last_error(),
        ));
    }
    bag.add(job);
    let mut limits: JobExtendedLimitInformation = unsafe { zeroed() };
    limits.basic_limit_information.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    let set_ok = unsafe {
        SetInformationJobObject(
            job,
            9, // JobObjectExtendedLimitInformation
            &limits as *const _ as *const c_void,
            size_of::<JobExtendedLimitInformation>() as u32,
        )
    };
    if set_ok == 0 {
        let err = last_error();
        unsafe {
            TerminateProcess(pi.h_process, 1);
            WaitForSingleObject(pi.h_process, 2000);
        }
        return Err(SpawnError::new(
            "CREATE_FAILED",
            "SetInformationJobObject failed",
            err,
        ));
    }

    let assign_ok = unsafe { AssignProcessToJobObject(job, pi.h_process) };
    if assign_ok == 0 {
        let err = last_error();
        unsafe {
            TerminateProcess(pi.h_process, 1);
            WaitForSingleObject(pi.h_process, 2000);
        }
        return Err(SpawnError::new(
            "ASSIGN_JOB_FAILED",
            "child could not be isolated in a Job Object; refusing to run",
            err,
        ));
    }

    let resume = unsafe { ResumeThread(pi.h_thread) };
    if resume == u32::MAX {
        unsafe {
            TerminateJobObject(job, 1);
            WaitForSingleObject(pi.h_process, 2000);
        }
        return Err(SpawnError::new(
            "RESUME_FAILED",
            "ResumeThread failed",
            last_error(),
        ));
    }

    let mut creation: FileTime = unsafe { zeroed() };
    let mut exit: FileTime = unsafe { zeroed() };
    let mut kernel: FileTime = unsafe { zeroed() };
    let mut user: FileTime = unsafe { zeroed() };
    let times_ok = unsafe {
        GetProcessTimes(pi.h_process, &mut creation, &mut exit, &mut kernel, &mut user)
    };
    let created_filetime = if times_ok == 0 { 0 } else { ft_u64(&creation) };
    let created_at = if created_filetime == 0 {
        String::new()
    } else {
        format_filetime(created_filetime)
    };

    let stdin = if opts.stdin {
        Some(stdin_pipe.write)
    } else {
        None
    };
    let stdout = if opts.stdout {
        Some(stdout_pipe.read)
    } else {
        None
    };
    let stderr = if opts.stderr {
        Some(stderr_pipe.read)
    } else {
        None
    };

    bag.keep(pi.h_process);
    bag.keep(job);
    if let Some(h) = stdin {
        bag.keep(h);
    }
    if let Some(h) = stdout {
        bag.keep(h);
    }
    if let Some(h) = stderr {
        bag.keep(h);
    }
    // Everything else (thread, child pipe ends, NUL handles) closes here.
    drop(bag);

    Ok(Spawned {
        pid: pi.dw_process_id,
        process: pi.h_process,
        job,
        stdin,
        stdout,
        stderr,
        created_filetime,
        created_at,
    })
}

pub fn window_for_pid(pid: u32) -> HWND {
    struct Ctx {
        pid: u32,
        hwnd: HWND,
    }
    unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let ctx = &mut *(lparam as *mut Ctx);
        let mut window_pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut window_pid);
        if window_pid == ctx.pid && IsWindowVisible(hwnd) != 0 {
            ctx.hwnd = hwnd;
            return 0;
        }
        1
    }
    let mut ctx = Ctx {
        pid,
        hwnd: null_mut(),
    };
    unsafe {
        EnumWindows(Some(cb), &mut ctx as *mut Ctx as LPARAM);
    }
    ctx.hwnd
}

pub fn post_close(hwnd: HWND) -> bool {
    if hwnd.is_null() {
        return false;
    }
    unsafe { PostMessageW(hwnd, WM_CLOSE, 0, 0) != 0 }
}

pub fn write_all(handle: HANDLE, mut data: &[u8]) -> Result<(), u32> {
    while !data.is_empty() {
        let chunk = data.len().min(u32::MAX as usize) as u32;
        let mut written = 0u32;
        let ok = unsafe {
            WriteFile(
                handle,
                data.as_ptr() as *const c_void,
                chunk,
                &mut written,
                null_mut(),
            )
        };
        if ok == 0 {
            return Err(last_error());
        }
        if written == 0 {
            return Err(ERROR_BROKEN_PIPE);
        }
        data = &data[written as usize..];
    }
    Ok(())
}

pub fn open_process_terminate(pid: u32) -> HANDLE {
    // Only used as a last resort after TerminateJobObject failed. The normal
    // path never needs OpenProcess; this keeps a safety net without taskkill.
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: BOOL, pid: u32) -> HANDLE;
    }
    unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) }
}
