use super::{
    Error,
    archive::{self, Bundle, Files},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeSet;

const INVALID: &str =
    "Некорректный manifest.json. Проверьте название, версию, адреса и разрешения.";
const MISSING: &str = "В пакете отсутствует файл из manifest.json.";
const PORTABLE: &str = "Этому расширению нужны дополнительные API Chrome. Выберите пакет без фонового процесса и неподдерживаемых разрешений.";
const BIG: &str =
    "Слишком большой сценарий. Для этой платформы поддерживается до 3 МБ кода на расширение.";
pub const MAX_CODE: usize = 3 * 1024 * 1024;

#[derive(Default, Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    pub id: String,
    pub name: String,
    pub version: String,
    pub summary: String,
    pub authorship: bool,
    #[serde(default)]
    pub web_store: bool,
    pub permissions: Vec<String>,
    pub sites: Vec<String>,
    pub optional: Vec<String>,
    pub popup: Option<String>,
    pub options: Option<String>,
    pub icon: Option<String>,
    pub javascript: bool,
    pub background: bool,
    #[serde(default)]
    pub network_rules: usize,
}

#[cfg(target_os = "android")]
impl Details {
    pub fn content_storage(&self) -> bool {
        self.javascript && self.permissions.iter().any(|p| p == "storage")
    }
}

#[derive(Serialize, Deserialize)]
struct Rule {
    matches: Vec<String>,
    #[serde(default)]
    exclude_matches: Vec<String>,
    #[serde(default)]
    include_globs: Vec<String>,
    #[serde(default)]
    exclude_globs: Vec<String>,
    #[serde(default)]
    all_frames: bool,
    #[serde(default = "idle")]
    run_at: String,
    #[serde(default)]
    js: Vec<String>,
    #[serde(default)]
    css: Vec<String>,
    #[serde(default)]
    world: Option<String>,
    #[serde(default)]
    match_about_blank: bool,
    #[serde(default)]
    match_origin_as_fallback: bool,
}

fn idle() -> String {
    "document_idle".into()
}
fn clean(s: &str) -> bool {
    !s.trim().is_empty()
        && !s
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
}

fn version(s: &str) -> bool {
    let parts = s.split('.');
    s.len() <= 23
        && parts.clone().count() <= 4
        && parts.clone().any(|part| part != "0")
        && parts
            .into_iter()
            .all(|part| part.parse::<u16>().is_ok_and(|n| n.to_string() == part))
}

fn pattern(s: &str, portable: bool) -> bool {
    if s == "<all_urls>" {
        return true;
    }
    if !clean(s) || s.len() > 512 {
        return false;
    }
    let Some((scheme, rest)) = s.split_once("://") else {
        return false;
    };
    let Some((host, _)) = rest.split_once('/') else {
        return false;
    };
    if scheme == "file" && !portable {
        return true;
    }
    let domain = host.strip_prefix("*.").unwrap_or(host);
    matches!(scheme, "*" | "http" | "https")
        && (host == "*"
            || !domain.is_empty()
                && domain.split('.').all(|part| {
                    !part.is_empty()
                        && part
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
                }))
}

fn list(value: &Value, key: &str) -> Result<BTreeSet<String>, Error> {
    if value.get(key).is_none() {
        return Ok(Default::default());
    }
    let items = value[key].as_array().ok_or(INVALID)?;
    if items.len() > 500 {
        return Err(INVALID);
    }
    items
        .iter()
        .map(|v| {
            v.as_str()
                .filter(|s| s.len() <= 512 && clean(s))
                .map(String::from)
                .ok_or(INVALID)
        })
        .collect()
}

pub(super) fn chrome_id(bytes: &[u8]) -> String {
    bytes
        .iter()
        .take(16)
        .flat_map(|b| [(b'a' + (b >> 4)) as char, (b'a' + (b & 15)) as char])
        .collect()
}

fn identity(bundle: &Bundle) -> String {
    if let Some(key) = &bundle.signer {
        return chrome_id(&Sha256::digest(key));
    }
    let mut digest = Sha256::new();
    for (name, data) in &bundle.files {
        digest.update((name.len() as u64).to_le_bytes());
        digest.update(name);
        digest.update((data.len() as u64).to_le_bytes());
        digest.update(data);
    }
    chrome_id(&digest.finalize())
}

