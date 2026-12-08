// How two machines come to trust each other: both show the same six digits,
// and the user says yes on each.
//
// The pairing connection is encrypted but, by nature, between two machines that
// do not know each other yet, so someone on the network could sit in the middle
// with a key of their own. The six digits are there to catch that. They are
// computed from both certificates and from a random number each side picked,
// and the order of the exchange is what makes six digits enough:
//
//   1. the caller says its name;
//   2. the listener sends a commitment to its random number, not the number;
//   3. the caller sends its random number;
//   4. the listener reveals its own, and the caller checks the commitment.
//
// Whoever sits in the middle has to commit toward the caller before seeing the
// caller's number, and answer the listener before seeing the listener's. They
// cannot steer either side's digits and get one chance in a million that the
// two screens match. Without the commitment they could try keys offline until
// the digits agreed.
//
// Pairing grants nothing: it only adds the machine to the trust list. Nothing
// is added until the user has said yes here and the other machine reported a
// yes there.

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use ring::rand::SecureRandom;

use crate::identity::{Fingerprint, Identity, Peer, Permissions};
use crate::proto::{clean_name, MAX_NAME};
use crate::transport::{self, ALPN_PAIR};
use crate::Error;

/// How long each step of the exchange may take. One second under test, so the
/// test of a caller that goes silent does not take ten.
const STEP: Duration = Duration::from_secs(if cfg!(test) { 1 } else { 10 });
/// How long the user has to compare the digits and answer.
pub const ANSWER_TIMEOUT: Duration = Duration::from_secs(120);

const NAME: u8 = 1;
const COMMIT: u8 = 2;
const CALLER_NUMBER: u8 = 3;
const LISTENER_NUMBER: u8 = 4;
const ANSWER: u8 = 5;

/// What the listener sends first: a hash that pins its random number without
/// giving it away.
fn commitment(number: &[u8; 32]) -> [u8; 32] {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    ctx.update(b"ciel-link pairing commitment v1");
    ctx.update(number);
    let mut out = [0u8; 32];
    out.copy_from_slice(ctx.finish().as_ref());
    out
}

/// The six digits, from what each side saw of the handshake and both numbers.
fn code(listener: &Fingerprint, caller: &Fingerprint, listener_number: &[u8; 32], caller_number: &[u8; 32]) -> u32 {
    let mut ctx = ring::digest::Context::new(&ring::digest::SHA256);
    ctx.update(b"ciel-link pairing code v1");
    ctx.update(listener.as_bytes());
    ctx.update(caller.as_bytes());
    ctx.update(listener_number);
    ctx.update(caller_number);
    let hash = ctx.finish();
    let h = hash.as_ref();
    // 64 bits reduced to a million values: the bias is far below one in a billion.
    (u64::from_be_bytes([h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]]) % 1_000_000) as u32
}

fn random_number() -> Result<[u8; 32], Error> {
    let mut out = [0u8; 32];
    ring::rand::SystemRandom::new().fill(&mut out).map_err(|_| Error::Protocol("no random numbers on this machine"))?;
    Ok(out)
}

async fn read(recv: &mut quinn::RecvStream, buf: &mut [u8], within: Duration) -> Result<(), Error> {
    tokio::time::timeout(within, recv.read_exact(buf)).await.map_err(|_| Error::Timeout)?.map_err(|e| Error::Closed(e.to_string()))
}

async fn write(send: &mut quinn::SendStream, bytes: &[u8]) -> Result<(), Error> {
    tokio::time::timeout(STEP, send.write_all(bytes)).await.map_err(|_| Error::Timeout)?.map_err(|e| Error::Closed(e.to_string()))
}

async fn expect(recv: &mut quinn::RecvStream, step: u8, within: Duration) -> Result<(), Error> {
    let mut got = [0u8; 1];
    read(recv, &mut got, within).await?;
    if got[0] == step {
        Ok(())
    } else {
        Err(Error::Protocol("a pairing step out of order"))
    }
}

async fn read_number(recv: &mut quinn::RecvStream) -> Result<[u8; 32], Error> {
    let mut out = [0u8; 32];
    read(recv, &mut out, STEP).await?;
    Ok(out)
}

async fn read_name(recv: &mut quinn::RecvStream) -> Result<String, Error> {
    let mut len = [0u8; 1];
    read(recv, &mut len, STEP).await?;
    if len[0] as usize > MAX_NAME {
        return Err(Error::Protocol("a name longer than allowed"));
    }
    let mut bytes = vec![0u8; len[0] as usize];
    read(recv, &mut bytes, STEP).await?;
    Ok(clean_name(std::str::from_utf8(&bytes).map_err(|_| Error::Protocol("a name that is not text"))?))
}

