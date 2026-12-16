// The URL and digest identify a pinned model. A partial file can be reused
// across restarts, including when all bytes arrived just before a shutdown.
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use reqwest::{header, Client, StatusCode};
use ring::digest::{Context, SHA256};

pub fn client() -> Result<Client, String> {
    Client::builder()
        .connect_timeout(Duration::from_secs(20))
        .read_timeout(Duration::from_secs(60))
        .user_agent(concat!("Ciel/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|e| e.to_string())
}

fn digest_matches(hash: Context, digest: &str) -> bool {
    let hex: String = hash
        .finish()
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    hex == digest
}

pub async fn verified(
    client: &Client,
    url: &str,
    part: &Path,
    size: u64,
    digest: &str,
    progress: impl Fn(u64),
) -> Result<(), String> {
    let mut offset = fs::metadata(part).map_or(0, |m| m.len());
    let mut hash = Context::new(&SHA256);
    if offset > 0 && offset <= size {
        let mut input = File::open(part).map_err(|e| e.to_string())?;
        let mut buffer = [0; 65536];
        loop {
            let n = input.read(&mut buffer).map_err(|e| e.to_string())?;
            if n == 0 {
                break;
            }
            hash.update(&buffer[..n]);
        }
        if offset == size {
            if digest_matches(hash.clone(), digest) {
                progress(size);
                return Ok(());
            }
            offset = 0;
        }
    } else {
        offset = 0;
    }

    let request = client.get(url);
    let mut response = if offset > 0 {
        let partial = client
            .get(url)
            .header(header::RANGE, format!("bytes={offset}-"))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if partial.status() == StatusCode::RANGE_NOT_SATISFIABLE {
            offset = 0;
            hash = Context::new(&SHA256);
            request.send().await
        } else {
            Ok(partial)
        }
    } else {
        request.send().await
    }
    .map_err(|e| e.to_string())?;

    match response.status() {
        StatusCode::PARTIAL_CONTENT => {
            let expected = format!("bytes {offset}-{}/{size}", size - 1);
            if response
                .headers()
                .get(header::CONTENT_RANGE)
                .and_then(|h| h.to_str().ok())
                != Some(&expected)
            {
                return Err("Unexpected byte range in model download".into());
            }
        }
        StatusCode::OK => {
            offset = 0;
            hash = Context::new(&SHA256);
        }
        status => return Err(format!("HTTP {status}")),
    }
    let mut out = OpenOptions::new()
        .write(true)
        .create(true)
        .append(offset > 0)
        .truncate(offset == 0)
        .open(part)
        .map_err(|e| e.to_string())?;
    let mut received = offset;
    progress(received);
    let mut last = Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        received += chunk.len() as u64;
        if received > size {
            break;
        }
        out.write_all(&chunk).map_err(|e| e.to_string())?;
        hash.update(&chunk);
        if last.elapsed() >= Duration::from_millis(250) {
            progress(received);
            last = Instant::now();
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    drop(out);
    if received < size {
        return Err("Incomplete model download".into());
    }
    if received != size || !digest_matches(hash, digest) {
        fs::remove_file(part).map_err(|e| e.to_string())?;
        return Err("Model download did not match its checksum".into());
    }
    progress(size);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    #[tokio::test]
    async fn resumes_or_restarts_and_checks_the_complete_file() {
        let content = b"abcdef";
        let digest: String = ring::digest::digest(&SHA256, content)
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        let dir = std::env::temp_dir().join(format!("ciel-range-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let part = dir.join("model.part");
        for (status, headers, body, succeeds) in [
            (
                "206 Partial Content",
                "Content-Range: bytes 3-5/6\r\n",
                "def",
                true,
            ),
            ("200 OK", "", "abcdef", true),
            (
                "206 Partial Content",
                "Content-Range: bytes 2-4/6\r\n",
                "cde",
                false,
            ),
            (
                "206 Partial Content",
                "Content-Range: bytes 3-5/6\r\n",
                "xyz",
                false,
            ),
        ] {
            fs::write(&part, b"abc").unwrap();
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}", listener.local_addr().unwrap());
            let server = std::thread::spawn(move || {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0; 4096];
                let n = stream.read(&mut buf).unwrap();
                assert!(String::from_utf8_lossy(&buf[..n])
                    .to_lowercase()
                    .contains("range: bytes=3-"));
                write!(stream, "HTTP/1.1 {status}\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            assert_eq!(
                verified(&client().unwrap(), &url, &part, 6, &digest, |_| {})
                    .await
                    .is_ok(),
                succeeds
            );
            server.join().unwrap();
            if succeeds {
                assert_eq!(fs::read(&part).unwrap(), content);
            }
        }
        fs::write(&part, b"abc").unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            for (range, response) in [
                (true, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"),
                (false, "HTTP/1.1 200 OK\r\nContent-Length: 6\r\nConnection: close\r\n\r\nabcdef"),
            ] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = [0; 4096];
                let n = stream.read(&mut buf).unwrap();
                assert_eq!(String::from_utf8_lossy(&buf[..n]).to_lowercase().contains("range: bytes="), range);
                stream.write_all(response.as_bytes()).unwrap();
            }
        });
        verified(&client().unwrap(), &url, &part, 6, &digest, |_| {})
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(fs::read(&part).unwrap(), content);
        fs::remove_dir_all(dir).unwrap();
    }
}
