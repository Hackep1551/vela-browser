//! Typed messages accepted exclusively from the local chrome document.
use serde::{Deserialize, Serialize};
use url::Url;

pub type Id = u64;
#[cfg(not(target_os = "android"))]
pub const START: &str = "vela://browser/";
pub const MAX_URL: usize = 16_384;
#[cfg(not(target_os = "android"))]
pub const MAX_TABS: usize = 128;
pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[cfg(not(target_os = "android"))]
pub fn internal(url: &str) -> bool {
    let location = url.split('#').next().unwrap_or_default();
    location == START || (cfg!(windows) && location == "https://vela.browser/")
}

pub fn web_url(value: &str) -> Option<String> {
    let url = parse_http(value)?;
    let host = url.host_str()?.trim_end_matches('.');
    (host != "onion" && !host.ends_with(".onion")).then(|| url.into())
}

pub(crate) fn parse_http(value: &str) -> Option<Url> {
    if value.len() > MAX_URL || value.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(value).ok()?;
    let host = url.host_str()?.trim_end_matches('.');
    (matches!(url.scheme(), "http" | "https")
        && !host.is_empty()
        && host != "vela.browser"
        && url.username().is_empty()
        && url.password().is_none()
        && url.as_str().len() <= MAX_URL)
        .then_some(url)
}

#[cfg(not(target_os = "android"))]
pub fn title(s: &str) -> String {
    s.chars()
        .filter(|c| {
            !c.is_control() && !matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
        })
        .take(210)
        .collect()
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default, Serialize)]
pub struct Area {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl Area {
    pub fn valid(&self) -> bool {
        (0..=32768).contains(&self.x)
            && (0..=32768).contains(&self.y)
            && (1..=32768).contains(&self.w)
            && (1..=32768).contains(&self.h)
    }

    #[cfg(not(target_os = "android"))]
    pub fn rect(self) -> wry::Rect {
        wry::Rect {
            position: wry::dpi::LogicalPosition::new(self.x, self.y).into(),
            size: wry::dpi::LogicalSize::new(self.w, self.h).into(),
        }
    }

    // Choose a visible rectangle for platforms without native window regions.
    #[cfg(any(all(not(windows), not(target_os = "android")), test))]
    pub fn avoid(self, cover: Area) -> Self {
        let (right, bottom) = (self.x + self.w, self.y + self.h);
        let (r, b) = (cover.x + cover.w, cover.y + cover.h);
        if self.x >= r || self.y >= b || right <= cover.x || bottom <= cover.y {
            return self;
        }
        [
            Area {
                w: cover.x - self.x,
                ..self
            },
            Area {
                x: r,
                w: right - r,
                ..self
            },
            Area {
                h: cover.y - self.y,
                ..self
            },
            Area {
                y: b,
                h: bottom - b,
                ..self
            },
        ]
        .into_iter()
        .filter(Area::valid)
        .max_by_key(|a| a.w as i64 * a.h as i64)
        .unwrap_or_default()
    }
}

#[derive(Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(deny_unknown_fields)]
pub struct Pane {
    pub id: Id,
    pub area: Area,
}

#[derive(Deserialize, Clone, PartialEq, Default, Debug)]
pub struct Layout {
    #[serde(default)]
    pub beside: Option<Pane>,
    #[serde(default)]
    pub covered: bool,
    #[serde(default)]
    pub private: bool,
    pub id: Option<Id>,
    #[serde(default)]
    pub area: Area,
    #[serde(default)]
    pub masks: Vec<Area>,
}

impl Layout {
    pub fn valid(&self) -> bool {
        if let Some(pane) = self.beside {
            let a = self.area;
            let b = pane.area;
            if self.private
                || self.id.is_none_or(|id| id == 0 || id == pane.id)
                || pane.id == 0
                || pane.id > 9_007_199_254_740_991
                || !a.valid()
                || !b.valid()
                || b.y < 42
                || !(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y)
            {
                return false;
            }
        }
        self.id.is_none()
            || (self.area.valid()
                && self.area.y >= 42
                && self.masks.len() <= 5
                && self.masks.iter().all(Area::valid))
    }
}

#[derive(Deserialize, Serialize, Debug, PartialEq, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub enum PageAction {
    Idle,
    Selection,
    Transcript,
    Excerpt,
    Media,
    Play,
    Pause,
}

