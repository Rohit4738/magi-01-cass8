//! MAGI native helper.
//!
//! One long-lived process owns child processes (one Windows Job Object each)
//! and the hardware telemetry timer. The protocol is newline-delimited JSON on
//! stdin/stdout; diagnostics must never be written to stdout.

pub mod helper;
pub mod json;
pub mod telemetry;
pub mod win;

pub fn run() {
    helper::run();
}
