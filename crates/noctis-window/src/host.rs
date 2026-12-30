use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::error::Error;
use std::ffi::OsString;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

use tao::dpi::{LogicalSize, PhysicalPosition, PhysicalSize};
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget};
use tao::platform::windows::{EventLoopBuilderExtWindows, WindowBuilderExtWindows};
use tao::window::{ResizeDirection, Theme, Window, WindowBuilder, WindowId};
use url::Url;
use wry::{
    NewWindowFeatures, NewWindowResponse, PageLoadEvent, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

use crate::bounds::{self, Placement};
use crate::instance::Instance;
use crate::page::{self, Ask, Edge, Launch, Link, OpenRequest, Role, View};
use crate::win32;

const LOOK: Duration = Duration::from_millis(120);
const RETRY: Duration = Duration::from_secs(8);
const SETTLE: Duration = Duration::from_millis(300);

enum Message {
    Ask(Role, Ask),
    Loading(Role),
    Open(Url),
    OpenBrowser(Url),
    PopoutBuilt(Option<WindowId>),
    ClosePopout(WindowId),
}

fn route_link(
    link: Link,
    proxy: &EventLoopProxy<Message>,
    open_popout: impl FnOnce() -> NewWindowResponse,
) -> NewWindowResponse {
    match link {
        Link::App(url) => {
            let _ = proxy.send_event(Message::Open(url));
        }
        Link::Browser(url) => {
            let _ = proxy.send_event(Message::OpenBrowser(url));
        }
        Link::Popout => return open_popout(),
        Link::Refused => {}
    }
    NewWindowResponse::Deny
}

struct Popout {
    view: WebView,
    window: Window,
}

impl Popout {
    fn new(
        window: Window,
        features: NewWindowFeatures,
        proxy: &EventLoopProxy<Message>,
        core: &Url,
    ) -> Result<Self, Box<dyn Error>> {
        let (width, height) =
            bounds::popout_size(features.size.map(|size| (size.width, size.height)));
        window.set_inner_size(LogicalSize::new(width, height));

        let id = window.id();
        let links = core.clone();
        let (open, navigate, close) = (proxy.clone(), proxy.clone(), proxy.clone());
        let view = WebViewBuilder::new()
            .with_environment(features.opener.environment)
            .with_background_color((18, 20, 26, 255))
            .with_focused(false)
            .with_new_window_req_handler(move |to, _| {
                route_link(View::Popout.link(&links, &to), &open, || {
                    NewWindowResponse::Deny
                })
            })
            // WebView2 assigns the opener and performs the first navigation when it adopts this view.
            .build(&window)?;
        win32::permissions(&view, core, View::Popout)?;
        win32::popout_settings(
            &view,
            core,
            move |link| {
                route_link(link, &navigate, || NewWindowResponse::Deny);
            },
            move || {
                let _ = close.send_event(Message::ClosePopout(id));
            },
        )?;
        Ok(Self { view, window })
    }
}

#[derive(Default)]
struct Popouts {
    spare: Option<Window>,
    open: HashMap<WindowId, Rc<Popout>>,
}

impl Popouts {
    fn prepare(state: &RefCell<Self>, target: &EventLoopWindowTarget<Message>) {
        // Tao needs the event-loop target to build the top-level window. Wry's
        // deferred request handler can then attach a WebView and hand it back.
        let result = win32::icon().and_then(|icon| {
            Ok(WindowBuilder::new()
                .with_title("Noctis panels")
                .with_visible(false)
                .with_focused(false)
                .with_theme(Some(Theme::Dark))
                .with_window_icon(Some(icon.clone()))
                .with_taskbar_icon(Some(icon))
                .build(target)?)
        });
        match result {
            Ok(window) => state.borrow_mut().spare = Some(window),
            Err(error) => eprintln!("noctis: could not prepare a panel window: {error}"),
        }
    }

    fn create(
        state: &RefCell<Self>,
        features: NewWindowFeatures,
        proxy: &EventLoopProxy<Message>,
        core: &Url,
    ) -> NewWindowResponse {
        let Some(window) = state.borrow_mut().spare.take() else {
            return NewWindowResponse::Deny;
        };
        // Wry resumes the request on the UI thread after its COM callback returns.
        // Creating a controller pumps messages, so the shared state is unborrowed here.
        match Popout::new(window, features, proxy, core) {
            Ok(popout) => {
                let id = popout.window.id();
                let webview = popout.view.webview();
                state.borrow_mut().open.insert(id, Rc::new(popout));
                let _ = proxy.send_event(Message::PopoutBuilt(Some(id)));
                NewWindowResponse::Create { webview }
            }
            Err(error) => {
                eprintln!("noctis: could not open a panel window: {error}");
                let _ = proxy.send_event(Message::PopoutBuilt(None));
                NewWindowResponse::Deny
            }
        }
    }

    fn close(state: &RefCell<Self>, id: WindowId) {
        let popout = state.borrow_mut().open.remove(&id);
        drop(popout);
    }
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
        popouts: Option<Rc<RefCell<Popouts>>>,
    ) -> Result<Self, Box<dyn Error>> {
        let address = role.page(core);
        let policy = View::Shell(role);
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
            .with_navigation_handler(move |to| policy.can_navigate(&home, &to))
            .with_on_page_load_handler(move |event, _| {
                if matches!(event, PageLoadEvent::Started) {
                    let _ = loading.send_event(Message::Loading(role));
                }
            })
            .with_new_window_req_handler(move |to, features| {
                route_link(policy.link(&links, &to), &open, || {
                    popouts.as_ref().map_or(NewWindowResponse::Deny, |state| {
                        Popouts::create(state, features, &open, &links)
                    })
                })
            })
            .build(&window)?;
        win32::permissions(&view, core, policy)?;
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
        // Windows may refuse the focus when a background program asked for the window (the
        // double clap does). Topmost and straight back still brings it above the others.
        self.window.set_always_on_top(true);
        self.window.set_always_on_top(false);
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
    popouts: Rc<RefCell<Popouts>>,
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
        on_primary: bool,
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
        let popouts = Rc::new(RefCell::new(Popouts::default()));
        Popouts::prepare(&popouts, target);
        let panel = Panel::new(
            window,
            WebViewBuilder::new_with_web_context(context)
                .with_environment(glance.view.environment()),
            proxy,
            &launch.core,
            Role::App,
            Some(Rc::clone(&popouts)),
        )?;
        let mut app = Self {
            panel,
            popouts,
            placement_file,
            saved,
            pending_placement: None,
            sent_maximized: None,
        };
        app.show(on_primary);
        if !on_primary && placement.is_some_and(|placement| placement.maximized) {
            app.panel.window.set_maximized(true);
        }
        Ok(app)
    }

    fn show(&mut self, on_primary: bool) {
        if on_primary {
            let window = &self.panel.window;
            let placement = window
                .primary_monitor()
                .filter(|monitor| window.current_monitor().as_ref() != Some(monitor))
                .and_then(win32::monitor)
                .and_then(|monitor| bounds::restore(win32::placement(window), &[monitor]));
            if let Some(placement) = placement {
                let rect = placement.bounds;
                // Windows maximizes on the monitor containing the restored window.
                if window.is_minimized() {
                    window.set_minimized(false);
                }
                window.set_outer_position(PhysicalPosition::new(rect.x, rect.y));
                window.set_inner_size(PhysicalSize::new(rect.width as u32, rect.height as u32));
            }
        }
        self.panel.show();
        if on_primary {
            self.panel.window.set_maximized(true);
        }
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
    let Some(instance) = Instance::start(&launch.profile, launch.request)? else {
        return Ok(());
    };
    let pressed = Rc::new(Cell::new(None));
    let hook = Rc::clone(&pressed);
    let event_loop = EventLoopBuilder::<Message>::with_user_event()
        .with_msg_hook(move |message| {
            if let Some(key) = win32::global_key(message) {
                hook.set(Some(key));
            }
            false
        })
        .build();
    win32::register_keys();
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
        None,
    )?;
    let mut app = if launch.request != OpenRequest::Glance {
        Some(App::new(
            &event_loop,
            &proxy,
            &launch,
            &glance,
            &mut context,
            launch.request == OpenRequest::AppPrimary,
        )?)
    } else {
        None
    };
    let mut links = VecDeque::new();
    let mut follow_link = false;
    let mut next_look = Instant::now();

    event_loop.run(move |event, target, flow| {
        match event {
            Event::UserEvent(Message::Ask(Role::Glance, Ask::Close)) => {
                win32::hide_glance(&glance.window);
            }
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
            Event::UserEvent(Message::OpenBrowser(url)) => win32::open_browser(&url),
            Event::UserEvent(Message::PopoutBuilt(id)) => {
                if let Some(app) = app.as_ref() {
                    let popout = id.and_then(|id| app.popouts.borrow().open.get(&id).cloned());
                    if let Some(popout) = popout {
                        popout.window.set_visible(true);
                        popout.window.set_focus();
                    }
                    Popouts::prepare(&app.popouts, target);
                }
            }
            Event::UserEvent(Message::ClosePopout(id))
            | Event::WindowEvent {
                window_id: id,
                event: WindowEvent::Destroyed,
                ..
            } => {
                if let Some(app) = app.as_ref() {
                    Popouts::close(&app.popouts, id);
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == glance.window.id() {
                    win32::hide_glance(&glance.window);
                } else if let Some(app) = app.as_mut() {
                    if app.panel.window.id() == window_id {
                        app.remember(true);
                        app.panel.ask(Ask::Close);
                    } else {
                        Popouts::close(&app.popouts, window_id);
                    }
                }
            }
            Event::MainEventsCleared => {
                let look = Instant::now() >= next_look;
                let requested_primary = look && instance.take(OpenRequest::AppPrimary);
                let requested_app = look && instance.take(OpenRequest::App);
                if look {
                    // The hidden glance window already exists, even when the app was requested first.
                    instance.take(OpenRequest::Glance);
                    next_look = Instant::now() + LOOK;
                    glance.retry();
                }
                let mut key = pressed.take();
                if key == Some(page::TALK) {
                    key = None;
                    links.push_back(page::talk_link(&launch.core));
                    follow_link = true;
                }
                if std::mem::take(&mut follow_link) || requested_app || requested_primary {
                    if let Some(app) = app.as_mut() {
                        app.show(requested_primary);
                    } else {
                        match App::new(
                            target,
                            &proxy,
                            &launch,
                            &glance,
                            &mut context,
                            requested_primary,
                        ) {
                            Ok(created) => app = Some(created),
                            Err(error) => {
                                eprintln!("noctis: could not open the app window: {error}");
                                links.clear();
                            }
                        }
                    }
                }
                glance.sync_visibility();
                // A hidden panel decides nothing.
                if let Some(key) = key.filter(|_| glance.drawing) {
                    let _ = glance.view.evaluate_script(&page::glance_key_event(key));
                }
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
