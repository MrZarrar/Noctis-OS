//! `noctis <core url> <profile folder> app|app-primary|glance`
//! The main app and the node-managed glance panel share one sign-in.
#![cfg_attr(not(test), windows_subsystem = "windows")]

#[cfg(any(windows, test))]
mod bounds;
#[cfg(windows)]
mod host;
#[cfg(any(windows, test))]
mod instance;
#[cfg(any(windows, test))]
mod page;
#[cfg(windows)]
mod win32;

#[cfg(windows)]
fn main() {
    if let Err(error) = host::run(std::env::args_os().skip(1).collect()) {
        eprintln!("noctis: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {}
