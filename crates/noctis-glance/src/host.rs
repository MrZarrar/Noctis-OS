use std::error::Error;
use std::path::PathBuf;
use std::process::Command;
use std::time::{Duration, Instant};

use tao::dpi::{LogicalSize, PhysicalPosition};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::platform::windows::WindowBuilderExtWindows;
use tao::window::{ResizeDirection, WindowBuilder};
use wry::{NewWindowResponse, WebContext, WebViewBuilder};

use crate::page::{ask, same_origin, Ask, Edge};

/// The node finds the window by these two, so they are a contract with `glance/index.ts`.
const CLASS: &str = "NoctisGlance";
const TITLE: &str = "Noctis glance";
/// How soon a hidden window stops drawing, and a shown one starts.
const LOOK: Duration = Duration::from_millis(120);
/// The core may still be starting when the PC does: an unanswered page is asked for again.
const RETRY: Duration = Duration::from_secs(8);

fn direction(edge: Edge) -> ResizeDirection {
    match edge {
        Edge::North => ResizeDirection::North,
        Edge::South => ResizeDirection::South,
        Edge::East => ResizeDirection::East,
        Edge::West => ResizeDirection::West,
        Edge::NorthEast => ResizeDirection::NorthEast,
        Edge::NorthWest => ResizeDirection::NorthWest,
        Edge::SouthEast => ResizeDirection::SouthEast,
        Edge::SouthWest => ResizeDirection::SouthWest,
    }
}

pub fn run(args: Vec<String>) -> Result<(), Box<dyn Error>> {
    let [url, profile] = args.as_slice() else {
        return Err("needs a url and a profile folder".into());
    };
    if !same_origin(url, url) {
        return Err("the url must be http or https".into());
    }

    let event_loop = EventLoopBuilder::<Ask>::with_user_event().build();
    let window = WindowBuilder::new()
        .with_title(TITLE)
        .with_window_classname(CLASS)
        .with_decorations(false)
        .with_undecorated_shadow(false)
        .with_transparent(true)
        .with_skip_taskbar(true)
        .with_visible(false)
        .with_focused(false)
        .with_position(PhysicalPosition::new(0, 0))
        .with_inner_size(LogicalSize::new(1360, 900))
        .with_min_inner_size(LogicalSize::new(760, 560))
        .build(&event_loop)?;

    let mut context = WebContext::new(Some(PathBuf::from(profile)));
    let asks = event_loop.create_proxy();
    let (home, links, retry) = (url.clone(), url.clone(), url.clone());
    let webview = WebViewBuilder::new_with_web_context(&mut context)
        .with_transparent(true)
        .with_focused(false)
        .with_url(url)
        .with_ipc_handler(move |request| {
            if let Some(asked) = ask(request.body()) {
                let _ = asks.send_event(asked);
            }
        })
        .with_navigation_handler(move |to| same_origin(&home, &to))
        // A row's link opens in the owner's own browser, never as a second glance window.
        .with_new_window_req_handler(move |to, _| {
            if same_origin(&links, &to) {
                let _ = Command::new("rundll32.exe")
                    .args(["url.dll,FileProtocolHandler", &to])
                    .spawn();
            }
            NewWindowResponse::Deny
        })
        .build(&window)?;

    let mut answered = false;
    let mut asked_at = Instant::now();
    let mut drawing = true;
    event_loop.run(move |event, _, flow| {
        *flow = ControlFlow::WaitUntil(Instant::now() + LOOK);
        match event {
            Event::UserEvent(Ask::Ready) => answered = true,
            Event::UserEvent(Ask::Drag) => drop(window.drag_window()),
            Event::UserEvent(Ask::Resize(edge)) => {
                drop(window.drag_resize_window(direction(edge)));
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => *flow = ControlFlow::Exit,
            _ => {}
        }
        // The node hides the window from outside, which WebView2 does not notice by itself.
        // Told, the page counts as hidden and every animation stops.
        let shown = window.is_visible();
        if answered && shown != drawing {
            drawing = shown;
            let _ = webview.set_visible(shown);
        }
        if !answered && asked_at.elapsed() > RETRY {
            asked_at = Instant::now();
            let _ = webview.load_url(&retry);
        }
    });
}