fn push_name(out: &mut Vec<u8>, name: &str) {
    let name = clean_name(name);
    out.push(name.len() as u8);
    out.extend_from_slice(name.as_bytes());
}

#[derive(Clone, Copy, PartialEq)]
enum Role {
    Listener,
    Caller,
}

/// A pairing waiting for the user: the digits to show, and the machine that
/// would be trusted.
pub struct Offer {
    /// 0 to 999 999. Both screens show the same when nobody is in the middle.
    pub code: u32,
    /// What the other machine calls itself. A label, nothing more.
    pub peer_name: String,
    /// The key the other end proved it holds during the handshake.
    pub peer: Fingerprint,
    role: Role,
    conn: quinn::Connection,
    send: quinn::SendStream,
    recv: quinn::RecvStream,
    /// The listener's socket, which this pairing is the last user of.
    socket: Option<quinn::Endpoint>,
}

/// An offer that goes away, answered or not, ends the pairing on the network
/// too: the other machine sees it at once, and the listener's port comes back.
/// Left to itself the socket would stay open for as long as the connection
/// lingered, taking calls nobody answers.
impl Drop for Offer {
    fn drop(&mut self) {
        self.conn.close(0u32.into(), b"pairing over");
        if let Some(socket) = &self.socket {
            socket.close(0u32.into(), b"pairing over");
        }
    }
}

impl Offer {
    /// Where the other machine is on the network, as this one saw it.
    pub fn remote_address(&self) -> SocketAddr {
        self.conn.remote_address()
    }

    /// The digits as the user reads them: "042 917".
    pub fn code_text(&self) -> String {
        format!("{:03} {:03}", self.code / 1000, self.code % 1000)
    }

    /// The user's answer. Returns the machine to add to the trust list only if
    /// both users said yes; it comes with no permission.
    pub async fn answer(mut self, accept: bool) -> Result<Peer, Error> {
        write(&mut self.send, &[ANSWER, accept as u8]).await?;
        let _ = self.send.finish();
        let theirs = if accept {
            let mut theirs = [0u8; 1];
            match expect(&mut self.recv, ANSWER, ANSWER_TIMEOUT).await {
                Ok(()) => read(&mut self.recv, &mut theirs, STEP).await.map(|()| theirs[0] == 1),
                Err(e) => Err(e),
            }
        } else {
            Ok(false)
        };
        // Let our answer reach the other machine before the connection goes.
        let _ = tokio::time::timeout(Duration::from_secs(3), self.send.stopped()).await;
        match self.role {
            Role::Caller => self.conn.close(0u32.into(), b"pairing over"),
            Role::Listener => {
                let _ = tokio::time::timeout(Duration::from_secs(3), self.conn.closed()).await;
            }
        }
        match theirs {
            Ok(true) => Ok(Peer { fingerprint: self.peer, name: std::mem::take(&mut self.peer_name), permissions: Permissions::NONE }),
            Ok(false) => Err(Error::Rejected),
            Err(e) => Err(e),
        }
    }
}

/// The socket `listener` opens, for a program that holds one without naming
/// the network library.
pub type Socket = quinn::Endpoint;

/// Opens the socket a machine listens on while its pairing screen is open. Any
/// key gets through the handshake here, which is why this is not the link's
/// socket and speaks another protocol. It serves one `receive`, which closes it.
pub fn listener(identity: &Identity, addr: SocketAddr) -> Result<Socket, Error> {
    Ok(quinn::Endpoint::server(transport::server_config(identity, ALPN_PAIR, Arc::new(|_| true))?, addr)?)
}

/// Closes the listener's socket unless an offer took it over: when the wait
/// fails, and when it is dropped half way.
struct Closing<'a> {
    socket: &'a quinn::Endpoint,
    kept: bool,
}

impl Drop for Closing<'_> {
    fn drop(&mut self) {
        if !self.kept {
            self.socket.close(0u32.into(), b"pairing over");
        }
    }
}

/// Waits for one machine to call and runs the exchange up to the digits. The
/// socket is closed when this ends without an offer, whether it failed or was
/// dropped; with an offer, it closes when the offer goes.
pub async fn receive(endpoint: &quinn::Endpoint, identity: &Identity, my_name: &str) -> Result<Offer, Error> {
    let mut closing = Closing { socket: endpoint, kept: false };
    let offer = exchange(endpoint, identity, my_name).await?;
    closing.kept = true;
    Ok(offer)
}

