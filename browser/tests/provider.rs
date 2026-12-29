//! Deterministic loopback fixture for the disposable --check profile. No vendor API.
use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::TcpStream,
    time::Duration,
};

fn packet(msg: Value) -> String {
    json!({"choices":[{"index":0,"message":msg,"finish_reason":"stop"}]}).to_string()
}
fn call(id: &str, name: &str, args: Value) -> String {
    packet(json!({"role":"assistant","content":null,"tool_calls":[
        {"id":id,"type":"function","function":{"name":name,"arguments":args.to_string()}}
    ]}))
}
fn answer(body: &Value) -> Option<(String, bool)> {
    let messages = body["messages"].as_array()?;
    let last = messages.last()?;
    let request = messages.iter().rev().find(|m| m["role"] == "user")?["content"].as_str()?;
    let content = last["content"].as_str()?;
    let all = body.to_string();
    if body["stream"] != true
        || body["model"] != "vela-local"
        || messages.first()?["role"] != "system"
        || [
            "Vela-42",
            "invisible-fixture",
            "Vela-Test-Only",
            "1234-hidden",
        ]
        .iter()
        .any(|needle| all.contains(needle))
    {
        return None;
    }
    let reply = |text: &str| Some((packet(json!({"role":"assistant","content":text})), false));
    let tool = |id, name, args| Some((call(id, name, args), false));
    let enabled = body["tools"].as_array().is_some_and(|v| v.len() == 6);
    if last["role"] == "tool" {
        if !enabled {
            return None;
        }
        match last["tool_call_id"].as_str()? {
            "read" if content.contains("1. Кнопка «Показать маршрут»") => {
                return tool("route", "click", json!({"target":1}));
            }
            "route" if content.contains("нажатие") => return reply("Маршрут открыт."),
            "scroll" => return reply("Прокрутка завершена."),
            _ => return None,
        }
    }
    if request.contains("TEST_SLOW") {
        std::thread::sleep(Duration::from_secs(3));
        return reply("Unexpected delayed answer");
    }
    if request.contains("TEST_NO_TOOLS") {
        return tool("read", "read_page", json!({}));
    }
    if request.contains("TEST_READ") && enabled {
        return tool("read", "read_page", json!({}));
    }
    if request.contains("TEST_SCROLL") && enabled {
        return tool("scroll", "scroll", json!({"direction":"down"}));
    }
    if request.contains("TEST_SEARCH") && enabled {
        return tool(
            "search",
            "search_web",
            json!({"engine":"yandex","query":"путеводитель"}),
        );
    }
    if request.contains("TEST_INFO") && content.contains("Показать маршрут") {
        return reply("Фрагмент получен.");
    }
    if request.contains("TEST_CHAT")
        && (!body["tools"].is_null() || all.contains("Показать маршрут"))
    {
        return None;
    }
    let mut out = String::from(": Vela loopback\r\n\r\n");
    for part in ["Привет", ", Vela! ", "**Проверка** <img src=x>"] {
        out.push_str(&format!(
            "data: {}\r\n\r\n",
            json!({"choices":[{"delta":{"content":part}}]})
        ));
    }
    out.push_str("data: [DONE]\r\n\r\n");
    Some((out, true))
}

pub fn handle(stream: &mut TcpStream, initial: &[u8]) {
    let mut bytes = initial.to_vec();
    let mut buf = [0; 4096];
    let result = (|| -> Option<(String, bool)> {
        let start = loop {
            if let Some(pos) = bytes.windows(4).position(|v| v == b"\r\n\r\n") {
                break pos + 4;
            }
            if bytes.len() > 16384 {
                return None;
            }
            let n = stream.read(&mut buf).ok()?;
            if n == 0 {
                return None;
            }
            bytes.extend_from_slice(&buf[..n]);
        };
        let headers = std::str::from_utf8(&bytes[..start]).ok()?.to_lowercase();
        let testing = headers.contains("\r\nauthorization: bearer vela-test-only\r\n");
        if !testing && headers.contains("authorization:") {
            return None;
        }
        let len: usize = headers
            .lines()
            .find_map(|s| s.strip_prefix("content-length:"))?
            .trim()
            .parse()
            .ok()?;
        if len > 330000 || !headers.starts_with("post /v1/chat/completions ") {
            return None;
        }
        while bytes.len() < start + len {
            let n = stream.read(&mut buf).ok()?;
            if n == 0 {
                return None;
            }
            bytes.extend_from_slice(&buf[..n]);
        }
        let body = serde_json::from_slice::<Value>(&bytes[start..start + len]).ok()?;
        if body.to_string().contains("TEST_CHAT") && !testing {
            return None;
        }
        answer(&body)
    })();
    let Some((content, sse)) = result else {
        let _ = stream.write_all(
            b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        );
        return;
    };
    let mime = if sse {
        "text/event-stream"
    } else {
        "application/json"
    };
    let _ = write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: {mime}; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        content.len()
    );
    if sse {
        // Split a UTF-8 character across HTTP reads.
        let split = content.find('П').unwrap() + 1;
        let _ = stream.write_all(&content.as_bytes()[..split]);
        std::thread::sleep(Duration::from_millis(45));
        let middle = content.find("**").unwrap();
        let _ = stream.write_all(&content.as_bytes()[split..middle]);
        std::thread::sleep(Duration::from_millis(150));
        let _ = stream.write_all(&content.as_bytes()[middle..]);
    } else {
        let _ = stream.write_all(content.as_bytes());
    }
}
