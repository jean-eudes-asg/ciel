// The connection between two machines: QUIC, TLS 1.3, and on each end a check
// that the other's key is one it was told to expect.
//
// There is no certificate authority and no name check. The handshake proves the
// peer holds the private key of the certificate it shows; the fingerprint of
// that certificate is then looked up. Anything else is refused before a single
// message is read.
//
// Lessons from the tools that came before, kept here:
// - both ends authenticate, not only the one that listens (Barrier, 2021);
// - a handshake is finished on a task of its own, with a time limit, so a peer
//   that stalls cannot hold up the machines already linked (Deskflow, 2026);
// - by default only addresses on the local network are answered at all.

use std::net::{IpAddr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use quinn::crypto::rustls::{QuicClientConfig, QuicServerConfig};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{verify_tls12_signature, verify_tls13_signature, CryptoProvider};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::server::danger::{ClientCertVerified, ClientCertVerifier};
use rustls::{DigitallySignedStruct, DistinguishedName, SignatureScheme};

use crate::identity::{Fingerprint, Identity};
use crate::Error;

/// Linked machines speak this; a pairing connection speaks the other, so one
/// can never be taken for the other.
pub const ALPN_LINK: &[u8] = b"ciel-link/1";
pub const ALPN_PAIR: &[u8] = b"ciel-link-pair/1";

/// The name in every certificate. It identifies nothing: the fingerprint does.
pub(crate) const SERVER_NAME: &str = "ciel-link";

/// How long a handshake may take before it is dropped.
pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);

/// Is this fingerprint one to accept? Asked during every handshake, so a
/// machine unpaired a moment ago is refused the next time it connects.
pub type TrustCheck = Arc<dyn Fn(&Fingerprint) -> bool + Send + Sync>;

struct Verifier {
    trusted: TrustCheck,
    provider: Arc<CryptoProvider>,
}

impl std::fmt::Debug for Verifier {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Verifier")
    }
}

impl Verifier {
    fn new(trusted: TrustCheck) -> Arc<Self> {
        Arc::new(Verifier { trusted, provider: provider() })
    }

    fn check(&self, certificate: &CertificateDer<'_>) -> Result<(), rustls::Error> {
        if (self.trusted)(&Fingerprint::of(certificate.as_ref())) {
            Ok(())
        } else {
            Err(rustls::Error::General("this key is not on the trust list".into()))
        }
    }
}

impl ServerCertVerifier for Verifier {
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

impl ClientCertVerifier for Verifier {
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

/// rustls marks the ring back end deprecated because it has no post-quantum key
/// exchange. It is the back end the app already ships (tokio-rustls, reqwest);
/// moving off it is a decision for the whole app, not for this crate.
#[allow(deprecated)]
fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

fn chain(identity: &Identity) -> Vec<CertificateDer<'static>> {
    vec![CertificateDer::from(identity.certificate_der().to_vec())]
}

fn private_key(identity: &Identity) -> PrivateKeyDer<'static> {
    PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(identity.private_key_der().to_vec()))
}

fn timing() -> Arc<quinn::TransportConfig> {
    let mut t = quinn::TransportConfig::default();
    // The only thing on a timer while a link is up and nothing moves.
    t.keep_alive_interval(Some(Duration::from_secs(10)));
    t.max_idle_timeout(Some(Duration::from_secs(30).try_into().expect("an idle timeout")));
    Arc::new(t)
}

fn bad_identity(_: impl std::fmt::Display) -> Error {
    Error::Protocol("this machine's key or certificate is not usable")
}

pub(crate) fn server_config(identity: &Identity, alpn: &[u8], trusted: TrustCheck) -> Result<quinn::ServerConfig, Error> {
    let mut tls = rustls::ServerConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(bad_identity)?
        .with_client_cert_verifier(Verifier::new(trusted))
        .with_single_cert(chain(identity), private_key(identity))
        .map_err(bad_identity)?;
    tls.alpn_protocols = vec![alpn.to_vec()];
    let mut config = quinn::ServerConfig::with_crypto(Arc::new(QuicServerConfig::try_from(tls).map_err(bad_identity)?));
    config.transport_config(timing());
    Ok(config)
}

