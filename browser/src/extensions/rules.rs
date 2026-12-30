//! Chrome's static DNR subset used by Android's WebView request interceptor.
//! Never execute extension code or accept arbitrary regular expressions here.
use super::{
    Error,
    archive::{Files, valid},
};
use regex::bytes::{RegexSet, RegexSetBuilder};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;

const BAD: Error =
    "Нужны статические правила Chrome с действиями block или allow. Проверьте условия в JSON.";
const LIMIT: Error = "Набор правил слишком большой для мобильного движка.";
pub const MAX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_RULES: usize = 4096;

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rule {
    id: u32,
    #[serde(default = "one")]
    priority: u32,
    action: Action,
    condition: Condition,
}
fn one() -> u32 {
    1
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Action {
    Allow {},
    Block {},
}

// Omitting a positive constraint means "any". An explicit empty list must
// never turn a narrow blocking rule into a catch-all.
fn nonempty<'de, D: serde::Deserializer<'de>>(source: D) -> Result<Vec<String>, D::Error> {
    let value = Vec::<String>::deserialize(source)?;
    if value.is_empty() {
        return Err(serde::de::Error::custom("empty constraint"));
    }
    Ok(value)
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
struct Condition {
    url_filter: Option<String>,
    is_url_filter_case_sensitive: bool,
    #[serde(deserialize_with = "nonempty", skip_serializing_if = "Vec::is_empty")]
    request_domains: Vec<String>,
    excluded_request_domains: Vec<String>,
    #[serde(alias = "domains")]
    #[serde(deserialize_with = "nonempty", skip_serializing_if = "Vec::is_empty")]
    initiator_domains: Vec<String>,
    #[serde(alias = "excludedDomains")]
    excluded_initiator_domains: Vec<String>,
    #[serde(deserialize_with = "nonempty", skip_serializing_if = "Vec::is_empty")]
    resource_types: Vec<String>,
    excluded_resource_types: Vec<String>,
    #[serde(deserialize_with = "nonempty", skip_serializing_if = "Vec::is_empty")]
    request_methods: Vec<String>,
    excluded_request_methods: Vec<String>,
}

#[derive(Debug)]
pub struct Policy {
    rules: Vec<Rule>,
    urls: RegexSet,
}

fn domain_matches(domains: &[String], host: &str) -> bool {
    domains
        .iter()
        .any(|domain| host == domain || host.strip_suffix(domain).is_some_and(|s| s.ends_with('.')))
}

fn contains(list: &[String], s: &str) -> bool {
    list.iter().any(|item| item == s)
}

impl Condition {
    fn matches(&self, host: &str, origin: &str, resource: &str, method: &str) -> bool {
        if resource == "main_frame"
            && self.resource_types.is_empty()
            && self.excluded_resource_types.is_empty()
        {
            return false;
        }
        (self.resource_types.is_empty() || contains(&self.resource_types, resource))
            && !contains(&self.excluded_resource_types, resource)
            && (self.request_methods.is_empty() || contains(&self.request_methods, method))
            && !contains(&self.excluded_request_methods, method)
            && (self.request_domains.is_empty() || domain_matches(&self.request_domains, host))
            && !domain_matches(&self.excluded_request_domains, host)
            && (self.initiator_domains.is_empty()
                || domain_matches(&self.initiator_domains, origin))
            && !domain_matches(&self.excluded_initiator_domains, origin)
    }

    fn compile(&mut self) -> Result<String, Error> {
        if !self.resource_types.is_empty() && !self.excluded_resource_types.is_empty()
            || !self.request_methods.is_empty() && !self.excluded_request_methods.is_empty()
        {
            return Err(BAD);
        }
        if self
            .resource_types
            .iter()
            .chain(&self.excluded_resource_types)
            .any(|kind| {
                !matches!(
                    kind.as_str(),
                    "main_frame"
                        | "sub_frame"
                        | "stylesheet"
                        | "script"
                        | "image"
                        | "font"
                        | "media"
                        | "xmlhttprequest"
                        | "other"
                )
            })
            || self
                .request_methods
                .iter()
                .chain(&self.excluded_request_methods)
                .any(|method| {
                    !matches!(
                        method.as_str(),
                        "connect"
                            | "delete"
                            | "get"
                            | "head"
                            | "options"
                            | "patch"
                            | "post"
                            | "put"
                            | "other"
                    )
                })
        {
            return Err(BAD);
        }
        for name in self
            .request_domains
            .iter_mut()
            .chain(&mut self.excluded_request_domains)
            .chain(&mut self.initiator_domains)
            .chain(&mut self.excluded_initiator_domains)
        {
            if name.is_empty() || !name.is_ascii() || name.contains(['*', '/', ' ']) {
                return Err(BAD);
            }
            name.make_ascii_lowercase()
        }
        let mut pattern = self.url_filter.as_deref().unwrap_or("*");
        if pattern.is_empty() || pattern.len() > 1024 || !pattern.is_ascii() {
            return Err(BAD);
        }
        let mut out = String::new();
        if !self.is_url_filter_case_sensitive {
            out.push_str("(?i)")
        }
        if let Some(rest) = pattern.strip_prefix("||") {
            if rest.is_empty() || rest.starts_with('*') {
                return Err(BAD);
            }
            out.push_str(r"^https?://(?:[^/:?#@.]+\.)*");
            pattern = rest;
        } else if let Some(rest) = pattern.strip_prefix('|') {
            out.push('^');
            pattern = rest;
        }
        let anchored = pattern.ends_with('|');
        pattern = pattern.strip_suffix('|').unwrap_or(pattern);
        if pattern.contains('|') {
            return Err(BAD);
        }
        let mut literal = String::new();
        for c in pattern.chars() {
            if !matches!(c, '*' | '^') {
                literal.push(c);
                continue;
            }
            out.push_str(&regex::escape(&literal));
            literal.clear();
            out.push_str(if c == '*' {
                ".*"
            } else {
                r"(?:[^a-zA-Z0-9_.%-]|$)"
            });
        }
        out.push_str(&regex::escape(&literal));
        if anchored {
            out.push('$')
        }
        Ok(out)
    }
}

impl Policy {
    pub fn load(m: &Value, files: &Files) -> Result<Option<Self>, Error> {
        let Some(spec) = m.get("declarative_net_request") else {
            return Ok(None);
        };
        let resources = spec["rule_resources"].as_array().ok_or(BAD)?;
        let mut size = 0;
        let mut rules = Vec::new();
        let mut seen = HashSet::new();
        if resources.len() > 100 {
            return Err(LIMIT);
        }
        for resource in resources {
            let id = resource["id"].as_str().ok_or(BAD)?;
            if id.is_empty() || !seen.insert(id) {
                return Err(BAD);
            }
            if !resource["enabled"].as_bool().ok_or(BAD)? {
                continue;
            }
            let path = resource["path"].as_str().filter(|p| valid(p)).ok_or(BAD)?;
            let data = files.get(path).ok_or(BAD)?;
            size += data.len();
            if size > MAX_BYTES {
                return Err(LIMIT);
            }
            let batch: Vec<Rule> = serde_json::from_slice(data).map_err(|_| BAD)?;
            if batch.len() + rules.len() > MAX_RULES {
                return Err(LIMIT);
            }
            let mut ids = HashSet::new();
            if batch
                .iter()
                .any(|rule| rule.id == 0 || rule.priority == 0 || !ids.insert(rule.id))
            {
                return Err(BAD);
            }
            rules.extend(batch);
        }
        if rules.is_empty() {
            return Err(BAD);
        }
        Self::build(rules).map(Some)
    }
    fn build(mut rules: Vec<Rule>) -> Result<Self, Error> {
        if rules.len() > MAX_RULES {
            return Err(LIMIT);
        }
        let filters = rules
            .iter_mut()
            .map(|r| r.condition.compile())
            .collect::<Result<Vec<_>, _>>()?;
        let urls = RegexSetBuilder::new(filters)
            .unicode(false)
            .size_limit(4 * 1024 * 1024)
            .dfa_size_limit(512 * 1024)
            .build()
            .map_err(|_| LIMIT)?;
        Ok(Self { rules, urls })
    }
    pub fn encode(&self) -> Result<Vec<u8>, Error> {
        let bytes = serde_json::to_vec(&self.rules).map_err(|_| BAD)?;
        if bytes.len() > MAX_BYTES * 2 {
            return Err(LIMIT);
        }
        Ok(bytes)
    }
    pub fn decode(data: &[u8]) -> Result<Self, Error> {
        if data.len() > MAX_BYTES * 2 {
            return Err(LIMIT);
        }
        Self::build(serde_json::from_slice(data).map_err(|_| BAD)?)
    }
    pub fn count(&self) -> usize {
        self.rules.len()
    }

    pub fn blocks(
        &self,
        url: &str,
        host: &str,
        origin: &str,
        resource: &str,
        method: &str,
    ) -> bool {
        // Installed filters must not interfere with browsing the store or
        // the subresources it loads. Downloads are made by the Rust client.
        if [host, origin].iter().any(|v| {
            matches!(
                v.trim_end_matches('.'),
                "chromewebstore.google.com" | "chrome.google.com" | "vela.browser"
            )
        }) {
            return false;
        }
        self.urls
            .matches(url.as_bytes())
            .into_iter()
            .map(|i| &self.rules[i])
            .filter(|r| r.condition.matches(host, origin, resource, method))
            .max_by_key(|r| (r.priority, matches!(r.action, Action::Allow {})))
            .is_some_and(|r| matches!(r.action, Action::Block {}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn parse(data: Value) -> Result<Policy, Error> {
        let m = json!({"declarative_net_request":{"rule_resources":[{"id":"one","enabled":true,"path":"rules.json"}]}});
        let mut files = Files::new();
        files.insert("rules.json".into(), serde_json::to_vec(&data).unwrap());
        Policy::load(&m, &files)?.ok_or(BAD)
    }

    #[test]
    fn anchor_exclusions_and_allow_priority() {
        let p=parse(json!([
            {"id":1,"action":{"type":"block"},"condition":{"urlFilter":"||media.example.org^","excludedInitiatorDomains":["other.org"]}},
            {"id":2,"action":{"type":"allow"},"condition":{"urlFilter":"*/allowed*","resourceTypes":["image"]}},
            {"id":3,"priority":2,"action":{"type":"block"},"condition":{"urlFilter":"|https://media.example.org/allowed/hidden|"}}
        ])).unwrap();
        let p = Policy::decode(&p.encode().unwrap()).unwrap();
        assert_eq!(p.count(), 3);
        let block = |path: &str, origin: &str, resource: &str| {
            let url = url::Url::parse(path).unwrap();
            p.blocks(path, url.host_str().unwrap(), origin, resource, "get")
        };
        assert!(block(
            "https://cdn.media.example.org:8090/path",
            "site.org",
            "image"
        ));
        assert!(!block(
            "https://media.example.org/path",
            "sub.other.org",
            "image"
        ));
        assert!(!block(
            "https://media.example.org/path",
            "site.org",
            "main_frame"
        ));
        assert!(!block(
            "https://media.example.org/allowed",
            "site.org",
            "image"
        ));
        assert!(block(
            "https://media.example.org/allowed",
            "site.org",
            "script"
        ));
        assert!(block(
            "https://media.example.org/allowed/hidden",
            "site.org",
            "image"
        ));
        assert!(!block(
            "https://media.example.org.foo/path",
            "site.org",
            "image"
        ));
        assert!(!block(
            "https://site.org/media.example.org/",
            "site.org",
            "script"
        ));
        assert!(!block(
            "https://othermedia.example.org/",
            "site.org",
            "image"
        ));
    }
    #[test]
    fn even_broad_filters_cannot_block_store_browsing() {
        let policy =
            parse(json!([{"id":1,"action":{"type":"block"},"condition":{"urlFilter":"*"}}]))
                .unwrap();
        for site in ["chromewebstore.google.com", "chrome.google.com"] {
            assert!(!policy.blocks(
                &format!("https://{site}/detail/x"),
                site,
                "",
                "sub_frame",
                "get"
            ));
            assert!(!policy.blocks(
                "https://assets.example.org/site.js",
                "assets.example.org",
                site,
                "script",
                "get"
            ));
        }
        assert!(policy.blocks(
            "https://assets.example.org/site.js",
            "assets.example.org",
            "www.example.org",
            "script",
            "get"
        ));
    }

    #[test]
    fn does_not_silently_discard_rule_constraints() {
        for rule in [
            json!({"id":1,"action":{"type":"redirect"},"condition":{}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"regexFilter":"test"}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"resourceTypes":[]}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"requestDomains":[]}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"requestMethods":["NOTHING"]}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"excludedResourceTypes":["unknown"]}}),
            json!({"id":1,"action":{"type":"block"},"condition":{"unknown":true}}),
        ] {
            assert!(parse(json!([rule])).is_err())
        }
    }
}
