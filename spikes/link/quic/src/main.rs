// Spike for Ciel Link: one QUIC connection between two machines, where each
// proves it holds its own key and accepts only the key it was told to expect.
//
//   link-quic-spike selftest
//       Everything on this machine: a trusted peer gets through, an unknown key
//       and a wrong server key are refused, then a stream and 200 datagrams go
//       round.
//
//   link-quic-spike id
//       Makes this machine's key if it has none and prints its fingerprint.
//   link-quic-spike listen  <port> --trust <fingerprint of the other machine>
//   link-quic-spike connect <host:port> --pin <fingerprint of the listener>
//       The same exchange between two real machines.
//
// A spike, not the product: the key is kept in ./link-spike-identity (the real
// engine keeps it in the keychain), and the fingerprint is the SHA-256 of the
// whole self-signed certificate.

use std::net::SocketAddr;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, SignatureScheme};

const ALPN: &[u8] = b"ciel-link/spike";
const SERVER_NAME: &str = "ciel-link";
const IDENTITY_DIR: &str = "link-spike-identity";
const DATAGRAMS: u32 = 200;

// ── Identity ──────────────────────────────────────────────────────────────────

struct Identity {
    cert: Vec<u8>,
    key: Vec<u8>,
}

impl Identity {
    fn generate() -> Self {
        let made = rcgen::generate_simple_self_signed(vec![SERVER_NAME.to_string()]).expect("a self-signed certificate");
        Identity { cert: made.cert.der().to_vec(), key: made.signing_key.serialize_der() }
    }

    /// The key in ./link-spike-identity, made on first use.
    fn load_or_create() -> Self {
        let dir = Path::new(IDENTITY_DIR);
        let (cert, key) = (dir.join("cert.der"), dir.join("key.der"));
        if let (Ok(cert), Ok(key)) = (std::fs::read(&cert), std::fs::read(&key)) {
            return Identity { cert, key };
        }
        let id = Identity::generate();
        std::fs::create_dir_all(dir).expect("the identity folder");
        std::fs::write(&cert, &id.cert).expect("cert.der");
        std::fs::write(&key, &id.key).expect("key.der");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&key, std::fs::Permissions::from_mode(0o600));
        }
        id
    }

    fn fingerprint(&self) -> String {
        fingerprint(&self.cert)
    }

    fn chain(&self) -> Vec<CertificateDer<'static>> {
        vec![CertificateDer::from(self.cert.clone())]
    }

    fn private_key(&self) -> PrivateKeyDer<'static> {
        PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(self.key.clone()))
    }
}

fn fingerprint(cert: &[u8]) -> String {
    ring::digest::digest(&ring::digest::SHA256, cert).as_ref().iter().map(|b| format!("{b:02x}")).collect()
}

// ── Trust: a peer is its fingerprint, nothing else ────────────────────────────

/// Accepts a certificate only if its fingerprint is on the list. No authority,
/// no name, no date: the handshake signature proves the peer holds the key.
#[derive(Debug)]
struct Pinned {
    allowed: Vec<String>,
    provider: Arc<CryptoProvider>,
}

impl Pinned {
    fn new(allowed: Vec<String>) -> Arc<Self> {
        Arc::new(Pinned { allowed, provider: provider() })
    }