pub(crate) fn client_config(identity: &Identity, alpn: &[u8], trusted: TrustCheck) -> Result<quinn::ClientConfig, Error> {
    let mut tls = rustls::ClientConfig::builder_with_provider(provider())
        .with_protocol_versions(&[&rustls::version::TLS13])
        .map_err(bad_identity)?
        .dangerous()
        .with_custom_certificate_verifier(Verifier::new(trusted))
        .with_client_auth_cert(chain(identity), private_key(identity))
        .map_err(bad_identity)?;
    tls.alpn_protocols = vec![alpn.to_vec()];
    let mut config = quinn::ClientConfig::new(Arc::new(QuicClientConfig::try_from(tls).map_err(bad_identity)?));
    config.transport_config(timing());
    Ok(config)
}

/// Opens the socket linked machines connect to. Only a machine `trusted` says
/// yes to gets past the handshake. Must be called inside a Tokio runtime.
pub fn listener(identity: &Identity, addr: SocketAddr, trusted: TrustCheck) -> Result<quinn::Endpoint, Error> {
    Ok(quinn::Endpoint::server(server_config(identity, ALPN_LINK, trusted)?, addr)?)
}

/// The next machine knocking, before any handshake. An address outside the
/// local network is refused unless `allow_public` (a VPN's addresses are not
/// local: the user turns that on). None once the endpoint is closed.
///
/// Finish the handshake with `handshake` on a task of its own, so that a peer
/// that stalls keeps nobody else waiting.
pub async fn accept(endpoint: &quinn::Endpoint, allow_public: bool) -> Option<quinn::Incoming> {
    loop {
        let incoming = endpoint.accept().await?;
        if allow_public || is_local_network(incoming.remote_address().ip()) {
            return Some(incoming);
        }
        incoming.refuse();
    }
}

/// Finishes a handshake `accept` returned, within HANDSHAKE_TIMEOUT, and says
/// which machine it was.
pub async fn handshake(incoming: quinn::Incoming) -> Result<(quinn::Connection, Fingerprint), Error> {
    let conn = tokio::time::timeout(HANDSHAKE_TIMEOUT, async move { incoming.await })
        .await
        .map_err(|_| Error::Timeout)?
        .map_err(|e| Error::Connect(e.to_string()))?;
    let peer = peer_fingerprint(&conn).ok_or(Error::Protocol("the other machine showed no certificate"))?;
    Ok((conn, peer))
}

/// Connects to a paired machine, and goes on only if it proves it holds the key
/// with the `expected` fingerprint.
pub async fn connect(identity: &Identity, addr: SocketAddr, expected: Fingerprint) -> Result<quinn::Connection, Error> {
    dial(identity, addr, ALPN_LINK, Arc::new(move |fp| *fp == expected)).await
}

pub(crate) async fn dial(identity: &Identity, addr: SocketAddr, alpn: &[u8], trusted: TrustCheck) -> Result<quinn::Connection, Error> {
    let bind: SocketAddr = if addr.is_ipv6() { (std::net::Ipv6Addr::UNSPECIFIED, 0).into() } else { (std::net::Ipv4Addr::UNSPECIFIED, 0).into() };
    let endpoint = quinn::Endpoint::client(bind)?;
    let connecting = endpoint.connect_with(client_config(identity, alpn, trusted)?, addr, SERVER_NAME).map_err(|e| Error::Connect(e.to_string()))?;
    tokio::time::timeout(HANDSHAKE_TIMEOUT, connecting).await.map_err(|_| Error::Timeout)?.map_err(|e| Error::Connect(e.to_string()))
}

/// The fingerprint of the certificate the other end proved it holds.
pub fn peer_fingerprint(conn: &quinn::Connection) -> Option<Fingerprint> {
    let certificates = conn.peer_identity()?.downcast::<Vec<CertificateDer<'static>>>().ok()?;
    certificates.first().map(|c| Fingerprint::of(c.as_ref()))
}

