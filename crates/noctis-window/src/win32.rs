use std::error::Error;
use std::mem::size_of;
use std::ptr::{null, null_mut};

use tao::dpi::LogicalSize;
use tao::monitor::MonitorHandle;
use tao::platform::windows::{MonitorHandleExtWindows, WindowExtWindows};
use tao::window::{Icon, Window};
use url::Url;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2PermissionRequestedEventArgs3, ICoreWebView2Profile4, ICoreWebView2_13,
    ICoreWebView2_18, COREWEBVIEW2_PERMISSION_KIND_MICROPHONE,
    COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    COREWEBVIEW2_PERMISSION_STATE_DENY,
};
use webview2_com::{
    take_pwstr, LaunchingExternalUriSchemeEventHandler, NavigationStartingEventHandler,
    PermissionRequestedEventHandler, SetPermissionStateCompletedHandler,
    WindowCloseRequestedEventHandler,
};
use windows_core::{Interface, HSTRING, PWSTR};
use windows_sys::Win32::Foundation::RECT;
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromWindow, HMONITOR, MONITORINFO, MONITOR_DEFAULTTONEAREST,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, ShowWindow, MONITORINFOF_PRIMARY, MSG, SW_HIDE, SW_SHOWMAXIMIZED,
    SW_SHOWNORMAL, WINDOWPLACEMENT, WM_HOTKEY, WPF_RESTORETOMAXIMIZED,
};
use wry::{WebView, WebViewExtWindows};

use crate::bounds::{Monitor, Placement, Rect};
use crate::page::{popout_navigation, same_origin, Link, Role, View, GLANCE_KEYS};

pub const MIN_SIZE: LogicalSize<u32> = LogicalSize::new(900, 620);

fn monitor_info(handle: HMONITOR) -> Option<MONITORINFO> {
    let mut info = MONITORINFO {
        cbSize: size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    (unsafe { GetMonitorInfoW(handle, &mut info) } != 0).then_some(info)
}

fn rect(native: RECT) -> Rect {
    Rect {
        x: native.left,
        y: native.top,
        width: native.right - native.left,
        height: native.bottom - native.top,
    }
}

pub fn monitor(handle: MonitorHandle) -> Option<Monitor> {
    let info = monitor_info(handle.hmonitor() as _)?;
    let min = MIN_SIZE.to_physical(handle.scale_factor());
    Some(Monitor {
        work: rect(info.rcWork),
        primary: info.dwFlags & MONITORINFOF_PRIMARY != 0,
        minimum: (min.width, min.height),
    })
}

pub fn placement(window: &Window) -> Option<Placement> {
    let hwnd = window.hwnd() as _;
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    if unsafe { GetWindowPlacement(hwnd, &mut placement) } == 0 {
        return None;
    }
    let info = monitor_info(unsafe { MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) })?;
    // Win32 reports the restored position in workspace coordinates for taskbar windows.
    let mut bounds = rect(placement.rcNormalPosition);
    bounds.x += info.rcWork.left - info.rcMonitor.left;
    bounds.y += info.rcWork.top - info.rcMonitor.top;
    Some(Placement {
        bounds,
        maximized: placement.showCmd == SW_SHOWMAXIMIZED as u32
            || (window.is_minimized() && placement.flags & WPF_RESTORETOMAXIMIZED != 0),
    })
}

/// Registers the panel's keys on this thread. One already taken by another program stays theirs.
pub fn register_glance_keys() {
    for (id, (key, name)) in GLANCE_KEYS.iter().enumerate() {
        let modifiers = MOD_CONTROL | MOD_ALT | MOD_NOREPEAT;
        if unsafe { RegisterHotKey(null_mut(), id as i32, modifiers, u32::from(*key)) } == 0 {
            eprintln!("noctis: could not take the glance {name} key");
        }
    }
}

/// Which panel key a thread message is, if it is one.
pub fn glance_key(message: *const std::ffi::c_void) -> Option<&'static str> {
    // Tao hands its message hook a pointer to the MSG it has just read.
    let message = unsafe { &*message.cast::<MSG>() };
    if message.message != WM_HOTKEY || !message.hwnd.is_null() {
        return None;
    }
    GLANCE_KEYS.get(message.wParam).map(|(_, name)| *name)
}

pub fn hide_glance(window: &Window) {
    // Its visibility is controlled from outside Tao by the node.
    unsafe { ShowWindow(window.hwnd() as _, SW_HIDE) };
}