    fn check(&self, cert: &CertificateDer<'_>) -> Result<(), rustls::Error> {
        let got = fingerprint(cert.as_ref());
        if self.allowed.iter().any(|a| a.eq_ignore_ascii_case(&got)) {
            Ok(())
        } else {
            Err(rustls::Error::General("this key is not on the trust list".into()))
        }
    }
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _intermediates: &[CertificateDer<'_>],
        _server_name: &ServerName<'_>,
        _ocsp_response: &[u8],
        _now: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        self.check(end_entity)?;
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

impl ClientCertVerifier for Pinned {
    fn root_hint_subjects(&self) -> &[DistinguishedName] {
        &[]
    }

    fn verify_client_cert(&self, end_entity: &CertificateDer<'_>, _intermediates: &[CertificateDer<'_>], _now: UnixTime) -> Result<ClientCertVerified, rustls::Error> {
        self.check(end_entity)?;
        Ok(ClientCertVerified::assertion())
    }

    fn verify_tls12_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls12_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn verify_tls13_signature(&self, message: &[u8], cert: &CertificateDer<'_>, dss: &DigitallySignedStruct) -> Result<HandshakeSignatureValid, rustls::Error> {
        verify_tls13_signature(message, cert, dss, &self.provider.signature_verification_algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider.signature_verification_algorithms.supported_schemes()
    }
}

// ── Configuration ─────────────────────────────────────────────────────────────

fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn transport() -> Arc<quinn::TransportConfig> {
    let mut t = quinn::TransportConfig::default();
    t.keep_alive_interval(Some(Duration::from_secs(10)));
    t.max_idle_timeout(Some(Duration::from_secs(30).try_into().expect("an idle timeout")));
    Arc::new(t)
}

/// A listener that lets in only the machines whose fingerprints are in `trusted`.
fn server_config(me: &Identity, trusted: Vec<String>) -> quinn::ServerConfig {
    let mut tls = rustls::ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("TLS 1.3")
        .with_client_cert_verifier(Pinned::new(trusted))
        .with_single_cert(me.chain(), me.private_key())
        .expect("this machine's certificate");
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let mut cfg = quinn::ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(tls).expect("a QUIC server configuration")));
    cfg.transport_config(transport());
    cfg
}

/// A caller that goes on only if the listener's fingerprint is `expected`.
fn client_config(me: &Identity, expected: String) -> quinn::ClientConfig {
    let mut tls = rustls::ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .expect("TLS 1.3")
        .dangerous()
        .with_custom_certificate_verifier(Pinned::new(vec![expected]))
        .with_client_auth_cert(me.chain(), me.private_key())
        .expect("this machine's certificate");
    tls.alpn_protocols = vec![ALPN.to_vec()];
    let mut cfg = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(tls).expect("a QUIC client configuration")));
    cfg.transport_config(transport());
    cfg
}

// ── The exchange ──────────────────────────────────────────────────────────────

/// Serves every peer the handshake lets in: streams and datagrams are sent back
/// as they came. `accepted` counts the peers that got through.
async fn serve(endpoint: quinn::Endpoint, accepted: Arc<AtomicUsize>, verbose: bool) {
    while let Some(incoming) = endpoint.accept().await {
        let accepted = accepted.clone();
        tokio::spawn(async move {
            let from = incoming.remote_address();
            let conn = match incoming.await {
                Ok(conn) => conn,
                Err(e) => {
                    if verbose {
                        println!("refused {from}: {e}");
                    }
                    return;
                }
            };
            accepted.fetch_add(1, Ordering::SeqCst);
            if verbose {
                println!("accepted {from}");
            }
            let datagrams = conn.clone();
            tokio::spawn(async move {
                while let Ok(d) = datagrams.read_datagram().await {
                    let _ = datagrams.send_datagram(d);
                }
            });
            while let Ok((mut send, mut recv)) = conn.accept_bi().await {
                tokio::spawn(async move {
                    if let Ok(bytes) = recv.read_to_end(64 * 1024).await {
                        let _ = send.write_all(&bytes).await;
                        let _ = send.finish();
                    }
                });
            }
            if verbose {
                println!("closed {from}");
            }
        });
    }
}

struct Report {
    stream_ms: f64,
    datagrams_back: usize,
    median_ms: f64,
    worst_ms: f64,
}

