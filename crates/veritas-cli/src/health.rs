use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddr, TcpStream},
    time::Duration,
};

const TIMEOUT: Duration = Duration::from_secs(1);

pub(super) fn check(port: u16) -> Result<(), &'static str> {
    match response(port) {
        Ok(true) => Ok(()),
        _ => Err("Native service health check failed."),
    }
}

fn response(port: u16) -> std::io::Result<bool> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut client = TcpStream::connect_timeout(&address, TIMEOUT)?;
    client.set_read_timeout(Some(TIMEOUT))?;
    client.set_write_timeout(Some(TIMEOUT))?;
    write!(
        client,
        "GET /health HTTP/1.1\r\nHost: {address}\r\nConnection: close\r\n\r\n"
    )?;
    let mut response = BufReader::new(client.take(8192));
    let mut line = String::new();
    response.read_line(&mut line)?;
    if !line.starts_with("HTTP/1.1 200 ") {
        return Ok(false);
    }
    loop {
        line.clear();
        if response.read_line(&mut line)? == 0 {
            return Ok(false);
        }
        if line == "\r\n" {
            break;
        }
    }
    let body = serde_json::from_reader::<_, serde_json::Value>(response).ok();
    Ok(body
        .is_some_and(|body| body["status"] == "ok" && body["version"] == env!("CARGO_PKG_VERSION")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn health_requires_a_matching_service_response() {
        for (status, body, healthy) in [
            (
                "200 OK",
                concat!(
                    r#"{"status":"ok","version":""#,
                    env!("CARGO_PKG_VERSION"),
                    r#""}"#
                ),
                true,
            ),
            ("200 OK", r#"{"status":"ok","version":"1.0.0"}"#, false),
            (
                "503 Service Unavailable",
                r#"{"status":"unavailable"}"#,
                false,
            ),
        ] {
            let listener = std::net::TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            let worker = std::thread::spawn(move || {
                let (mut client, _) = listener.accept().unwrap();
                let mut request = String::new();
                let mut buffered = BufReader::new(&mut client);
                loop {
                    let read = buffered.read_line(&mut request).unwrap();
                    assert_ne!(read, 0);
                    if request.ends_with("\r\n\r\n") {
                        break;
                    }
                }
                assert!(request.starts_with("GET /health HTTP/1.1\r\n"));
                // Send one piece. The client can hang up after the status line.
                let reply = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n{body}",
                    body.len()
                );
                client.write_all(reply.as_bytes()).unwrap();
            });
            assert_eq!(check(port).is_ok(), healthy);
            worker.join().unwrap();
        }
    }
}
