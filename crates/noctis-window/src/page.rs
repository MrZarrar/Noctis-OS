//! What the page may ask for and where it may go. Kept apart from the window so it can be tested.

use std::ffi::OsString;
use std::path::PathBuf;

use url::Url;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    App,
    Glance,
}

impl Role {
    pub fn name(self) -> &'static str {
        match self {
            Self::App => "app",
            Self::Glance => "glance",
        }
    }

    pub fn page(self, core: &Url) -> Url {
        let mut page = core.clone();
        page.set_path("/");
        page.set_fragment(None);
        page.set_query(match self {
            Self::App => None,
            Self::Glance => Some("screen=Glance"),
        });
        page
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenRequest {
    App,
    AppPrimary,
    Glance,
}

#[derive(Debug)]
pub struct Launch {
    pub core: Url,
    pub profile: PathBuf,
    pub request: OpenRequest,
}

impl Launch {
    pub fn parse(args: Vec<OsString>) -> Result<Self, &'static str> {
        let [core, profile, request] = <[OsString; 3]>::try_from(args)
            .map_err(|_| "usage: noctis <core url> <profile folder> app|app-primary|glance")?;
        let core = core
            .to_str()
            .and_then(http_url)
            .ok_or("the core URL must be HTTP or HTTPS")?;
        if profile.is_empty() {
            return Err("the profile folder is required");
        }
        let request = match request.to_str() {
            Some("app") => OpenRequest::App,
            Some("app-primary") => OpenRequest::AppPrimary,
            Some("glance") => OpenRequest::Glance,
            _ => return Err("the request must be app, app-primary or glance"),
        };
        Ok(Self {
            core,
            profile: profile.into(),
            request,
        })
    }
}