impl PageAction {
    pub fn script(self) -> String {
        format!(
            "({})({})",
            include_str!("../ui/page-tool.js"),
            serde_json::json!(self)
        )
    }
    pub fn permits(self, selected: bool, beside: bool) -> bool {
        match self {
            Self::Idle => !selected && !beside,
            Self::Selection | Self::Transcript => selected,
            Self::Excerpt => selected || beside,
            Self::Media | Self::Play | Self::Pause => true,
        }
    }
}

#[derive(Deserialize, Debug)]
#[serde(tag = "cmd", rename_all = "camelCase", deny_unknown_fields)]
pub enum Command {
    Ready {},
    #[cfg(windows)]
    PreparePage {},
    #[cfg(windows)]
    DarkSites {
        enabled: bool,
    },
    Flushed {},
    #[cfg(not(target_os = "android"))]
    Window {
        action: WindowAction,
    },
    Frame {
        skin: Skin,
        horizontal: bool,
    },
    Show {
        layout: Layout,
    },
    Open {
        id: Id,
        url: String,
        private: bool,
        #[serde(default)]
        route: Option<u64>,
    },
    #[cfg(target_os = "android")]
    ScanPair {
        gallery: bool,
    },
    Devices {
        request: Box<crate::devices::Request>,
    },
    Shield {
        enabled: bool,
        exceptions: Vec<String>,
    },
    PageTool {
        id: Id,
        action: PageAction,
        #[serde(default)]
        call: u32,
    },
    Close {
        id: Id,
    },
    Navigate {
        id: Id,
        action: Navigation,
    },
    Zoom {
        id: Id,
        scale: f64,
    },
    Settings {
        passwords: bool,
        cards: bool,
    },
    Form {
        request: crate::forms::Request,
    },
    ClearCache {},
    ClearSavedLogins {},
    Downloads {},
    #[cfg(target_os = "android")]
    LaunchProtected {
        proxy: Option<String>,
        url: Option<String>,
        skin: Skin,
        engine: String,
    },
    #[cfg(target_os = "android")]
    LeaveProtected {},
    Suggest {
        call: u64,
        engine: crate::suggestions::Provider,
        text: String,
    },
    CancelSuggestions {},
    StartRoute {
        token: u64,
        #[serde(default)]
        proxy: Option<String>,
    },
    StopRoute {
        token: u64,
    },
    CheckUpdates {},
    Extensions {
        call: u64,
        request: Box<crate::extensions::Request>,
    },
    InstallUpdate {
        tag: String,
    },
    CancelUpdate {},
    RestartUpdate {},
    Wallet {
        call: u64,
        request: Box<crate::wallet::Request>,
    },
    Guide {
        request: crate::guide::Request,
    },
    Assistant {
        request: Box<crate::assistant::Request>,
    },
    Focus {},
    #[cfg(not(target_os = "android"))]
    Check {
        step: String,
    },
}

#[cfg(not(target_os = "android"))]
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(rename_all = "camelCase")]
pub enum WindowAction {
    Minimize,
    Maximize,
    Close,
    Drag,
    North,
    South,
    East,
    West,
    NorthEast,
    NorthWest,
    SouthEast,
    SouthWest,
}
#[derive(Deserialize, Serialize, Clone, Copy, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Skin {
    North,
    Dawn,
    Orbit,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub enum Navigation {
    Back,
    Forward,
    Reload,
    Stop,
}

