//! Cocoa routes these key equivalents before a website's key-down handler.
//! Editing commands use the first responder of the active WKWebView.
use crate::browser::{Message, Signal, Tx, send};
use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, rc::Retained,
    runtime::Sel, sel,
};
use objc2_app_kit::{NSApplication, NSEventModifierFlags as Mod, NSMenu, NSMenuItem};
use objc2_foundation::{NSObject, NSObjectProtocol, NSString};

pub struct Commands {
    proxy: Tx,
    names: Vec<&'static str>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "VelaMenuTarget"]
    #[ivars = Commands]
    pub struct MenuTarget;
    unsafe impl NSObjectProtocol for MenuTarget {}
    impl MenuTarget {
        #[unsafe(method(performVelaCommand:))]
        fn command(&self,item:&NSMenuItem) {
            let state=self.ivars();
            if let Some(name)=state.names.get(item.tag() as usize){
                send(&state.proxy,Message::Page(0, Signal::Key(name)));
            }
        }
    }
);

fn section(bar: &NSMenu, title: &str, mtm: MainThreadMarker) -> Retained<NSMenu> {
    let label = NSString::from_str(title);
    let menu = NSMenu::initWithTitle(NSMenu::alloc(mtm), &label);
    let item = NSMenuItem::new(mtm);
    item.setTitle(&label);
    bar.addItem(&item);
    item.setSubmenu(Some(&menu));
    menu
}

fn item(
    title: &str,
    key: &str,
    mods: Mod,
    action: Sel,
    mtm: MainThreadMarker,
) -> Retained<NSMenuItem> {
    // Each selector is either a standard AppKit responder action or is implemented above.
    let it = unsafe {
        NSMenuItem::initWithTitle_action_keyEquivalent(
            NSMenuItem::alloc(mtm),
            &NSString::from_str(title),
            Some(action),
            &NSString::from_str(key),
        )
    };
    it.setKeyEquivalentModifierMask(mods);
    it
}

pub fn install(proxy: Tx) -> Retained<MenuTarget> {
    let mtm = MainThreadMarker::new().expect("AppKit UI thread");
    let bar = NSMenu::new(mtm);
    let app = section(&bar, "Vela", mtm);
    let file = section(&bar, "Файл", mtm);
    let edit = section(&bar, "Правка", mtm);
    let view = section(&bar, "Вид", mtm);
    let tabs = section(&bar, "Вкладки", mtm);
    let history = section(&bar, "Переход", mtm);
    let cmd = Mod::Command;
    let shift = cmd | Mod::Shift;
    let mut entries = vec![
        (&app, "О программе Vela", "", Mod::empty(), "help"),
        (&app, "Настройки…", ",", cmd, "settings"),
        (&file, "Новая вкладка", "t", cmd, "new"),
        (&file, "Приватная вкладка", "n", shift, "private"),
        (&file, "Закрыть вкладку", "w", cmd, "close"),
        (
            &file,
            "Восстановить закрытую вкладку",
            "t",
            shift,
            "restore",
        ),
        (&view, "Оформление…", "\u{f705}", Mod::empty(), "appearance"),
        (&view, "Увеличить", "=", cmd, "larger"),
        (&view, "Уменьшить", "-", cmd, "smaller"),
        (&view, "Фактический размер", "0", cmd, "actual"),
        (&tabs, "Следующая вкладка", "\t", Mod::Control, "next"),
        (
            &tabs,
            "Предыдущая вкладка",
            "\t",
            Mod::Control | Mod::Shift,
            "previous",
        ),
        (&history, "Назад", "[", cmd, "back"),
        (&history, "Вперёд", "]", cmd, "forward"),
        (&history, "Обновить", "r", cmd, "reload"),
        (&history, "Ввести адрес", "l", cmd, "address"),
        (&history, "Поиск", "k", cmd, "search"),
        (&history, "Помощник Vela AI", "a", shift, "assistant"),
        (&history, "Добавить в закладки", "d", cmd, "bookmark"),
        (&history, "Закладки", "b", shift, "bookmarks"),
        (&history, "История", "y", cmd, "history"),
        (&history, "Загрузки", "j", shift, "downloads"),
    ];
    for (n, title) in [
        "Первая вкладка",
        "Вторая вкладка",
        "Третья вкладка",
        "Четвёртая вкладка",
        "Пятая вкладка",
        "Шестая вкладка",
        "Седьмая вкладка",
        "Восьмая вкладка",
        "Последняя вкладка",
    ]
    .into_iter()
    .enumerate()
    {
        let digit = ["1", "2", "3", "4", "5", "6", "7", "8", "9"][n];
        entries.push((&tabs, title, digit, cmd, digit));
    }
    let names = entries.iter().map(|entry| entry.4).collect();
    let object = MenuTarget::alloc(mtm).set_ivars(Commands { proxy, names });
    let target: Retained<MenuTarget> = unsafe { msg_send![super(object), init] };
    for (tag, (menu, title, key, mods, _)) in entries.into_iter().enumerate() {
        let it = item(title, key, mods, sel!(performVelaCommand:), mtm);
        it.setTag(tag as isize);
        // AppKit stores a weak reference. The event loop owns the target for its entire lifetime.
        unsafe {
            it.setTarget(Some(&target));
        }
        menu.addItem(&it);
    }
    app.addItem(&NSMenuItem::separatorItem(mtm));
    app.addItem(&item("Скрыть Vela", "h", cmd, sel!(hide:), mtm));
    app.addItem(&item("Завершить Vela", "q", cmd, sel!(terminate:), mtm));
    for (title, key, mods, action) in [
        ("Отменить", "z", cmd, sel!(undo:)),
        ("Повторить", "z", shift, sel!(redo:)),
        ("Вырезать", "x", cmd, sel!(cut:)),
        ("Копировать", "c", cmd, sel!(copy:)),
        ("Вставить", "v", cmd, sel!(paste:)),
        ("Выбрать всё", "a", cmd, sel!(selectAll:)),
    ] {
        edit.addItem(&item(title, key, mods, action, mtm));
    }
    NSApplication::sharedApplication(mtm).setMainMenu(Some(&bar));
    target
}