/// True for this machine, private IPv4 ranges, link-local addresses and IPv6
/// unique local addresses: what a home or office network hands out.
pub fn is_local_network(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || v4.is_private() || v4.is_link_local(),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_local_network(IpAddr::V4(v4)),
            None => v6.is_loopback() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    fn only(fingerprint: Fingerprint) -> TrustCheck {
        Arc::new(move |fp| *fp == fingerprint)
    }

    /// A listener on this machine that reports how each handshake ended.
    fn serve(identity: &Identity, trusted: TrustCheck) -> (SocketAddr, mpsc::UnboundedReceiver<Result<Fingerprint, String>>) {
        let endpoint = listener(identity, "127.0.0.1:0".parse().unwrap(), trusted).unwrap();
        let addr = endpoint.local_addr().unwrap();
        let (tx, rx) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Some(incoming) = accept(&endpoint, false).await {
                let tx = tx.clone();
                tokio::spawn(async move {
                    match handshake(incoming).await {
                        Ok((conn, peer)) => {
                            let _ = tx.send(Ok(peer));
                            // Stay up until the caller hangs up.
                            conn.closed().await;
                        }
                        Err(e) => {
                            let _ = tx.send(Err(e.to_string()));
                        }
                    }
                });
            }
        });
        (addr, rx)
    }

    #[tokio::test]
    async fn two_paired_machines_connect_and_each_knows_the_other() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let (addr, mut seen) = serve(&a, only(b.fingerprint()));
        let conn = connect(&b, addr, a.fingerprint()).await.expect("the trusted machine connects");
        assert_eq!(peer_fingerprint(&conn), Some(a.fingerprint()));
        assert_eq!(seen.recv().await.unwrap(), Ok(b.fingerprint()));
        conn.close(0u32.into(), b"done");
    }

    #[tokio::test]
    async fn a_machine_that_is_not_paired_is_refused_by_the_listener() {
        let (a, b, stranger) = (Identity::generate(), Identity::generate(), Identity::generate());
        let (addr, mut seen) = serve(&a, only(b.fingerprint()));
        // The caller's side of a TLS 1.3 handshake can end before the listener
        // has judged its certificate: what counts is the listener's verdict.
        let _ = connect(&stranger, addr, a.fingerprint()).await;
        assert!(seen.recv().await.unwrap().is_err());
    }

    #[tokio::test]
    async fn a_listener_with_another_key_is_refused_by_the_caller() {
        let (a, b, other) = (Identity::generate(), Identity::generate(), Identity::generate());
        let (addr, _seen) = serve(&a, only(b.fingerprint()));
        assert!(matches!(connect(&b, addr, other.fingerprint()).await, Err(Error::Connect(_))));
    }

    #[tokio::test]
    async fn unpairing_takes_effect_at_the_next_connection() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let paired = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let (flag, b_fp) = (paired.clone(), b.fingerprint());
        let (addr, mut seen) = serve(&a, Arc::new(move |fp| *fp == b_fp && flag.load(std::sync::atomic::Ordering::SeqCst)));
        let first = connect(&b, addr, a.fingerprint()).await.unwrap();
        assert!(seen.recv().await.unwrap().is_ok());
        first.close(0u32.into(), b"done");
        paired.store(false, std::sync::atomic::Ordering::SeqCst);
        let _ = connect(&b, addr, a.fingerprint()).await;
        assert!(seen.recv().await.unwrap().is_err());
    }

    #[tokio::test]
    async fn a_pairing_connection_cannot_pass_for_a_link() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let (addr, _seen) = serve(&a, only(b.fingerprint()));
        let wrong_protocol = dial(&b, addr, ALPN_PAIR, only(a.fingerprint())).await;
        assert!(wrong_protocol.is_err());
    }

    #[test]
    fn only_local_addresses_are_answered_by_default() {
        for local in ["127.0.0.1", "192.168.1.20", "10.0.0.7", "172.16.4.4", "169.254.10.1", "::1", "fd12:3456::1", "fe80::1", "::ffff:192.168.1.20"] {
            assert!(is_local_network(local.parse().unwrap()), "{local}");
        }
        for public in ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2001:db8::1", "::ffff:8.8.8.8"] {
            assert!(!is_local_network(public.parse().unwrap()), "{public}");
        }
    }
}