pub fn parse(raw: &str) -> Option<Command> {
    if raw.len() > 330_000 {
        return None;
    }
    let cmd = serde_json::from_str::<Command>(raw).ok()?;
    match &cmd {
        Command::Show { layout } if !layout.valid() => None,
        Command::Open { id, .. } if *id == 0 || *id > 9_007_199_254_740_991 => None,
        Command::Zoom { scale, .. } if !(0.25..=4.0).contains(scale) => None,
        _ => Some(cmd),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn allowed_origins() {
        for s in [START, "vela://browser/#theme"] {
            assert!(internal(s));
        }
        assert_eq!(internal("https://vela.browser/"), cfg!(windows));
        assert!(!internal("http://vela.browser/#theme"));
        for s in [
            "https://vela.browser/another",
            "https://evil.example/",
            "about:blank",
            "http://vela.browser:90/",
        ] {
            assert!(!internal(s));
        }
    }
    #[test]
    fn only_http_and_https() {
        for s in [
            "file:///abc",
            "javascript:alert(1)",
            "data:text/plain,hi",
            "about:blank",
            "vela://browser/",
            "http://VeLa.BrOwSeR.:443/",
            "http://example.onion./",
            "https://sub.example.ONION/path",
            "https://name@host.example/",
            "https://name:password@host.example/",
            "mailto:demo@example.com",
            "https://x.test/\ny",
        ] {
            assert!(web_url(s).is_none(), "accepted {s}");
        }
        assert_eq!(
            web_url("http://127.0.0.1:4040/").as_deref(),
            Some("http://127.0.0.1:4040/")
        );
        assert_eq!(
            web_url("https://пример.рф").as_deref(),
            Some("https://xn--e1afmkfd.xn--p1ai/")
        );
        assert!(web_url(&format!("https://example.org/{}", "a".repeat(MAX_URL))).is_none());
    }
    #[test]
    fn validate_messages() {
        assert!(parse(r#"{"cmd":"zoom","id":2,"scale":1.2}"#).is_some());
        for s in [
            r#"{"cmd":"open","id":-2,"private":false,"url":"https://example.org"}"#,
            r#"{"cmd":"ready","url":"http://example.org"}"#,
            r#"{"cmd":"checkUpdates","url":"https://example.org/"}"#,
            r#"{"cmd":"installUpdate","tag":"v1.0.0","url":"https://example.org/"}"#,
            r#"{"cmd":"restartUpdate","path":"whatever"}"#,
            r#"{"cmd":"delete"}"#,
            r#"{"cmd":"openTor","url":"https://example.org"}"#,
            r#"{"cmd":"assistant","request":{"op":"execute","code":"hello"}}"#,
            r#"{"cmd":"guide","request":{"op":"commit","id":1,"run":1,"target":5}}"#,
            r#"{"cmd":"guide","request":{"op":"click","id":1,"run":2,"javascript":"test"}}"#,
            r#"{"cmd":"zoom","id":3,"scale":5}"#,
            r#"{"cmd":"show","layout":{"id":5,"area":{"x":0,"y":0,"w":130,"h":180}}}"#,
        ] {
            assert!(parse(s).is_none(), "{s}");
        }
    }
    #[test]
    fn second_view_never_overlaps_or_mixes_modes() {
        let mut layout = Layout {
            id: Some(1),
            area: Area {
                x: 0,
                y: 94,
                w: 501,
                h: 480,
            },
            beside: Some(Pane {
                id: 2,
                area: Area {
                    x: 510,
                    y: 94,
                    w: 520,
                    h: 480,
                },
            }),
            ..Layout::default()
        };
        assert!(layout.valid());
        layout.private = true;
        assert!(!layout.valid());
        layout.private = false;
        layout.beside.as_mut().unwrap().area.x = 500;
        assert!(!layout.valid());
        layout.beside.as_mut().unwrap().area.x = 510;
        layout.beside.as_mut().unwrap().id = 1;
        assert!(!layout.valid());
    }

    #[test]
    fn layout_never_covers_controls() {
        let area = Area {
            x: 0,
            y: 94,
            w: 1400,
            h: 810,
        };
        assert_eq!(
            area.avoid(Area {
                x: 1020,
                y: 12,
                w: 400,
                h: 900
            })
            .w,
            1020
        );
        assert_eq!(
            area.avoid(Area {
                x: 94,
                y: 75,
                w: 1090,
                h: 210
            })
            .y,
            285
        );
        assert!(!area.avoid(area).valid());
    }
    #[test]
    fn normalize_titles() {
        assert_eq!(title("ab\nc\u{202e}d"), "abcd");
    }
}