fn http_url(input: &str) -> Option<Url> {
    let url = Url::parse(input).ok()?;
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

pub fn same_origin(core: &Url, input: &str) -> bool {
    http_url(input).is_some_and(|url| url.origin() == core.origin())
}

#[derive(Debug, PartialEq, Eq)]
pub enum Link {
    App(Url),
    Browser(Url),
    Popout,
    Refused,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum View {
    Shell(Role),
    Popout,
}

impl View {
    pub fn can_navigate(self, core: &Url, input: &str) -> bool {
        (self == Self::Popout && input == "about:blank") || same_origin(core, input)
    }

    pub fn link(self, core: &Url, input: &str) -> Link {
        if input == "about:blank" && self == Self::Shell(Role::App) {
            return Link::Popout;
        }
        match http_url(input) {
            Some(url) if url.origin() == core.origin() => Link::App(url),
            Some(url) => Link::Browser(url),
            None => Link::Refused,
        }
    }

    pub fn allows_microphone(self) -> bool {
        self == Self::Shell(Role::App)
    }
}

/// None keeps the navigation in the pop-out. A link cancels it and goes through the shell.
pub fn popout_navigation(core: &Url, input: &str, clicked: bool) -> Option<Link> {
    if input == "about:blank" {
        None
    } else if clicked {
        Some(View::Popout.link(core, input))
    } else if View::Popout.can_navigate(core, input) {
        None
    } else {
        Some(Link::Refused)
    }
}

pub fn initialization(core: &Url, role: Role) -> String {
    let origin = serde_json::to_string(&core.origin().ascii_serialization()).unwrap();
    let kind = serde_json::to_string(role.name()).unwrap();
    let events = if role == Role::App {
        include_str!("shell-events.js")
    } else {
        ""
    };
    format!(
        "(() => {{ if (window !== window.top || location.origin !== {origin}) return; \
         window.__noctisWindow = {kind}; {events} }})();"
    )
}

pub fn open_event(url: &Url) -> String {
    let detail = serde_json::to_string(url.as_str()).unwrap();
    format!("window.__noctisDispatch?.(\"noctis:open\", {detail});")
}

pub fn maximized_event(maximized: bool) -> String {
    format!("window.__noctisDispatch?.(\"noctis:maximized\", {maximized});")
}

/// Keys heard from anywhere, with Ctrl+Alt, so a controller paddle can send them. `TALK` is the
/// main window's; the rest are the glance panel's.
pub const KEYS: [(u8, &str); 4] = [
    (b'Y', "approve"),
    (b'N', "decline"),
    (b'J', "next"),
    (b'V', TALK),
];
pub const TALK: &str = "talk";

/// Where the talk key sends the main window: Presence, listening. The same link again sends it.
pub fn talk_link(core: &Url) -> Url {
    let mut page = Role::App.page(core);
    page.set_query(Some("talk"));
    page
}

pub fn glance_key_event(name: &str) -> String {
    format!(
        "window.dispatchEvent(new CustomEvent(\"noctis-glance-key\", {{ detail: \"{name}\" }}));"
    )
}

#[derive(Debug, PartialEq, Eq)]
pub enum Ask {
    /// The page has loaded, so the core answered.
    Ready,
    Drag,
    Resize(Edge),
    Minimize,
    Maximize,
    Close,
}

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Edge {
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}

pub fn ask(role: Role, message: &str) -> Option<Ask> {
    Some(match message {
        "ready" => Ask::Ready,
        "drag" => Ask::Drag,
        "resize:n" => Ask::Resize(Edge::North),
        "resize:s" => Ask::Resize(Edge::South),
        "resize:e" => Ask::Resize(Edge::East),
        "resize:w" => Ask::Resize(Edge::West),
        "resize:ne" => Ask::Resize(Edge::NorthEast),
        "resize:nw" => Ask::Resize(Edge::NorthWest),
        "resize:se" => Ask::Resize(Edge::SouthEast),
        "resize:sw" => Ask::Resize(Edge::SouthWest),
        "minimize" if role == Role::App => Ask::Minimize,
        "maximize" if role == Role::App => Ask::Maximize,
        "close" => Ask::Close,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stays_on_the_core() {
        let home = Url::parse("https://core.example:8443/?screen=Glance").unwrap();
        assert!(same_origin(&home, "https://core.example:8443/?thread=1"));
        assert!(same_origin(&home, "HTTPS://CORE.example:8443"));
        for elsewhere in [
            "https://core.example/",
            "http://core.example:8443/",
            "https://core.example:8443@evil.example/",
            "https://core.example:8443.evil.example/",
            "https://evil.example\\@core.example:8443/",
            "file:///C:/Windows/System32/calc.exe",
            "javascript:alert(1)",
            "",
        ] {
            assert!(!same_origin(&home, elsewhere), "{elsewhere}");
        }
    }

    #[test]
    fn knows_only_its_own_requests() {
        assert_eq!(ask(Role::Glance, "ready"), Some(Ask::Ready));
        assert_eq!(ask(Role::Glance, "drag"), Some(Ask::Drag));
        assert_eq!(
            ask(Role::App, "resize:se"),
            Some(Ask::Resize(Edge::SouthEast))
        );
        assert_eq!(ask(Role::App, "resize:middle"), None);
        assert_eq!(ask(Role::App, "open:calc.exe"), None);
        for (message, expected) in [("minimize", Ask::Minimize), ("maximize", Ask::Maximize)] {
            assert_eq!(ask(Role::App, message), Some(expected));
            assert_eq!(ask(Role::Glance, message), None);
        }
        for role in [Role::App, Role::Glance] {
            assert_eq!(ask(role, "close"), Some(Ask::Close));
        }
    }

    #[test]
    fn normalizes_the_default_port() {
        let home = Url::parse("https://core.example/").unwrap();
        assert!(same_origin(&home, "https://CORE.example:443/path"));
    }

    #[test]
    fn origin_compares_normalized_hosts() {
        assert!(same_origin(
            &Url::parse("http://[::1]:80/").unwrap(),
            "http://[0:0:0:0:0:0:0:1]/"
        ));
        assert!(!same_origin(
            &Url::parse("http://127.0.0.1/").unwrap(),
            "http://127.0.0.1:81/"
        ));
    }

    #[test]
    fn parses_launches_and_builds_pages_from_the_core_origin() {
        let parse = |args: &[&str]| Launch::parse(args.iter().map(OsString::from).collect());
        let launch = parse(&[
            "https://core.example:8443/login?old#here",
            "C:\\Noctis profile",
            "glance",
        ])
        .unwrap();
        assert_eq!(launch.profile, PathBuf::from("C:\\Noctis profile"));
        assert_eq!(launch.request, OpenRequest::Glance);
        assert_eq!(
            Role::Glance.page(&launch.core).as_str(),
            "https://core.example:8443/?screen=Glance"
        );
        assert_eq!(
            Role::App.page(&launch.core).as_str(),
            "https://core.example:8443/"
        );
        assert_eq!(
            talk_link(&launch.core).as_str(),
            "https://core.example:8443/?talk"
        );
        assert!(parse(&["file:///C:/noctis", "profile", "app"]).is_err());
        assert!(parse(&["https://core.example", "profile", "vault"]).is_err());
        assert!(parse(&["https://core.example", "", "app"]).is_err());
    }

    #[test]
    fn accepts_a_primary_app_launch() {
        let args = ["https://core.example", "profile", "app-primary"].map(OsString::from);
        assert_eq!(
            Launch::parse(args.to_vec()).unwrap().request,
            OpenRequest::AppPrimary
        );
    }

    #[test]
    fn routes_new_windows_and_serializes_events() {
        let home = Url::parse("https://core.example/").unwrap();
        let target = "https://CORE.example:443/?thread=42#\"";
        let app = View::Shell(Role::App);
        let glance = View::Shell(Role::Glance);
        let Link::App(url) = glance.link(&home, target) else {
            panic!("expected app link")
        };
        let script = open_event(&url);
        let detail = script
            .strip_prefix("window.__noctisDispatch?.(\"noctis:open\", ")
            .unwrap()
            .strip_suffix(");")
            .unwrap();
        assert_eq!(
            serde_json::from_str::<String>(detail).unwrap(),
            url.as_str()
        );
        assert!(matches!(
            app.link(&home, "http://example.org/"),
            Link::Browser(_)
        ));
        assert_eq!(app.link(&home, "about:blank"), Link::Popout);
        assert_eq!(glance.link(&home, "about:blank"), Link::Refused);
        for target in [
            "javascript:alert(1)",
            "file:///C:/notes",
            "ms-settings:",
            "blob:https://core.example/id",
        ] {
            assert_eq!(app.link(&home, target), Link::Refused);
        }
        assert!(initialization(&home, Role::App)
            .contains("location.origin !== \"https://core.example\""));
        assert!(initialization(&home, Role::Glance).contains("window.__noctisWindow = \"glance\""));
        assert_eq!(
            maximized_event(true),
            "window.__noctisDispatch?.(\"noctis:maximized\", true);"
        );
    }

    #[test]
    fn popout_navigation_stays_on_blank_or_the_core() {
        let core = Url::parse("https://core.example:8443/").unwrap();
        let popout = View::Popout;
        assert!(popout.can_navigate(&core, "about:blank"));
        assert!(popout.can_navigate(&core, "https://CORE.example:8443/panel?tab=1"));
        assert!(!View::Shell(Role::App).can_navigate(&core, "about:blank"));
        for elsewhere in [
            "https://core.example/",
            "https://elsewhere.example/",
            "https://core.example:8443@elsewhere.example/",
            "about:srcdoc",
            "file:///C:/panels",
            "data:text/html,panel",
            "blob:https://core.example:8443/panel",
        ] {
            assert!(!popout.can_navigate(&core, elsewhere), "{elsewhere}");
        }
    }

    #[test]
    fn popout_links_reuse_app_routing_without_opening_another_popout() {
        let core = Url::parse("https://core.example/").unwrap();
        let popout = View::Popout;
        assert_eq!(
            popout.link(&core, "https://core.example/?thread=1"),
            Link::App(core.join("?thread=1").unwrap())
        );
        assert_eq!(
            popout.link(&core, "http://elsewhere.example/"),
            Link::Browser(Url::parse("http://elsewhere.example/").unwrap())
        );
        for refused in [
            "about:blank",
            "javascript:alert(1)",
            "ms-settings:",
            "file:///C:/panels",
        ] {
            assert_eq!(popout.link(&core, refused), Link::Refused);
        }
        assert!(!popout.allows_microphone());
        assert!(View::Shell(Role::App).allows_microphone());
        assert!(!View::Shell(Role::Glance).allows_microphone());
    }

    #[test]
    fn popup_routes_links_and_blocks_off_origin_redirects() {
        let core = Url::parse("https://core.example/").unwrap();
        assert_eq!(popout_navigation(&core, "about:blank", true), None);
        assert_eq!(
            popout_navigation(&core, "https://core.example/panel", false),
            None
        );
        assert_eq!(
            popout_navigation(&core, "https://core.example/panel", true),
            Some(Link::App(core.join("panel").unwrap()))
        );
        let other = "https://elsewhere.example/";
        assert_eq!(
            popout_navigation(&core, other, true),
            Some(Link::Browser(Url::parse(other).unwrap()))
        );
        assert_eq!(popout_navigation(&core, other, false), Some(Link::Refused));
        assert_eq!(
            popout_navigation(&core, "ms-settings:", true),
            Some(Link::Refused)
        );
    }
}
