//! Tauri-free client logic, testable on any host.
pub mod config;
pub mod server;
pub mod sign_in;
#[cfg(test)]
mod testing;
mod tls;
