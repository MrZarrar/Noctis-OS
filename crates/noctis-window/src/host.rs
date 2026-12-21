use std::collections::VecDeque;
use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::WindowBuilderExtWindows;
use tao::window::{ResizeDirection, Window, WindowBuilder};
use url::Url;
use wry::{
    NewWindowResponse, PageLoadEvent, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

use crate::bounds::{self, Placement};
use crate::instance::Instance;
use crate::page::{self, Ask, Edge, Launch, Link, Role};
use crate::win32;

const LOOK: Duration = Duration::from_millis(120);
const RETRY: Duration = Duration::from_secs(8);
const SETTLE: Duration = Duration::from_millis(300);

enum Message {
    Ask(Role, Ask),
    Loading(Role),
    Open(Url),
}

struct Panel {
    view: WebView,
    window: Window,
    address: Url,
    ready: bool,
    drawing: bool,
    asked_at: Instant,
}

impl Panel {
    fn new(
        window: Window,
        builder: WebViewBuilder<'_>,
        proxy: &EventLoopProxy<Message>,
        core: &Url,
        role: Role,
    ) -> Result<Self, Box<dyn Error>> {
        let address = role.page(core);
        let (ipc, loading, open) = (proxy.clone(), proxy.clone(), proxy.clone());
        let (source, home, links) = (core.clone(), core.clone(), core.clone());
        let view = builder
            .with_transparent(true)
            .with_focused(false)
            .with_visible(false)
            .with_initialization_script(page::initialization(core, role))
            .with_ipc_handler(move |request| {
                if page::same_origin(&source, &request.uri().to_string()) {
                    if let Some(ask) = page::ask(role, request.body()) {
                        let _ = ipc.send_event(Message::Ask(role, ask));
                    }
                }
            })
            .with_navigation_handler(move |to| page::same_origin(&home, &to))
            .with_on_page_load_handler(move |event, _| {
                if matches!(event, PageLoadEvent::Started) {
                    let _ = loading.send_event(Message::Loading(role));
                }
            })
            .with_new_window_req_handler(move |to, _| {
                match page::link(&links, role, &to) {
                    Link::App(url) => {
                        let _ = open.send_event(Message::Open(url));
                    }
                    Link::Browser(url) => win32::open_browser(&url),
                    Link::Popout => return NewWindowResponse::Allow,
                    Link::Refused => {}
                }
                NewWindowResponse::Deny
            })
            .build(&window)?;
        win32::permissions(&view, core, role)?;
        view.load_url(address.as_str())?;
        Ok(Self {
            view,
            window,
            address,
            ready: false,
            drawing: false,
            asked_at: Instant::now(),
        })
    }

    fn ask(&mut self, ask: Ask) {
        match ask {
            Ask::Ready => self.ready = true,
            Ask::Drag => drop(self.window.drag_window()),
            Ask::Resize(edge) => drop(self.window.drag_resize_window(direction(edge))),
            Ask::Minimize => self.window.set_minimized(true),
            Ask::Maximize => self.window.set_maximized(!self.window.is_maximized()),
            Ask::Close => self.window.set_visible(false),
        }
    }

    fn show(&mut self) {
        self.window.set_visible(true);
        if self.window.is_minimized() {
            self.window.set_minimized(false);
        }
        self.sync_visibility();
        self.window.set_focus();
        let _ = self.view.focus();
    }

    fn sync_visibility(&mut self) {
        // The node shows and hides the glance window from outside the process.
        let drawing = self.window.is_visible() && !self.window.is_minimized();
        if self.drawing != drawing && self.view.set_visible(drawing).is_ok() {
            self.drawing = drawing;
        }
    }

    fn retry(&mut self) {
        if !self.ready && self.asked_at.elapsed() >= RETRY {
            self.asked_at = Instant::now();
            let _ = self.view.load_url(self.address.as_str());
        }
    }

    fn loading(&mut self) {
        self.ready = false;
        self.asked_at = Instant::now();
    }
}

struct App {
    panel: Panel,
    placement_file: PathBuf,
    saved: Option<Placement>,
    pending_placement: Option<(Placement, Instant)>,
    sent_maximized: Option<bool>,
}

impl App {
    fn new(
        target: &EventLoopWindowTarget<Message>,
        proxy: &EventLoopProxy<Message>,
        launch: &Launch,
        glance: &Panel,
        context: &mut WebContext,
    ) -> Result<Self, Box<dyn Error>> {
        let placement_file = launch.profile.join("app-window.json");
        let saved = fs::read(&placement_file)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok());
        let monitors: Vec<_> = target
            .available_monitors()
            .filter_map(win32::monitor)
            .collect();
        let placement = bounds::restore(saved, &monitors);
        let icon = win32::icon()?;
        let mut builder = bare_window()
            .with_title("Noctis")
            .with_window_classname("NoctisApp")
            .with_resizable(true)
            .with_min_inner_size(win32::MIN_SIZE)
            .with_window_icon(Some(icon.clone()))
            .with_taskbar_icon(Some(icon));
        if let Some(placement) = placement {
            let rect = placement.bounds;
            builder = builder
                .with_position(PhysicalPosition::new(rect.x, rect.y))
                .with_inner_size(PhysicalSize::new(rect.width as u32, rect.height as u32));
        } else {
            builder = builder.with_inner_size(LogicalSize::new(1100, 740));
        }
        let window = builder.build(target)?;
        let mut panel = Panel::new(
            window,
            WebViewBuilder::new_with_web_context(context)
                .with_environment(glance.view.environment()),
            proxy,
            &launch.core,
            Role::App,
        )?;
        panel.show();
        if placement.is_some_and(|placement| placement.maximized) {
            panel.window.set_maximized(true);
        }
        Ok(Self {
            panel,
            placement_file,
            saved,
            pending_placement: None,
            sent_maximized: None,
        })
    }

    fn remember(&mut self, flush: bool) {
        let Some(placement) = win32::placement(&self.panel.window) else {
            return;
        };
        if Some(placement) == self.saved {
            self.pending_placement = None;
            return;
        }
        if !self
            .pending_placement
            .is_some_and(|(pending, _)| pending == placement)
        {
            self.pending_placement = Some((placement, Instant::now()));
        }
        if !flush
            && self
                .pending_placement
                .is_some_and(|(_, since)| since.elapsed() < SETTLE)
        {
            return;
        }
        let temp = self.placement_file.with_extension("tmp");
        if let Ok(data) = serde_json::to_vec(&placement) {
            if fs::write(&temp, data)
                .and_then(|()| fs::rename(&temp, &self.placement_file))
                .is_ok()
            {
                self.saved = Some(placement);
                self.pending_placement = None;
            } else {
                self.pending_placement = Some((placement, Instant::now()));
            }
        }
    }

    fn deliver(&mut self, links: &mut VecDeque<Url>) {
        if !self.panel.ready {
            return;
        }
        let maximized = self.panel.window.is_maximized();
        if self.sent_maximized != Some(maximized)
            && self
                .panel
                .view
                .evaluate_script(&page::maximized_event(maximized))
                .is_ok()
        {
            self.sent_maximized = Some(maximized);
        }
        while let Some(url) = links.front() {
            if self
                .panel
                .view
                .evaluate_script(&page::open_event(url))
                .is_err()
            {
                break;
            }
            links.pop_front();
        }
    }
}