pub fn open_browser(url: &Url) {
    let address: Vec<u16> = url.as_str().encode_utf16().chain([0]).collect();
    unsafe {
        ShellExecuteW(
            null_mut(),
            null(),
            address.as_ptr(),
            null(),
            null(),
            SW_SHOWNORMAL,
        );
    }
}

pub fn icon() -> Result<Icon, Box<dyn Error>> {
    let file = include_bytes!("../../../apps/desktop/src-tauri/icons/icon.ico");
    let directory = ico::IconDir::read(std::io::Cursor::new(file))?;
    let entry = directory
        .entries()
        .iter()
        .max_by_key(|entry| entry.width())
        .ok_or("empty Noctis icon")?;
    let image = entry.decode()?;
    Ok(Icon::from_rgba(
        image.rgba_data().to_vec(),
        image.width(),
        image.height(),
    )?)
}

pub fn permissions(view: &WebView, core: &Url, policy: View) -> Result<(), Box<dyn Error>> {
    let webview = view.webview();
    let home = core.clone();
    unsafe {
        webview.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(move |_, request| {
                let Some(request) = request else {
                    return Ok(());
                };
                let mut kind = Default::default();
                request.PermissionKind(&mut kind)?;
                let state = if kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                    && policy.allows_microphone()
                {
                    let mut source = PWSTR::null();
                    request.Uri(&mut source)?;
                    if same_origin(&home, &take_pwstr(source)) {
                        COREWEBVIEW2_PERMISSION_STATE_ALLOW
                    } else {
                        COREWEBVIEW2_PERMISSION_STATE_DENY
                    }
                } else if kind == COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS
                    || kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                {
                    COREWEBVIEW2_PERMISSION_STATE_DENY
                } else {
                    return Ok(());
                };
                if let Ok(request) = request.cast::<ICoreWebView2PermissionRequestedEventArgs3>() {
                    request.SetSavesInProfile(false)?;
                }
                request.SetState(state)
            })),
            &mut 0,
        )?;
        if policy == View::Shell(Role::Glance) {
            // Block notifications for the shared profile, including service worker pushes.
            if let Ok(webview) = webview.cast::<ICoreWebView2_13>() {
                if let Ok(profile) = webview.Profile()?.cast::<ICoreWebView2Profile4>() {
                    let origin = HSTRING::from(core.origin().ascii_serialization());
                    profile.SetPermissionState(
                        COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS,
                        &origin,
                        COREWEBVIEW2_PERMISSION_STATE_DENY,
                        &SetPermissionStateCompletedHandler::create(Box::new(|result| result)),
                    )?;
                }
            }
        }
    }
    Ok(())
}

pub fn popout_settings(
    view: &WebView,
    core: &Url,
    route: impl Fn(Link) + 'static,
    close: impl Fn() + 'static,
) -> Result<(), Box<dyn Error>> {
    let webview = view.webview();
    let home = core.clone();
    unsafe {
        // Wry installs its IPC adapter even without a host IPC handler.
        webview.Settings()?.SetIsWebMessageEnabled(false)?;
        webview.add_NavigationStarting(
            &NavigationStartingEventHandler::create(Box::new(move |_, request| {
                let Some(request) = request else {
                    return Ok(());
                };
                let mut uri = PWSTR::null();
                request.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let (mut initiated, mut redirect) = (Default::default(), Default::default());
                request.IsUserInitiated(&mut initiated)?;
                request.IsRedirected(&mut redirect)?;
                if let Some(link) =
                    popout_navigation(&home, &uri, initiated.as_bool() && !redirect.as_bool())
                {
                    request.SetCancel(true)?;
                    route(link);
                }
                Ok(())
            })),
            &mut 0,
        )?;
        // WebView2 has a separate event for requests to OS protocol handlers.
        webview
            .cast::<ICoreWebView2_18>()?
            .add_LaunchingExternalUriScheme(
                &LaunchingExternalUriSchemeEventHandler::create(Box::new(|_, request| {
                    if let Some(request) = request {
                        request.SetCancel(true)?;
                    }
                    Ok(())
                })),
                &mut 0,
            )?;
        webview.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                // Drop the WebView after WebView2 returns from this callback.
                close();
                Ok(())
            })),
            &mut 0,
        )?;
    }
    Ok(())
}
