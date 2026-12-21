//! What the page may ask for and where it may go. Kept apart from the window so it can be tested.

/// `scheme://host[:port]`, lowercased, or nothing for anything but plain http and https.
fn origin(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    let scheme = scheme.to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    let host = rest.split(['/', '?', '#', '\\']).next()?;
    // Userinfo is how `https://noctis@elsewhere` dresses up; no Noctis link has any.
    if host.is_empty() || host.contains('@') {
        return None;
    }
    Some(format!("{scheme}://{}", host.to_ascii_lowercase()))
}

pub fn same_origin(home: &str, url: &str) -> bool {
    origin(home).is_some_and(|home| origin(url) == Some(home))
}

#[derive(Debug, PartialEq, Eq)]
pub enum Ask {
    /// The page has loaded, so the core answered.
    Ready,
    Drag,
    Resize(Edge),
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

pub fn ask(message: &str) -> Option<Ask> {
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
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOME: &str = "https://core.example:8443/?screen=Glance";

    #[test]
    fn stays_on_the_core() {
        assert!(same_origin(HOME, "https://core.example:8443/?thread=1"));
        assert!(same_origin(HOME, "HTTPS://CORE.example:8443"));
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
            assert!(!same_origin(HOME, elsewhere), "{elsewhere}");
        }
        assert!(!same_origin("not a url", "not a url"));
    }

    #[test]
    fn knows_only_its_own_requests() {
        assert_eq!(ask("ready"), Some(Ask::Ready));
        assert_eq!(ask("drag"), Some(Ask::Drag));
        assert_eq!(ask("resize:se"), Some(Ask::Resize(Edge::SouthEast)));
        assert_eq!(ask("resize:middle"), None);
        assert_eq!(ask("open:calc.exe"), None);
    }
}