fn translations(m: &Value, files: &Files) -> Value {
    let mut dict = json!({});
    if let Some(locale) = m["default_locale"].as_str()
        && let Some(bytes) = files.get(&format!("_locales/{locale}/messages.json"))
        && bytes.len() < 256 * 1024
        && let Ok(Value::Object(messages)) = serde_json::from_slice(bytes)
    {
        for (name, msg) in messages {
            dict[name.to_lowercase()] = msg;
        }
    }
    dict
}

fn localized<'a>(value: &'a Value, dict: &'a Value) -> &'a str {
    let s = value.as_str().unwrap_or_default();
    s.strip_prefix("__MSG_")
        .and_then(|s| s.strip_suffix("__"))
        .and_then(|k| dict[k.to_lowercase()]["message"].as_str())
        .unwrap_or(s)
}

fn file<'a>(name: &str, files: &'a Files) -> Result<&'a [u8], Error> {
    let path = name.strip_prefix('/').unwrap_or(name);
    if !archive::valid(path) {
        return Err(MISSING);
    }
    files.get(path).map(Vec::as_slice).ok_or(MISSING)
}

fn page(path: Option<&str>, files: &Files) -> Result<Option<String>, Error> {
    let Some(name) = path.filter(|n| !n.is_empty()) else {
        return Ok(None);
    };
    file(name, files)?;
    if name.contains(['#', '?', '%']) {
        return Err(INVALID);
    }
    Ok(Some(name.trim_start_matches('/').into()))
}

fn icon(m: &Value, files: &Files) -> Option<String> {
    for size in ["48", "32", "64", "16", "128"] {
        if let Some(path) = m["icons"][size]
            .as_str()
            .or_else(|| m["action"]["default_icon"][size].as_str())
            && let Ok(png) = file(path, files)
            && png.len() <= 49152
            && png.len() >= 24
            && png.starts_with(b"\x89PNG\r\n\x1a\n")
            && png[16..24]
                .as_chunks::<4>()
                .0
                .iter()
                .all(|n| u32::from_be_bytes(*n) <= 512)
        {
            return Some(format!("data:image/png;base64,{}", STANDARD.encode(png)));
        }
    }
    None
}

fn text(names: &[String], files: &Files, separator: &str) -> Result<String, Error> {
    let mut output = String::new();
    for path in names {
        let bytes = file(path, files)?;
        if output.len() + bytes.len() > MAX_CODE {
            return Err(BIG);
        }
        output.push_str(std::str::from_utf8(bytes).map_err(|_| INVALID)?);
        output.push_str(separator);
    }
    Ok(output)
}

fn resources(files: &Files) -> Value {
    let mut assets = json!({});
    let mut size = 0;
    for (path, data) in files {
        let mime = match path.rsplit('.').next().unwrap_or_default() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            _ => continue,
        };
        if size + data.len() <= 512 * 1024 {
            size += data.len();
            assets[path] = json!(format!("data:{mime};base64,{}", STANDARD.encode(data)));
        }
    }
    assets
}

pub struct Parsed {
    pub details: Details,
    pub script: Option<String>,
    #[cfg(target_os = "android")]
    pub policy: Option<super::rules::Policy>,
}