async fn exchange(endpoint: &quinn::Endpoint, identity: &Identity, my_name: &str) -> Result<Offer, Error> {
    let incoming = transport::accept(endpoint, false).await.ok_or_else(|| Error::Closed("the pairing socket was closed".into()))?;
    let (conn, peer) = transport::handshake(incoming).await?;
    let (mut send, mut recv) = tokio::time::timeout(STEP, conn.accept_bi()).await.map_err(|_| Error::Timeout)?.map_err(|e| Error::Closed(e.to_string()))?;

    expect(&mut recv, NAME, STEP).await?;
    let peer_name = read_name(&mut recv).await?;

    let mine = random_number()?;
    let mut frame = vec![COMMIT];
    frame.extend_from_slice(&commitment(&mine));
    push_name(&mut frame, my_name);
    write(&mut send, &frame).await?;

    expect(&mut recv, CALLER_NUMBER, STEP).await?;
    let theirs = read_number(&mut recv).await?;

    let mut frame = vec![LISTENER_NUMBER];
    frame.extend_from_slice(&mine);
    write(&mut send, &frame).await?;

    Ok(Offer { code: code(&identity.fingerprint(), &peer, &mine, &theirs), peer_name, peer, role: Role::Listener, conn, send, recv, socket: Some(endpoint.clone()) })
}

