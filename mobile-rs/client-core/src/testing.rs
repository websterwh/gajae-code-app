//! A scripted HTTP server for tests.
use std::{
    io::{Read, Write},
    net::TcpListener,
    thread,
};
use url::Url;

/// Answers one connection per scripted reply; `None` drops the connection.
pub fn serve(replies: Vec<Option<(u16, &'static str)>>) -> Url {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = Url::parse(&format!("http://{}/", listener.local_addr().unwrap())).unwrap();
    thread::spawn(move || {
        for reply in replies {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 4096];
            // The client only sends GET without a body or POST with a JSON object.
            while !(request.ends_with(b"}")
                || request.starts_with(b"GET") && request.ends_with(b"\r\n\r\n"))
            {
                let read = stream.read(&mut buffer).unwrap();
                assert!(read > 0, "request ended early");
                request.extend_from_slice(&buffer[..read]);
            }
            if let Some((status, body)) = reply {
                write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        }
    });
    url
}