pub fn parse(bundle: &mut Bundle, native: bool) -> Result<Parsed, Error> {
    let id = identity(bundle);
    let files = &bundle.files;
    let bytes = file("manifest.json", files)?;
    if bytes.len() > 512 * 1024 {
        return Err(INVALID);
    }
    let mut m: Value = serde_json::from_slice(bytes.strip_prefix(b"\xef\xbb\xbf").unwrap_or(bytes))
        .map_err(|_| INVALID)?;
    if m["manifest_version"] != 3 {
        return Err("Vela поддерживает расширения Chrome с Manifest V3.");
    }
    let fields = m.as_object_mut().ok_or(INVALID)?;
    fields.remove("update_url");
    // An unsigned ZIP must not choose the identity of a previously installed extension.
    fields.remove("key");
    if let Some(key) = &bundle.signer {
        fields.insert("key".into(), json!(STANDARD.encode(key)));
    }
    let dict = translations(&m, files);
    let name = localized(&m["name"], &dict);
    let v = m["version"].as_str().ok_or(INVALID)?;
    if name.chars().count() > 90 || !clean(name) || !version(v) {
        return Err(INVALID);
    }
    let permissions = list(&m, "permissions")?;
    let mut sites = list(&m, "host_permissions")?;
    let mut optional = list(&m, "optional_permissions")?;
    optional.extend(list(&m, "optional_host_permissions")?);
    if permissions.iter().chain(&optional).any(|s| {
        matches!(
            s.as_str(),
            "nativeMessaging" | "debugger" | "management" | "proxy"
        ) || s.starts_with("enterprise.")
    }) {
        return Err(
            "Vela не разрешает этому пакету управлять системой, прокси, отладчиком или другими расширениями.",
        );
    }
    let popup = page(m["action"]["default_popup"].as_str(), files)?;
    let options = page(
        m["options_page"]
            .as_str()
            .or_else(|| m["options_ui"]["page"].as_str()),
        files,
    )?;
    let background = m.get("background").is_some();
    let rules: Vec<Rule> = match m.get("content_scripts") {
        None => Vec::new(),
        Some(v) => serde_json::from_value(v.clone()).map_err(|_| INVALID)?,
    };
    if rules.len() > 100 {
        return Err(INVALID);
    }
    #[cfg(target_os = "android")]
    let policy = super::rules::Policy::load(&m, files)?;
    #[cfg(target_os = "android")]
    let network_rules = policy.as_ref().map_or(0, super::rules::Policy::count);
    #[cfg(not(target_os = "android"))]
    let network_rules = 0;
    if !native {
        let panel = popup.is_some() || options.is_some();
        let local_panel = cfg!(target_os = "android") && panel;
        let supported = permissions.iter().all(|p| {
            (p == "storage"
                && cfg!(target_os = "android")
                && (local_panel || rules.iter().any(|r| !r.js.is_empty())))
                || (p == "declarativeNetRequest" && network_rules > 0)
        });
        if network_rules > 0 && !permissions.contains("declarativeNetRequest") {
            return Err(INVALID);
        }
        if background {
            return Err(
                "Расширению нужен фоновый процесс Chrome. Сейчас такие расширения работают только в Vela для Windows.",
            );
        }
        if (panel && !local_panel)
            || (rules.is_empty() && !local_panel && network_rules == 0)
            || !supported
            || !optional.is_empty()
            || (!cfg!(target_os = "android") && m.get("declarative_net_request").is_some())
            || ["devtools_page", "chrome_url_overrides", "side_panel"]
                .iter()
                .any(|&key| m.get(key).is_some())
        {
            return Err(PORTABLE);
        }
    }
    let mut js = String::new();
    let mut javascript = false;
    for rule in &rules {
        if rule.matches.is_empty()
            || rule.matches.len() > 500
            || rule.js.is_empty() && rule.css.is_empty()
            || !matches!(
                rule.run_at.as_str(),
                "document_start" | "document_end" | "document_idle"
            )
            || !rule
                .matches
                .iter()
                .chain(&rule.exclude_matches)
                .all(|s| pattern(s, !native))
        {
            return Err(INVALID);
        }
        if !native
            && (rule.world.as_deref().is_some_and(|w| w != "ISOLATED")
                || rule.match_about_blank
                || rule.match_origin_as_fallback
                || rule
                    .include_globs
                    .iter()
                    .chain(&rule.exclude_globs)
                    .any(|s| s.contains('?') || s.len() > 512))
        {
            return Err(PORTABLE);
        }
        javascript |= !rule.js.is_empty();
        sites.extend(rule.matches.iter().cloned());
        for name in rule.js.iter().chain(&rule.css) {
            file(name, files)?;
        }
        if !native {
            let code = text(&rule.js, files, "\n;\n")?;
            let css = text(&rule.css, files, "\n")?;
            let entry = serde_json::to_string(rule).map_err(|_| INVALID)?;
            js.push_str(&format!("[{entry},{},{}],", json!(css), json!(code)));
            if js.len() > MAX_CODE {
                return Err(BIG);
            }
        }
    }
    if sites.len() > 500 || !sites.iter().all(|s| pattern(s, !native)) {
        return Err(INVALID);
    }
    let details = Details {
        id: id.clone(),
        name: name.into(),
        version: v.into(),
        summary: localized(&m["description"], &dict)
            .chars()
            .filter(|c| !c.is_control())
            .take(180)
            .collect(),
        authorship: bundle.signer.is_some(),
        web_store: false,
        permissions: permissions.into_iter().collect(),
        sites: sites.into_iter().collect(),
        optional: optional.into_iter().collect(),
        popup,
        options,
        icon: icon(&m, files),
        javascript,
        background,
        network_rules,
    };
    let script = if native {
        None
    } else if rules.is_empty() {
        Some(String::new())
    } else {
        let scope = include_str!("scope.js").trim().trim_end_matches(';');
        #[cfg(target_os = "android")]
        let storage = if details.content_storage() {
            include_str!("../../../android/src/main/assets/extension-storage.js")
                .trim()
                .trim_end_matches(';')
        } else {
            "null"
        };
        #[cfg(not(target_os = "android"))]
        let storage = "null";
        let output = format!(
            "{scope}({}, {m}, {dict}, {}, [{js}], {storage});",
            json!(id),
            resources(files)
        );
        if output.len() > MAX_CODE {
            return Err(BIG);
        }
        Some(output)
    };
    // The browser owns the install controls. Keep declarative content scripts
    // out of store pages, even when a package requests all URLs.
    if native && let Some(rules) = m["content_scripts"].as_array_mut() {
        for rule in rules {
            let exclusions = rule
                .as_object_mut()
                .ok_or(INVALID)?
                .entry("exclude_matches")
                .or_insert_with(|| json!([]))
                .as_array_mut()
                .ok_or(INVALID)?;
            for site in [
                "*://chromewebstore.google.com/*",
                "*://chrome.google.com/webstore*",
            ] {
                if !exclusions.iter().any(|v| v == site) {
                    exclusions.push(json!(site));
                }
            }
        }
    }
    bundle.files.insert(
        "manifest.json".into(),
        serde_json::to_vec(&m).map_err(|_| INVALID)?,
    );
    Ok(Parsed {
        details,
        script,
        #[cfg(target_os = "android")]
        policy,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bundle(extra: Value) -> Bundle {
        let mut manifest = json!({"name":"Fixture","version":"1.2.3","manifest_version":3,
            "content_scripts":[{"matches":["https://*.example.org/*"],"js":["start.js"]}]});
        for (k, v) in extra.as_object().unwrap() {
            manifest[k] = v.clone()
        }
        let files = Files::from([
            (
                "manifest.json".into(),
                serde_json::to_vec(&manifest).unwrap(),
            ),
            ("start.js".into(), b"document.title='fixture'".to_vec()),
            ("popup.html".into(), b"<html></html>".to_vec()),
        ]);
        Bundle {
            files,
            signer: None,
        }
    }

    #[test]
    fn native_previews_privileges_and_rejects_local_identity_claims() {
        let mut package = bundle(
            json!({"key":"not verified","update_url":"https://example.org/","webStore":true,
            "permissions":["tabs"],"host_permissions":["https://example.com/*"],
            "action":{"default_popup":"popup.html"},"optional_permissions":["cookies"]}),
        );
        let data = parse(&mut package, true).unwrap();
        assert!(!data.details.authorship);
        assert!(data.script.is_none());
        assert_eq!(data.details.popup.as_deref(), Some("popup.html"));
        assert_eq!(data.details.permissions, ["tabs"]);
        assert_eq!(data.details.optional, ["cookies"]);
        assert_eq!(data.details.sites.len(), 2);
        let stored: Value = serde_json::from_slice(&package.files["manifest.json"]).unwrap();
        assert!(stored.get("key").is_none());
        assert!(stored.get("update_url").is_none());
        assert!(!data.details.web_store);
        assert_eq!(
            stored["content_scripts"][0]["exclude_matches"],
            json!([
                "*://chromewebstore.google.com/*",
                "*://chrome.google.com/webstore*"
            ])
        );
    }

    #[test]
    fn portable_extensions_only_run_compatible_scripts() {
        let mut package = bundle(json!({}));
        let preview = parse(&mut package, false).unwrap();
        assert!(preview.details.javascript);
        assert!(preview.script.unwrap().contains("document.title="));
        for extra in [
            json!({"manifest_version":2}),
            json!({"permissions":["tabs"]}),
            json!({"background":{"service_worker":"start.js"}}),
            json!({"action":{"default_popup":"popup.html"}}),
            json!({"content_scripts":[{"matches":["*://*/*"],"js":["missing.js"]}]}),
            json!({"content_scripts":[{"matches":["https://evil*/*"],"js":["start.js"]}]}),
            json!({"content_scripts":[{"matches":["file:///*"],"js":["start.js"]}]}),
        ] {
            assert!(parse(&mut bundle(extra), false).is_err())
        }
    }

    #[test]
    fn rejects_sensitive_optional_rights_and_invalid_paths() {
        for extra in [
            json!({"permissions":["debugger"]}),
            json!({"optional_permissions":["nativeMessaging"]}),
            json!({"options_page":"../outside.html"}),
            json!({"version":"01.2"}),
            json!({"name":"misleading\u{202e}file"}),
            json!({"permissions":"tabs"}),
        ] {
            assert!(parse(&mut bundle(extra), true).is_err())
        }
    }
}
