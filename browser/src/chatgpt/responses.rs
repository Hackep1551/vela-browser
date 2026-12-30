use super::{
    super::{
        AGENT, FAILED, MAX_ARGS, MAX_RESPONSE, MAX_TEXT, SYSTEM, Stream, client, tools_schema,
        transport_error,
    },
    *,
};
const LIMITS: &str = "Лимит ChatGPT исчерпан. Проверьте использование тарифа в настройках ChatGPT.";
const UNAVAILABLE: &str = "Модель недоступна. Обновите список моделей ChatGPT.";
const NAMESPACE: &str = "browser";

fn error(status: reqwest::StatusCode) -> &'static str {
    match status.as_u16() {
        401 | 403 => REAUTHORIZE,
        429 => LIMITS,
        400 | 404 | 422 => UNAVAILABLE,
        _ => "ChatGPT временно недоступен. Повторите запрос позже.",
    }
}
fn catalog(v: &Value) -> Answer<Vec<Model>> {
    let mut out = Vec::new();
    for m in v["models"].as_array().ok_or(UNAVAILABLE)? {
        if m["visibility"] != "list" {
            continue;
        }
        let Some(slug) = m["slug"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 180 && s.bytes().all(|b| b.is_ascii_graphic()))
        else {
            continue;
        };
        let label = m["display_name"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 240 && !s.chars().any(char::is_control))
            .unwrap_or(slug);
        out.push(Model {
            slug: slug.to_owned(),
            label: label.to_owned(),
        });
        if out.len() >= 250 {
            break;
        }
    }
    if out.is_empty() {
        return Err(UNAVAILABLE);
    }
    Ok(out)
}
pub(super) async fn models(token: &str) -> Answer<Vec<Model>> {
    let url = Url::parse("https://api.openai.com/v1/models").map_err(|_| FAILED)?;
    let r = client(&url, 24)?
        .get(url)
        .bearer_auth(token)
        .send()
        .await
        .map_err(transport_error)?;
    if !r.status().is_success() {
        return Err(error(r.status()));
    }
    catalog(&oauth::read::<Value>(r, 4 * 1024 * 1024).await?)
}
fn payload(model: &str, lines: Vec<Value>, tools: bool) -> Answer<Value> {
    let mut input = vec![];
    for message in lines {
        let text = message["content"].as_str().ok_or(FAILED)?;
        match message["role"].as_str(){
            Some("assistant"|"user")=>{
                if !text.is_empty(){input.push(json!({"type":"message","role":message["role"],"content":text}));}
                if let Some(calls)=message["tool_calls"].as_array(){
                    for c in calls{
                        input.push(json!({"type":"function_call","namespace":NAMESPACE,"call_id":c["id"],
                            "name":c["function"]["name"],"arguments":c["function"]["arguments"]}));
                    }
                }
            }
            Some("tool")=>input.push(json!({"type":"function_call_output","call_id":message["tool_call_id"],"output":text})),
            _=>return Err(FAILED)
        }
    }
    let instructions = if tools {
        format!("{SYSTEM}{AGENT}")
    } else {
        SYSTEM.to_owned()
    };
    let mut data = json!({"store":false,"stream":true,"instructions":instructions,"model":model,"input":input});
    if tools {
        let mut definitions = vec![];
        for item in tools_schema().as_array().ok_or(FAILED)? {
            let mut f = item["function"].clone();
            f["type"] = json!("function");
            definitions.push(f);
        }
        data["tools"] = json!([{"type":"namespace","name":NAMESPACE,"description":"Vela browser actions, subject to user approval","tools":definitions}]);
        data["parallel_tool_calls"] = json!(false);
    }
    Ok(data)
}
#[derive(Default)]
struct Response {
    value: Stream,
    complete: bool,
}
impl Response {
    fn event(&mut self, msg: &Value) -> Answer<Option<String>> {
        match msg["type"].as_str() {
            Some("response.output_text.delta" | "response.refusal.delta") => {
                let v = msg["delta"].as_str().ok_or(FAILED)?;
                if self.value.text.len() + v.len() > MAX_TEXT {
                    return Err(FAILED);
                }
                self.value.text.push_str(v);
                return Ok(Some(v.to_string()));
            }
            Some("response.completed") => {
                let final_data = &msg["response"];
                if final_data["status"] != "completed" {
                    return Err(FAILED);
                }
                let mut text = String::new();
                for output in final_data["output"].as_array().ok_or(FAILED)? {
                    match output["type"].as_str() {
                        Some("message") => {
                            if let Some(parts) = output["content"].as_array() {
                                for p in parts {
                                    if let Some(s) =
                                        p["text"].as_str().or_else(|| p["refusal"].as_str())
                                    {
                                        text.push_str(s);
                                    }
                                }
                            }
                        }
                        Some("function_call") => {
                            if !self.value.name.is_empty()
                                || output["namespace"].as_str().is_some_and(|n| n != NAMESPACE)
                            {
                                return Err(FAILED);
                            }
                            self.value.name = output["name"].as_str().ok_or(FAILED)?.to_owned();
                            self.value.id = output["call_id"].as_str().ok_or(FAILED)?.to_owned();
                            self.value.arguments =
                                output["arguments"].as_str().ok_or(FAILED)?.to_owned();
                            if self.value.name.len() > 80
                                || self.value.id.is_empty()
                                || self.value.id.len() > 200
                                || self.value.arguments.len() > MAX_ARGS
                            {
                                return Err(FAILED);
                            }
                        }
                        _ => {}
                    }
                }
                if text.len() > MAX_TEXT {
                    return Err(FAILED);
                }
                if !text.is_empty() {
                    self.value.text = text;
                }
                self.complete = true;
                self.value.seen = true;
            }
            Some("response.failed" | "response.incomplete" | "error") => return Err(FAILED),
            _ => {}
        }
        Ok(None)
    }
}
pub(super) async fn complete(
    model: &str,
    token: &str,
    lines: Vec<Value>,
    tools: bool,
    tx: &Tx,
    revision: u64,
) -> Answer<Value> {
    let url = Url::parse("https://api.openai.com/v1/responses").map_err(|_| FAILED)?;
    let data = payload(model, lines, tools)?;
    let mut r = client(&url, 120)?
        .post(url)
        .bearer_auth(token)
        .json(&data)
        .send()
        .await
        .map_err(transport_error)?;
    if !r.status().is_success() {
        return Err(error(r.status()));
    }
    let mut result = Response::default();
    let mut buf = Vec::new();
    let mut sent = None;
    let mut pending = String::new();
    let mut size = 0;
    loop {
        let chunk = r.chunk().await.map_err(transport_error)?;
        if let Some(bytes) = &chunk {
            size += bytes.len();
            if size > MAX_RESPONSE {
                return Err(FAILED);
            }
            buf.extend_from_slice(bytes);
        } else {
            buf.push(b'\n');
        }
        let mut from = 0;
        while let Some(i) = buf[from..].iter().position(|b| *b == b'\n') {
            let line = std::str::from_utf8(&buf[from..from + i])
                .map_err(|_| FAILED)?
                .trim();
            from += i + 1;
            let Some(text) = line.strip_prefix("data:").map(str::trim) else {
                continue;
            };
            if text.is_empty() || text == "[DONE]" {
                continue;
            }
            let msg = serde_json::from_str(text).map_err(|_| FAILED)?;
            if let Some(part) = result.event(&msg)? {
                pending.push_str(&part);
                if sent.is_none_or(|t: std::time::Instant| t.elapsed() >= Duration::from_millis(24))
                {
                    send(
                        tx,
                        Message::Assistant(Event::Delta(revision, std::mem::take(&mut pending))),
                    );
                    sent = Some(std::time::Instant::now());
                }
            }
            if result.complete {
                return result.value.finish(tools);
            }
        }
        buf.drain(..from);
        if chunk.is_none() {
            break;
        }
    }
    Err("Не получено подтверждение завершения ответа ChatGPT.")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn models_in_user_order_and_supported_responses_format() {
        let m=catalog(&json!({"models":[{"slug":"z","visibility":"list","display_name":"Last"},{"slug":"b","visibility":"hidden"},{"slug":"a","visibility":"list"}]})).unwrap();
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].label, "Last");
        assert_eq!(m[1].slug, "a");
        let data=payload("z",vec![json!({"role":"user","content":"hello"}),json!({"role":"assistant","content":"","tool_calls":[{"id":"x","function":{"name":"back","arguments":"{}"}}]}),json!({"role":"tool","tool_call_id":"x","content":"ok"})],true).unwrap();
        assert_eq!(data["input"][2]["type"], "function_call_output");
        assert_eq!(data["tools"][0]["type"], "namespace");
        assert_eq!(data["stream"], true);
        assert_eq!(data["store"], false);
        for key in [
            "messages",
            "temperature",
            "max_output_tokens",
            "previous_response_id",
        ] {
            assert!(data.get(key).is_none());
        }
        let mut r = Response::default();
        r.event(&json!({"type":"response.completed","response":{"status":"completed","output":[{"type":"function_call","namespace":"browser","name":"click","call_id":"x","arguments":"{\"target\":3}"}]}})).unwrap();
        assert_eq!(r.value.finish(true).unwrap()["call"]["args"]["target"], 3);
        assert!(
            Response::default()
                .event(&json!({"type":"response.failed"}))
                .is_err()
        );
    }
}
