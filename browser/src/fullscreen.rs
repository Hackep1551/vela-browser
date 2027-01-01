//! Keep the shell's normal layout intact while one native child fills the monitor.
use crate::protocol::{Id, Layout};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Fullscreen {
    pub owner: Id,
    pub manual: bool,
    pub media: bool,
}

impl Fullscreen {
    pub fn allowed(self, layout: &Layout) -> bool {
        !layout.covered
            && (layout.id == Some(self.owner) || layout.beside.is_some_and(|p| p.id == self.owner))
    }

    pub fn media_changed(current: Option<Self>, id: Id, entering: bool) -> Option<Self> {
        match current {
            Some(mode) if mode.owner != id => Some(mode),
            Some(mode) if mode.manual => Some(Self {
                media: entering,
                ..mode
            }),
            _ => entering.then_some(Self {
                owner: id,
                manual: false,
                media: true,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::Pane;

    #[test]
    fn background_events_and_dialogs() {
        let mode = Fullscreen::media_changed(None, 7, true).unwrap();
        let mut layout = Layout {
            id: Some(1),
            ..Layout::default()
        };
        assert!(!mode.allowed(&layout));
        layout.beside = Some(Pane {
            id: 7,
            area: Default::default(),
        });
        assert!(mode.allowed(&layout));
        assert_eq!(Fullscreen::media_changed(Some(mode), 1, false), Some(mode));
        layout.covered = true;
        assert!(!mode.allowed(&layout));
        assert_eq!(Fullscreen::media_changed(Some(mode), 7, false), None);
    }

    #[test]
    fn leaving_video_preserves_f11() {
        let manual = Fullscreen {
            owner: 5,
            manual: true,
            media: false,
        };
        let playing = Fullscreen::media_changed(Some(manual), 5, true);
        assert!(playing.unwrap().media);
        assert_eq!(Fullscreen::media_changed(playing, 5, false), Some(manual));
    }
}