/// Calls a machine whose pairing screen is open and runs the exchange up to
/// the digits.
pub async fn call(identity: &Identity, addr: SocketAddr, my_name: &str) -> Result<Offer, Error> {
    let conn = transport::dial(identity, addr, ALPN_PAIR, Arc::new(|_| true)).await?;
    let peer = transport::peer_fingerprint(&conn).ok_or(Error::Protocol("the other machine showed no certificate"))?;
    let (mut send, mut recv) = tokio::time::timeout(STEP, conn.open_bi()).await.map_err(|_| Error::Timeout)?.map_err(|e| Error::Closed(e.to_string()))?;

    let mut frame = vec![NAME];
    push_name(&mut frame, my_name);
    write(&mut send, &frame).await?;

    expect(&mut recv, COMMIT, STEP).await?;
    let promised = read_number(&mut recv).await?;
    let peer_name = read_name(&mut recv).await?;

    let mine = random_number()?;
    let mut frame = vec![CALLER_NUMBER];
    frame.extend_from_slice(&mine);
    write(&mut send, &frame).await?;

    expect(&mut recv, LISTENER_NUMBER, STEP).await?;
    let theirs = read_number(&mut recv).await?;
    if commitment(&theirs) != promised {
        conn.close(1u32.into(), b"commitment broken");
        return Err(Error::Protocol("the other machine changed its number after seeing ours"));
    }

    Ok(Offer { code: code(&peer, &identity.fingerprint(), &theirs, &mine), peer_name, peer, role: Role::Caller, conn, send, recv, socket: None })
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn offers(a: &Identity, b: &Identity) -> (Offer, Offer) {
        let endpoint = listener(a, "127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = endpoint.local_addr().unwrap();
        let (at_a, at_b) = tokio::join!(receive(&endpoint, a, "Bureau"), call(b, addr, "Portable"));
        (at_a.unwrap(), at_b.unwrap())
    }

    #[tokio::test]
    async fn both_screens_show_the_same_digits_and_two_yeses_pair_the_machines() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let (at_a, at_b) = offers(&a, &b).await;
        assert_eq!(at_a.code, at_b.code);
        assert!(at_a.code < 1_000_000);
        assert_eq!(at_a.code_text().len(), 7);
        assert_eq!((at_a.peer, at_a.peer_name.as_str()), (b.fingerprint(), "Portable"));
        assert_eq!((at_b.peer, at_b.peer_name.as_str()), (a.fingerprint(), "Bureau"));

        let (paired_a, paired_b) = tokio::join!(at_a.answer(true), at_b.answer(true));
        let (paired_a, paired_b) = (paired_a.unwrap(), paired_b.unwrap());
        assert_eq!(paired_a.fingerprint, b.fingerprint());
        assert_eq!(paired_b.fingerprint, a.fingerprint());
        assert_eq!(paired_a.permissions, Permissions::NONE);
        assert_eq!(paired_b.permissions, Permissions::NONE);
    }

    #[tokio::test]
    async fn one_no_pairs_nobody() {
        for (yes_a, yes_b) in [(true, false), (false, true), (false, false)] {
            let (a, b) = (Identity::generate(), Identity::generate());
            let (at_a, at_b) = offers(&a, &b).await;
            let (paired_a, paired_b) = tokio::join!(at_a.answer(yes_a), at_b.answer(yes_b));
            assert!(matches!(paired_a, Err(Error::Rejected)), "listener, {yes_a} {yes_b}: {paired_a:?}");
            assert!(matches!(paired_b, Err(Error::Rejected)), "caller, {yes_a} {yes_b}: {paired_b:?}");
        }
    }

    #[test]
    fn the_digits_depend_on_both_keys_and_both_numbers() {
        let (a, b, m) = (Identity::generate().fingerprint(), Identity::generate().fingerprint(), Identity::generate().fingerprint());
        let (x, y) = ([1u8; 32], [2u8; 32]);
        let honest = code(&a, &b, &x, &y);
        assert_eq!(honest, code(&a, &b, &x, &y));
        // Someone in the middle shows each side a key of their own: each side
        // then hashes something else. (Equal by chance once in a million; with
        // fixed numbers and fresh keys this would only fail that often.)
        let seen_by_listener = code(&a, &m, &x, &y);
        let seen_by_caller = code(&m, &b, &x, &y);
        assert!(honest != seen_by_listener || honest != seen_by_caller);
        // The roles are not interchangeable, nor are the numbers.
        assert_ne!(commitment(&x), commitment(&y));
        assert_ne!(commitment(&x), x);
    }

    /// How long until `addr` can be listened on again.
    async fn free_after(addr: SocketAddr) -> Duration {
        let since = std::time::Instant::now();
        while std::net::UdpSocket::bind(addr).is_err() {
            assert!(since.elapsed() < Duration::from_secs(10), "the pairing port never came back");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        since.elapsed()
    }

    #[tokio::test]
    async fn an_offer_left_unanswered_gives_the_port_back_and_tells_the_other_machine() {
        let (a, b) = (Identity::generate(), Identity::generate());
        let endpoint = listener(&a, "127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = endpoint.local_addr().unwrap();
        let (at_a, at_b) = tokio::join!(receive(&endpoint, &a, "Bureau"), call(&b, addr, "Portable"));
        let (at_a, at_b) = (at_a.unwrap(), at_b.unwrap());
        drop(endpoint);
        // The caller said yes and waits for the listener, whose user walks away:
        // the digits leave the screen, the offer is dropped.
        let waiting = tokio::spawn(at_b.answer(true));
        tokio::time::sleep(Duration::from_millis(100)).await;
        drop(at_a);
        let said = tokio::time::timeout(Duration::from_secs(2), waiting).await.expect("the caller was left waiting").unwrap();
        assert!(said.is_err(), "nobody said yes on the listener");
        assert!(free_after(addr).await < Duration::from_secs(2));
    }

    #[tokio::test]
    async fn a_wait_for_a_call_that_is_given_up_gives_the_port_back() {
        let a = Identity::generate();
        let endpoint = listener(&a, "127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = endpoint.local_addr().unwrap();
        let b = Identity::generate();
        // A caller that connects and says nothing, then the user cancels.
        let silent = tokio::spawn(async move { transport::dial(&b, addr, ALPN_PAIR, Arc::new(|_| true)).await });
        let gave_up = tokio::time::timeout(Duration::from_millis(300), receive(&endpoint, &a, "Bureau")).await;
        assert!(gave_up.is_err(), "nobody finished a call");
        drop(endpoint);
        assert!(free_after(addr).await < Duration::from_secs(2));
        let _ = silent.await;
    }

    #[tokio::test]
    async fn a_caller_that_stays_silent_is_dropped() {
        let a = Identity::generate();
        let endpoint = listener(&a, "127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = endpoint.local_addr().unwrap();
        let b = Identity::generate();
        let silent = tokio::spawn(async move {
            let conn = transport::dial(&b, addr, ALPN_PAIR, Arc::new(|_| true)).await;
            // Connected, and then nothing.
            tokio::time::sleep(Duration::from_secs(30)).await;
            drop(conn);
        });
        let got = receive(&endpoint, &a, "Bureau").await;
        assert!(matches!(got, Err(Error::Timeout)), "{:?}", got.err());
        silent.abort();
    }
}
