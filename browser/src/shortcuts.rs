//! Shared bindings for the UI and web content. Use ASCII or the corresponding
//! Windows virtual-key index for navigation, function and keypad keys.
pub fn shortcut(key: u32, ctrl: bool, alt: bool, shift: bool) -> Option<&'static str> {
    if ctrl && !alt {
        return Some(match key {
            0x41 if shift => "assistant",
            0xBC => "settings",
            0x4C => "address",
            0x4B | 0x45 => "search",
            0x54 if shift => "restore",
            0x54 => "new",
            0x4E if shift => "private",
            0x57 | 0x73 => "close",
            0x52 => "reload",
            0x48 => "history",
            0x4A => "downloads",
            0x44 => "bookmark",
            0x42 if shift => "bookmarks",
            0x09 if shift => "previous",
            0x09 => "next",
            0x21 => "previous",
            0x22 => "next",
            0x31..=0x39 => ["1", "2", "3", "4", "5", "6", "7", "8", "9"][(key - 0x31) as usize],
            0xBB | 0x6B => "larger",
            0xBD | 0x6D => "smaller",
            0x30 | 0x60 => "actual",
            _ => return None,
        });
    }
    if alt && !ctrl {
        return Some(match key {
            0x25 => "back",
            0x27 => "forward",
            0x24 => "home",
            0x44 => "address",
            _ => return None,
        });
    }
    if !alt && !ctrl {
        return Some(match key {
            0x71 => "appearance",
            0x74 => "reload",
            0x75 => "address",
            #[cfg(any(windows, test))]
            0x7a if !shift => "fullscreen",
            _ => return None,
        });
    }
    None
}

#[cfg(test)]
mod tests {
    use super::shortcut;
    #[test]
    fn keys() {
        assert_eq!(shortcut(0x7a, false, false, false), Some("fullscreen"));
        assert_eq!(shortcut(0x7a, true, false, false), None);
        assert_eq!(shortcut(0x54, true, false, false), Some("new"));
        assert_eq!(shortcut(0x54, true, false, true), Some("restore"));
        assert_eq!(shortcut(0x4c, true, false, false), Some("address"));
        assert_eq!(shortcut(0x41, true, false, true), Some("assistant"));
        assert_eq!(shortcut(0x41, true, false, false), None);
        assert_eq!(shortcut(0x4c, true, true, false), None);
        assert_eq!(shortcut(0x57, false, false, false), None);
    }
}