/// One message on a reliable stream, then numbered datagrams a millisecond apart.
async fn exercise(conn: &quinn::Connection) -> Result<Report, String> {
    let message = b"hello from the other machine";
    let started = Instant::now();
    let (mut send, mut recv) = conn.open_bi().await.map_err(|e| format!("opening a stream: {e}"))?;
    send.write_all(message).await.map_err(|e| format!("writing: {e}"))?;
    send.finish().map_err(|e| format!("finishing: {e}"))?;
    let back = recv.read_to_end(64 * 1024).await.map_err(|e| format!("reading: {e}"))?;
    if back != message {
        return Err("the stream did not bring back what was sent".into());
    }
    let stream_ms = started.elapsed().as_secs_f64() * 1000.0;

    let reader = conn.clone();
    let collect = tokio::spawn(async move {
        let mut seen = Vec::new();
        while let Ok(Ok(d)) = tokio::time::timeout(Duration::from_millis(500), reader.read_datagram()).await {
            if d.len() >= 4 {
                seen.push((u32::from_le_bytes([d[0], d[1], d[2], d[3]]), Instant::now()));
            }
        }
        seen
    });
    let mut sent = Vec::with_capacity(DATAGRAMS as usize);
    for seq in 0..DATAGRAMS {
        sent.push(Instant::now());
        // 16 bytes: about what a pointer movement will weigh.
        let mut body = [0u8; 16];
        body[..4].copy_from_slice(&seq.to_le_bytes());
        conn.send_datagram(Bytes::copy_from_slice(&body)).map_err(|e| format!("sending a datagram: {e}"))?;
        tokio::time::sleep(Duration::from_millis(1)).await;
    }
    let seen = collect.await.map_err(|e| e.to_string())?;
    let mut trips: Vec<f64> = seen
        .iter()
        .filter_map(|(seq, at)| sent.get(*seq as usize).map(|s| at.duration_since(*s).as_secs_f64() * 1000.0))
        .collect();
    trips.sort_by(|a, b| a.total_cmp(b));
    Ok(Report {
        stream_ms,
        datagrams_back: trips.len(),
        median_ms: trips.get(trips.len() / 2).copied().unwrap_or(f64::NAN),
        worst_ms: trips.last().copied().unwrap_or(f64::NAN),
    })
}

fn print(report: &Report) {
    println!("  stream round trip      {:.2} ms (includes opening the stream)", report.stream_ms);
    println!("  datagrams back         {} of {DATAGRAMS}", report.datagrams_back);
    println!("  datagram round trip    median {:.2} ms, worst {:.2} ms", report.median_ms, report.worst_ms);
}

async fn dial(me: &Identity, addr: SocketAddr, expected: String) -> Result<quinn::Connection, String> {
    let bind: SocketAddr = if addr.is_ipv6() { "[::]:0" } else { "0.0.0.0:0" }.parse().unwrap();
    let endpoint = quinn::Endpoint::client(bind).map_err(|e| format!("opening a socket: {e}"))?;
    let connecting = endpoint.connect_with(client_config(me, expected), addr, SERVER_NAME).map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(5), connecting).await.map_err(|_| "no answer in 5 seconds".to_string())?.map_err(|e| e.to_string())
}

// ── Commands ──────────────────────────────────────────────────────────────────

