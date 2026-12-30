//! Account-free device pairing. Connections exist only in normal, active Vela profiles.
mod data;
mod hub;
mod session;
pub use hub::{Event, Hub, Request};
const STORE_ERROR: &str =
    "Защищённое хранилище недоступно. Разблокируйте системную связку ключей и повторите.";
#[cfg(test)]
mod tests;
mod wire;
type Result<T> = std::result::Result<T, &'static str>;
const FAILED: &str = "Не удалось завершить обмен. Проверьте свободное место и версию Vela.";
const OFFLINE: &str = "Нет связи. Держите Vela открытой на обоих устройствах.";
