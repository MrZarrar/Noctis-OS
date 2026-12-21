//! The glance panel's window: borderless, see-through, and never given the focus.
//!
//! The node agent starts it, finds it by its class, and shows, places and hides it. It holds no
//! token and offers the page no commands beyond moving the window: signing in happens in the
//! page and lives in this window's own browser profile.
//!
//! `noctis-glance <url> <profile folder>`
//!
//! The glass is plain transparency on purpose: on Windows 11 the system blur turns black and
//! acrylic turns flat grey in a window that does not have the focus, and this one never does.
#![cfg_attr(not(test), windows_subsystem = "windows")]

#[cfg(windows)]
mod host;
#[cfg(any(windows, test))]
mod page;

#[cfg(windows)]
fn main() {
    if let Err(error) = host::run(std::env::args().skip(1).collect()) {
        eprintln!("noctis-glance: {error}");
        std::process::exit(1);
    }
}

#[cfg(not(windows))]
fn main() {}
