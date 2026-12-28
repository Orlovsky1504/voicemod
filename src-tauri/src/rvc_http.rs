//! Минимальный HTTP-клиент для локального RVC-сервера (MMVCServerSIO). Только `127.0.0.1`, без зависимостей.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::path::PathBuf;
use std::time::Duration;

/// Предел ответа: экспортированная ONNX-модель занимает сотни МБ, больше гигабайта — явная ошибка.
const MAX_BODY: u64 = 1 << 30;

pub enum Part {
    Text(&'static str, String),
    File(&'static str, PathBuf),
}

fn connect(port: u16, timeout: Duration) -> Result<TcpStream, String> {
    let addr = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let s = TcpStream::connect_timeout(&addr, Duration::from_millis(1500))
        .map_err(|e| format!("RVC-сервер не отвечает на порту {port}: {e}"))?;
    s.set_read_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    s.set_write_timeout(Some(timeout)).map_err(|e| e.to_string())?;
    Ok(s)
}

/// Отвечает ли порт вообще (сервер загрузился и слушает).
pub fn port_open(port: u16) -> bool {
    connect(port, Duration::from_secs(1)).is_ok()
}

pub fn get(port: u16, path: &str, timeout: Duration) -> Result<Vec<u8>, String> {
    let mut s = connect(port, timeout)?;
    write!(s, "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n").map_err(|e| e.to_string())?;
    read_response(s)
}

/// POST `multipart/form-data`. Файлы читаются потоком, а не целиком в память.
pub fn post_multipart(port: u16, path: &str, parts: &[Part], timeout: Duration) -> Result<Vec<u8>, String> {
    let boundary = format!("----vmstudio{:x}", std::process::id() as u64 * 2_654_435_761);
    let mut heads = Vec::with_capacity(parts.len());
    let tail = format!("--{boundary}--\r\n");
    let mut length = tail.len() as u64;
    for part in parts {
        let (head, body_len) = match part {
            Part::Text(name, value) => (
                format!("--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n"),
                value.len() as u64,
            ),
            Part::File(name, file) => {
                let len = std::fs::metadata(file).map_err(|e| format!("не удалось прочитать файл: {e}"))?.len();
                let filename = safe_file_name(file)?;
                (
                    format!(
                        "--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"; filename=\"{filename}\"\r\nContent-Type: application/octet-stream\r\n\r\n"
                    ),
                    len,
                )
            }
        };
        length += head.len() as u64 + body_len + 2;
        heads.push(head);
    }

    let mut s = connect(port, timeout)?;
    let io_err = |e: io::Error| format!("обрыв связи с RVC-сервером: {e}");
    write!(
        s,
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\nContent-Type: multipart/form-data; boundary={boundary}\r\nContent-Length: {length}\r\n\r\n"
    )
    .map_err(io_err)?;
    for (part, head) in parts.iter().zip(heads) {
        s.write_all(head.as_bytes()).map_err(io_err)?;
        match part {
            Part::Text(_, value) => s.write_all(value.as_bytes()).map_err(io_err)?,
            Part::File(_, file) => {
                let mut f = std::fs::File::open(file).map_err(|e| format!("не удалось открыть файл: {e}"))?;
                io::copy(&mut f, &mut s).map_err(io_err)?;
            }
        }
        s.write_all(b"\r\n").map_err(io_err)?;
    }
    s.write_all(tail.as_bytes()).map_err(io_err)?;
    read_response(s)
}

/// Имя файла, безопасное для заголовка multipart.
pub fn safe_file_name(path: &std::path::Path) -> Result<String, String> {
    let name = path.file_name().ok_or("у файла нет имени")?.to_string_lossy();
    Ok(name.chars().map(|c| if c == '"' || c.is_control() { '_' } else { c }).collect())
}

fn read_response(stream: impl Read) -> Result<Vec<u8>, String> {
    let io_err = |e: io::Error| format!("RVC-сервер не ответил вовремя или оборвал связь: {e}");
    let mut r = BufReader::new(stream);
    let mut line = String::new();
    r.read_line(&mut line).map_err(io_err)?;
    let status: u16 = line.split_whitespace().nth(1).and_then(|v| v.parse().ok()).ok_or("непонятный ответ сервера")?;
    let mut length: Option<u64> = None;
    let mut chunked = false;
    loop {
        line.clear();
        if r.read_line(&mut line).map_err(io_err)? == 0 || line.trim().is_empty() {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(v) = lower.strip_prefix("content-length:") {
            length = v.trim().parse().ok();
        } else if lower.starts_with("transfer-encoding:") {
            chunked = lower.contains("chunked");
        }
    }
    let mut body = Vec::new();
    if chunked {
        loop {
            line.clear();
            r.read_line(&mut line).map_err(io_err)?;
            let size = u64::from_str_radix(line.trim().split(';').next().unwrap_or(""), 16)
                .map_err(|_| "повреждённый ответ сервера")?;
            if size == 0 {
                break;
            }
            if size > MAX_BODY || body.len() as u64 + size > MAX_BODY {
                return Err("слишком большой ответ сервера".into());
            }
            (&mut r).take(size).read_to_end(&mut body).map_err(io_err)?;
            line.clear();
            r.read_line(&mut line).map_err(io_err)?;
        }
    } else {
        (&mut r).take(length.unwrap_or(MAX_BODY).min(MAX_BODY)).read_to_end(&mut body).map_err(io_err)?;
        if length.is_some_and(|n| n != body.len() as u64) {
            return Err("ответ сервера оборвался".into());
        }
    }
    if status != 200 {
        return Err(format!("RVC-сервер вернул ошибку {status}"));
    }
    Ok(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_plain_and_chunked_bodies() {
        let plain = b"HTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\nnull";
        assert_eq!(read_response(&plain[..]).unwrap(), b"null");
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nnu\r\n2\r\nll\r\n0\r\n\r\n";
        assert_eq!(read_response(&chunked[..]).unwrap(), b"null");
    }

    #[test]
    fn rejects_errors_and_truncated_bodies() {
        assert!(read_response(&b"HTTP/1.1 500 X\r\nContent-Length: 0\r\n\r\n"[..]).is_err());
        assert!(read_response(&b"HTTP/1.1 200 OK\r\nContent-Length: 9\r\n\r\nnull"[..]).is_err());
    }

    #[test]
    fn file_name_cannot_break_the_header() {
        assert_eq!(safe_file_name(std::path::Path::new("a\"b\nc.pth")).unwrap(), "a_b_c.pth");
    }
}
