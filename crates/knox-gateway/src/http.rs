//! Hardened HTTP/1.1 request/response codec for `knox-gateway`.
//!
//! Enforces RFC 9112 framing rules: bounded request/header/chunk lines,
//! strict rejection of `Transfer-Encoding` + `Content-Length` combinations and
//! duplicate `Content-Length` headers, exact comma-tokenized `chunked` parsing,
//! bounded trailer consumption, and a 16 MiB body size cap.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;

use crate::{HttpRequest, HttpResponse};

const MAX_HTTP_BODY_BYTES: usize = 16 * 1024 * 1024;
const MAX_HTTP_HEADERS: usize = 128;
const MAX_HEADER_LINE_BYTES: usize = 8 * 1024;

#[derive(Default)]
struct ParsedHeaders {
    authorization: Option<String>,
    origin: Option<String>,
    accept_sse: bool,
    content_length: Option<usize>,
    is_chunked: bool,
}

/// Reads and parses a single HTTP/1.1 request from `stream`, returning `None`
/// on EOF, malformed syntax, smuggling attempts, or size-limit violations.
pub(crate) fn read_http_request(stream: &mut TcpStream) -> Option<HttpRequest> {
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    let (method, path) = parse_request_line(&mut reader)?;
    let headers = parse_headers(&mut reader)?;
    let body_bytes = read_request_body(&mut reader, &headers)?;
    Some(HttpRequest {
        method,
        path,
        authorization: headers.authorization,
        origin: headers.origin,
        accept_sse: headers.accept_sse,
        body: String::from_utf8_lossy(&body_bytes).to_string(),
    })
}

fn parse_request_line<R: BufRead>(reader: &mut R) -> Option<(String, String)> {
    let line = read_bounded_line(reader, MAX_HEADER_LINE_BYTES)?;
    if line.is_empty() {
        return None;
    }
    let mut parts = line.split_whitespace();
    let method = parts.next()?.to_string();
    let path = parts.next()?.to_string();
    let version = parts.next()?;
    if method.is_empty() || !path.starts_with('/') || !version.starts_with("HTTP/1.") {
        return None;
    }
    if parts.next().is_some() {
        return None;
    }
    Some((method, path))
}

fn parse_headers<R: BufRead>(reader: &mut R) -> Option<ParsedHeaders> {
    let mut headers = ParsedHeaders::default();
    let mut has_transfer_encoding = false;
    let mut count = 0usize;

    loop {
        let line = read_bounded_line(reader, MAX_HEADER_LINE_BYTES)?;
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        count += 1;
        if count > MAX_HTTP_HEADERS {
            return None;
        }
        let (k, v) = trimmed.split_once(':')?;
        let key = k.trim().to_ascii_lowercase();
        let val = v.trim();
        match key.as_str() {
            "authorization" => headers.authorization = Some(val.to_string()),
            "origin" => headers.origin = Some(val.to_string()),
            "accept" => headers.accept_sse = val.to_ascii_lowercase().contains("text/event-stream"),
            "transfer-encoding" => {
                if has_transfer_encoding {
                    return None;
                }
                has_transfer_encoding = true;
                let tokens: Vec<&str> = val
                    .split(',')
                    .map(|t| t.trim())
                    .filter(|t| !t.is_empty())
                    .collect();
                if tokens.len() != 1 || !tokens[0].eq_ignore_ascii_case("chunked") {
                    return None;
                }
                headers.is_chunked = true;
            }
            "content-length" => {
                if headers.content_length.is_some() {
                    return None;
                }
                let len = val.parse::<usize>().ok()?;
                if len > MAX_HTTP_BODY_BYTES {
                    return None;
                }
                headers.content_length = Some(len);
            }
            _ => {}
        }
    }

    // RFC 9112 §6.3: reject messages containing both Transfer-Encoding and Content-Length.
    if has_transfer_encoding && headers.content_length.is_some() {
        return None;
    }
    Some(headers)
}

fn read_request_body<R: BufRead>(reader: &mut R, headers: &ParsedHeaders) -> Option<Vec<u8>> {
    if headers.is_chunked {
        return read_chunked_body(reader, MAX_HTTP_BODY_BYTES);
    }
    let len = headers.content_length.unwrap_or(0);
    let mut buf = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut buf).ok()?;
    }
    Some(buf)
}

fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> Option<String> {
    let mut buf = Vec::new();
    let mut limited = reader.take((max_bytes as u64).saturating_add(1));
    let n = limited.read_until(b'\n', &mut buf).ok()?;
    if n == 0 {
        return Some(String::new());
    }
    if buf.len() > max_bytes {
        return None;
    }
    String::from_utf8(buf).ok()
}

fn read_chunked_body<R: BufRead>(reader: &mut R, max_bytes: usize) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    loop {
        let size_line = read_bounded_line(reader, MAX_HEADER_LINE_BYTES)?;
        if size_line.is_empty() {
            return None;
        }
        let size_hex = size_line
            .trim_end_matches(['\r', '\n'])
            .split(';')
            .next()?
            .trim();
        let chunk_len = usize::from_str_radix(size_hex, 16).ok()?;
        if chunk_len == 0 {
            consume_chunk_trailers(reader)?;
            break;
        }
        if out.len().checked_add(chunk_len)? > max_bytes {
            return None;
        }
        let start = out.len();
        out.resize(start + chunk_len, 0);
        reader.read_exact(&mut out[start..]).ok()?;
        let mut crlf = [0u8; 2];
        reader.read_exact(&mut crlf).ok()?;
        if crlf != *b"\r\n" {
            return None;
        }
    }
    Some(out)
}

fn consume_chunk_trailers<R: BufRead>(reader: &mut R) -> Option<()> {
    for _ in 0..=MAX_HTTP_HEADERS {
        let line = read_bounded_line(reader, MAX_HEADER_LINE_BYTES)?;
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            return Some(());
        }
        if !trimmed.contains(':') {
            return None;
        }
    }
    None
}

/// Writes an [`HttpResponse`] with proper status phrase, SSE cache header, and `WWW-Authenticate`.
pub(crate) fn write_http_response(
    stream: &mut TcpStream,
    resp: &HttpResponse,
) -> std::io::Result<()> {
    let reason = match resp.status {
        200 => "OK",
        201 => "Created",
        202 => "Accepted",
        204 => "No Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Error",
    };
    let cors_headers = if resp.status == 204 {
        "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Authorization, Content-Type, Accept\r\n"
    } else {
        ""
    };
    let cache_header = if resp.content_type == "text/event-stream" {
        "Cache-Control: no-cache\r\n"
    } else {
        ""
    };
    let auth_header = match resp.www_authenticate.as_deref() {
        Some(val) => format!("WWW-Authenticate: {val}\r\n"),
        None => String::new(),
    };
    let head = format!(
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\n{}{cors_headers}{auth_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        resp.status,
        reason,
        resp.content_type,
        cache_header,
        resp.body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(resp.body.as_bytes())?;
    stream.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn test_read_chunked_body_decodes_segments_and_trailers() {
        let raw = b"5\r\nhello\r\n6\r\n world\r\n0\r\nX-Checksum: abc\r\n\r\n";
        let mut cursor = Cursor::new(&raw[..]);
        let decoded = read_chunked_body(&mut cursor, 1024).unwrap();
        assert_eq!(decoded, b"hello world");
    }

    #[test]
    fn test_read_chunked_body_enforces_cap() {
        let raw = b"a\r\n0123456789\r\n0\r\n\r\n";
        let mut cursor = Cursor::new(&raw[..]);
        assert!(read_chunked_body(&mut cursor, 5).is_none());
    }

    #[test]
    fn test_parse_headers_rejects_te_and_cl_smuggling() {
        let raw = b"Transfer-Encoding: chunked\r\nContent-Length: 5\r\n\r\n";
        let mut cursor = Cursor::new(&raw[..]);
        assert!(parse_headers(&mut cursor).is_none());
    }

    #[test]
    fn test_parse_headers_rejects_duplicate_content_length() {
        let raw = b"Content-Length: 5\r\nContent-Length: 10\r\n\r\n";
        let mut cursor = Cursor::new(&raw[..]);
        assert!(parse_headers(&mut cursor).is_none());
    }

    #[test]
    fn test_parse_headers_rejects_non_chunked_transfer_encoding() {
        let raw = b"Transfer-Encoding: gzip, chunked\r\n\r\n";
        let mut cursor = Cursor::new(&raw[..]);
        assert!(parse_headers(&mut cursor).is_none());
    }

    #[test]
    fn test_read_bounded_line_rejects_oversized_line() {
        let raw = format!("{}\r\n", "a".repeat(64));
        let mut cursor = Cursor::new(raw.as_bytes());
        assert!(read_bounded_line(&mut cursor, 32).is_none());
    }
}