fn bare_window() -> WindowBuilder {
    WindowBuilder::new()
        .with_decorations(false)
        .with_undecorated_shadow(false)
        .with_transparent(true)
        .with_visible(false)
        .with_focused(false)
}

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

pub fn run(args: Vec<OsString>) -> Result<(), Box<dyn Error>> {
    let launch = Launch::parse(args)?;
    let Some(instance) = Instance::start(&launch.profile, launch.role)? else {
        return Ok(());
    };
    let event_loop = EventLoopBuilder::<Message>::with_user_event().build();
    let proxy = event_loop.create_proxy();
    // The node locates this window by class and title and owns its placement.
    let window = bare_window()
        .with_title("Noctis glance")
        .with_window_classname("NoctisGlance")
        .with_skip_taskbar(true)
        .with_position(PhysicalPosition::new(0, 0))
        .with_inner_size(LogicalSize::new(1360, 900))
        .with_min_inner_size(LogicalSize::new(760, 560))
        .build(&event_loop)?;
    let mut context = WebContext::new(Some(launch.profile.clone()));
    let mut glance = Panel::new(
        window,
        WebViewBuilder::new_with_web_context(&mut context),
        &proxy,
        &launch.core,
        Role::Glance,
    )?;
    let mut app = if launch.role == Role::App {
        Some(App::new(
            &event_loop,
            &proxy,
            &launch,
            &glance,
            &mut context,
        )?)
    } else {
        None
    };
    let mut links = VecDeque::new();
    let mut follow_link = false;
    let mut next_look = Instant::now();

    event_loop.run(move |event, target, flow| {
        match event {
            Event::UserEvent(Message::Ask(Role::Glance, ask)) => glance.ask(ask),
            Event::UserEvent(Message::Ask(Role::App, ask)) => {
                if let Some(app) = app.as_mut() {
                    if ask == Ask::Ready {
                        app.sent_maximized = None;
                    } else if ask == Ask::Close {
                        app.remember(true);
                    }
                    app.panel.ask(ask);
                }
            }
            Event::UserEvent(Message::Loading(Role::Glance)) => glance.loading(),
            Event::UserEvent(Message::Loading(Role::App)) => {
                if let Some(app) = app.as_mut() {
                    app.panel.loading();
                }
            }
            Event::UserEvent(Message::Open(url)) => {
                links.push_back(url);
                follow_link = true;
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == glance.window.id() {
                    win32::hide_glance(&glance.window);
                } else if let Some(app) = app
                    .as_mut()
                    .filter(|app| app.panel.window.id() == window_id)
                {
                    app.remember(true);
                    app.panel.ask(Ask::Close);
                }
            }
            Event::MainEventsCleared => {
                let look = Instant::now() >= next_look;
                let requested_app = look && instance.take(Role::App);
                if look {
                    // The hidden glance window already exists, even when the app was requested first.
                    instance.take(Role::Glance);
                    next_look = Instant::now() + LOOK;
                    glance.retry();
                }
                if std::mem::take(&mut follow_link) || requested_app {
                    if let Some(app) = app.as_mut() {
                        app.panel.show();
                    } else {
                        match App::new(target, &proxy, &launch, &glance, &mut context) {
                            Ok(created) => app = Some(created),
                            Err(error) => {
                                eprintln!("noctis: could not open the app window: {error}");
                                links.clear();
                            }
                        }
                    }
                }
                glance.sync_visibility();
                if let Some(app) = app.as_mut() {
                    app.panel.sync_visibility();
                    if look {
                        app.panel.retry();
                        if app.panel.window.is_visible() {
                            app.remember(false);
                        }
                    }
                    app.deliver(&mut links);
                }
            }
            _ => {}
        }
        *flow = ControlFlow::WaitUntil(next_look);
    });
}