async fn selftest() -> bool {
    let (a, b, stranger) = (Identity::generate(), Identity::generate(), Identity::generate());
    let endpoint = quinn::Endpoint::server(server_config(&a, vec![b.fingerprint()]), "127.0.0.1:0".parse().unwrap()).expect("a listening socket");
    let addr = endpoint.local_addr().unwrap();
    let accepted = Arc::new(AtomicUsize::new(0));
    tokio::spawn(serve(endpoint, accepted.clone(), false));
    let mut ok = true;
    let mut check = |name: &str, passed: bool, detail: String| {
        println!("{} {name}{}", if passed { "PASS" } else { "FAIL" }, if detail.is_empty() { String::new() } else { format!(" ({detail})") });
        ok &= passed;
    };

    // 1. The trusted machine, expecting the right listener.
    let started = Instant::now();
    match dial(&b, addr, a.fingerprint()).await {
        Ok(conn) => {
            let handshake = started.elapsed().as_secs_f64() * 1000.0;
            match exercise(&conn).await {
                Ok(report) => {
                    check("a trusted machine connects", accepted.load(Ordering::SeqCst) == 1, format!("handshake {handshake:.1} ms"));
                    check("a stream brings back what was sent", true, String::new());
                    check("datagrams come back", report.datagrams_back as u32 >= DATAGRAMS * 9 / 10, String::new());
                    print(&report);
                }
                Err(e) => check("a trusted machine connects", false, e),
            }
            conn.close(0u32.into(), b"done");
        }
        Err(e) => check("a trusted machine connects", false, e),
    }

    // 2. A key the listener was never told about. The caller's side of a TLS 1.3
    //    handshake can finish before the listener has judged its certificate, so
    //    what counts is that nothing is served and the listener let nobody in.
    let before = accepted.load(Ordering::SeqCst);
    let served = match dial(&stranger, addr, a.fingerprint()).await {
        Ok(conn) => exercise(&conn).await.is_ok(),
        Err(_) => false,
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    check("an unknown key is refused by the listener", !served && accepted.load(Ordering::SeqCst) == before, String::new());

    // 3. The trusted machine, but the listener is not who it expected.
    let wrong = dial(&b, addr, stranger.fingerprint()).await;
    check("a listener with the wrong key is refused by the caller", wrong.is_err(), wrong.err().unwrap_or_default());

    ok
}

fn flag(args: &[String], name: &str) -> Option<String> {
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1)).cloned()
}

fn usage() -> ! {
    eprintln!("usage:\n  link-quic-spike selftest\n  link-quic-spike id\n  link-quic-spike listen <port> --trust <fingerprint>\n  link-quic-spike connect <host:port> --pin <fingerprint>");
    std::process::exit(2);
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("selftest") => {
            if !selftest().await {
                std::process::exit(1);
            }
        }
        Some("id") => println!("{}", Identity::load_or_create().fingerprint()),
        Some("listen") => {
            let port: u16 = args.get(1).and_then(|p| p.parse().ok()).unwrap_or_else(|| usage());
            let trust = flag(&args, "--trust").unwrap_or_else(|| usage());
            let me = Identity::load_or_create();
            let endpoint = quinn::Endpoint::server(server_config(&me, vec![trust]), SocketAddr::from(([0, 0, 0, 0], port))).expect("a listening socket");
            println!("this machine: {}\nlistening on UDP {port}; Ctrl+C to stop", me.fingerprint());
            serve(endpoint, Arc::new(AtomicUsize::new(0)), true).await;
        }
        Some("connect") => {
            let target = args.get(1).cloned().unwrap_or_else(|| usage());
            let pin = flag(&args, "--pin").unwrap_or_else(|| usage());
            let addr = match tokio::net::lookup_host(&target).await.ok().and_then(|mut found| found.next()) {
                Some(addr) => addr,
                None => {
                    eprintln!("no address for {target}");
                    std::process::exit(1);
                }
            };
            let me = Identity::load_or_create();
            println!("this machine: {}", me.fingerprint());
            let started = Instant::now();
            let conn = match dial(&me, addr, pin).await {
                Ok(conn) => conn,
                Err(e) => {
                    eprintln!("FAIL connecting to {addr}: {e}");
                    std::process::exit(1);
                }
            };
            println!("PASS connected to {addr} (handshake {:.1} ms)", started.elapsed().as_secs_f64() * 1000.0);
            match exercise(&conn).await {
                Ok(report) => print(&report),
                Err(e) => {
                    eprintln!("FAIL {e} (if the handshake passed, the listener does not trust this machine's fingerprint)");
                    std::process::exit(1);
                }
            }
            conn.close(0u32.into(), b"done");
        }
        _ => usage(),
    }
}
