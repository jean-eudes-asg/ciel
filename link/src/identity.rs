// Who a machine is, and which machines this one trusts.
//
// A machine is its key. Its fingerprint, the SHA-256 of the self-signed
// certificate made with that key, is the only thing another machine trusts: a
// name or an address is a label the user reads, never a credential.
//
// This file holds bytes and decides nothing about where they live. The app
// keeps the private key in the keychain; the trust list is public fingerprints
// and may sit in a settings file.

use std::fmt;
use std::str::FromStr;

use crate::proto::{clean_name, MAX_NAME};

/// The SHA-256 of a machine's certificate.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Fingerprint([u8; 32]);

impl Fingerprint {
    pub fn of(certificate_der: &[u8]) -> Self {
        let mut out = [0u8; 32];
        out.copy_from_slice(ring::digest::digest(&ring::digest::SHA256, certificate_der).as_ref());
        Fingerprint(out)
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.0
    }
}

impl fmt::Display for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.0.iter().try_for_each(|b| write!(f, "{b:02x}"))
    }
}

impl fmt::Debug for Fingerprint {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Fingerprint({self})")
    }
}

impl FromStr for Fingerprint {
    type Err = ();

    fn from_str(s: &str) -> Result<Self, ()> {
        let s = s.trim().as_bytes();
        if s.len() != 64 {
            return Err(());
        }
        let digit = |c: u8| (c as char).to_digit(16).map(|d| d as u8).ok_or(());
        let mut out = [0u8; 32];
        for (i, pair) in s.as_chunks::<2>().0.iter().enumerate() {
            out[i] = digit(pair[0])? << 4 | digit(pair[1])?;
        }
        Ok(Fingerprint(out))
    }
}

/// This machine's key and the certificate made with it.
pub struct Identity {
    certificate: Vec<u8>,
    private_key: Vec<u8>,
}

impl Identity {
    /// A new key. Called once, the first time Link is turned on.
    pub fn generate() -> Self {
        let made = rcgen::generate_simple_self_signed(vec![crate::transport::SERVER_NAME.to_string()]).expect("a self-signed certificate");
        Identity { certificate: made.cert.der().to_vec(), private_key: made.signing_key.serialize_der() }
    }

    /// The key as it was stored: the certificate and the PKCS#8 private key.
    pub fn from_der(certificate: Vec<u8>, private_key: Vec<u8>) -> Self {
        Identity { certificate, private_key }
    }

    pub fn certificate_der(&self) -> &[u8] {
        &self.certificate
    }

    /// The secret half. It goes to the keychain and nowhere else.
    pub fn private_key_der(&self) -> &[u8] {
        &self.private_key
    }

    pub fn fingerprint(&self) -> Fingerprint {
        Fingerprint::of(&self.certificate)
    }
}

/// Never prints the key.
impl fmt::Debug for Identity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Identity({})", self.fingerprint())
    }
}

/// What a paired machine may do here. Each is granted by the user's click, per
/// machine, and none comes with pairing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Permissions(pub u8);

impl Permissions {
    pub const NONE: Permissions = Permissions(0);
    /// Send keys and pointer here: full use of this session.
    pub const CONTROL: Permissions = Permissions(1);
    /// Read what is copied here and set the clipboard here.
    pub const CLIPBOARD: Permissions = Permissions(1 << 1);
    /// Put files in this machine's Shelf.
    pub const FILES: Permissions = Permissions(1 << 2);
    /// Receive this machine's microphone.
    pub const MICROPHONE: Permissions = Permissions(1 << 3);
    /// Watch this machine's screen.
    pub const SCREEN: Permissions = Permissions(1 << 4);

    const ALL: u8 = 0b1_1111;

    pub fn has(self, other: Permissions) -> bool {
        other.0 != 0 && self.0 & other.0 == other.0
    }

    pub fn with(self, other: Permissions) -> Permissions {
        Permissions((self.0 | other.0) & Self::ALL)
    }

    pub fn without(self, other: Permissions) -> Permissions {
        Permissions(self.0 & !other.0)
    }
}

/// A machine the user paired.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Peer {
    pub fingerprint: Fingerprint,
    /// What the user reads. Says nothing about who the machine is.
    pub name: String,
    pub permissions: Permissions,
}

/// The machines this one trusts. A machine that is not here does not get past
/// the handshake.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TrustList {
    peers: Vec<Peer>,
}

impl TrustList {
    pub fn peers(&self) -> &[Peer] {
        &self.peers
    }

    pub fn get(&self, fingerprint: &Fingerprint) -> Option<&Peer> {
        self.peers.iter().find(|p| p.fingerprint == *fingerprint)
    }

    pub fn trusts(&self, fingerprint: &Fingerprint) -> bool {
        self.get(fingerprint).is_some()
    }

    /// May this machine do that here? No for a machine that is not paired.
    pub fn allows(&self, fingerprint: &Fingerprint, permission: Permissions) -> bool {
        self.get(fingerprint).is_some_and(|p| p.permissions.has(permission))
    }

    /// Adds a machine, or renames one already there. Pairing again never widens
    /// what a machine may do: its permissions stay as the user left them.
    pub fn pair(&mut self, fingerprint: Fingerprint, name: &str) {
        let name = clean_name(name);
        match self.peers.iter_mut().find(|p| p.fingerprint == fingerprint) {
            Some(peer) => peer.name = name,
            None => self.peers.push(Peer { fingerprint, name, permissions: Permissions::NONE }),
        }
    }

    /// Sets what a paired machine may do. False if it is not paired.
    pub fn set_permissions(&mut self, fingerprint: &Fingerprint, permissions: Permissions) -> bool {
        match self.peers.iter_mut().find(|p| p.fingerprint == *fingerprint) {
            Some(peer) => {
                peer.permissions = Permissions::NONE.with(permissions);
                true
            }
            None => false,
        }
    }

    /// Forgets a machine. True if it was there.
    pub fn unpair(&mut self, fingerprint: &Fingerprint) -> bool {
        let before = self.peers.len();
        self.peers.retain(|p| p.fingerprint != *fingerprint);
        self.peers.len() != before
    }

    /// One machine per line: fingerprint, permissions as a number, name.
    pub fn to_text(&self) -> String {
        self.peers.iter().map(|p| format!("{} {} {}\n", p.fingerprint, p.permissions.0, p.name)).collect()
    }

    /// Reads `to_text`'s format. A line that does not parse trusts nobody: it
    /// is left out, and so is a second line for the same machine.
    pub fn from_text(text: &str) -> Self {
        let mut list = TrustList::default();
        for line in text.lines() {
            let mut parts = line.splitn(3, ' ');
            let (Some(fp), Some(perms)) = (parts.next(), parts.next()) else { continue };
            let (Ok(fingerprint), Ok(perms)) = (fp.parse::<Fingerprint>(), perms.parse::<u8>()) else { continue };
            if list.trusts(&fingerprint) {
                continue;
            }
            let name = clean_name(parts.next().unwrap_or(""));
            debug_assert!(name.len() <= MAX_NAME);
            list.peers.push(Peer { fingerprint, name, permissions: Permissions::NONE.with(Permissions(perms)) });
        }
        list
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fingerprint_reads_back_from_its_text() {
        let id = Identity::generate();
        let text = id.fingerprint().to_string();
        assert_eq!(text.len(), 64);
        assert_eq!(text.parse::<Fingerprint>(), Ok(id.fingerprint()));
        assert_eq!(text.to_uppercase().parse::<Fingerprint>(), Ok(id.fingerprint()));
        for bad in ["", "abc", &text[1..], &format!("{}g", &text[1..]), &format!("{text}0")] {
            assert!(bad.parse::<Fingerprint>().is_err(), "{bad}");
        }
    }

    #[test]
    fn two_machines_never_share_a_fingerprint_and_a_stored_key_keeps_its_own() {
        let (a, b) = (Identity::generate(), Identity::generate());
        assert_ne!(a.fingerprint(), b.fingerprint());
        let again = Identity::from_der(a.certificate_der().to_vec(), a.private_key_der().to_vec());
        assert_eq!(again.fingerprint(), a.fingerprint());
        assert!(!format!("{a:?}").contains(&format!("{:02x?}", a.private_key_der())));
    }

    #[test]
    fn pairing_grants_nothing_and_pairing_again_keeps_what_was_granted() {
        let fp = Identity::generate().fingerprint();
        let mut list = TrustList::default();
        assert!(!list.allows(&fp, Permissions::CONTROL));
        list.pair(fp, "PC du salon");
        assert!(list.trusts(&fp));
        assert!(!list.allows(&fp, Permissions::CONTROL));
        assert!(list.set_permissions(&fp, Permissions::CONTROL.with(Permissions::CLIPBOARD)));
        list.pair(fp, "Salon\n");
        assert_eq!(list.peers().len(), 1);
        assert_eq!(list.get(&fp).unwrap().name, "Salon");
        assert!(list.allows(&fp, Permissions::CONTROL) && list.allows(&fp, Permissions::CLIPBOARD));
        assert!(!list.allows(&fp, Permissions::SCREEN));
        assert!(list.unpair(&fp) && !list.trusts(&fp) && !list.unpair(&fp));
        assert!(!list.set_permissions(&fp, Permissions::CONTROL));
    }

    #[test]
    fn asking_for_no_permission_is_never_a_yes() {
        let fp = Identity::generate().fingerprint();
        let mut list = TrustList::default();
        list.pair(fp, "x");
        assert!(!list.allows(&fp, Permissions::NONE));
        assert_eq!(Permissions(0xff).without(Permissions::CONTROL).0 & 1, 0);
        assert_eq!(Permissions::NONE.with(Permissions(0xff)).0, 0b1_1111);
    }

    #[test]
    fn the_list_reads_back_from_its_text_and_bad_lines_trust_nobody() {
        let (a, b) = (Identity::generate().fingerprint(), Identity::generate().fingerprint());
        let mut list = TrustList::default();
        list.pair(a, "Mac de Théo");
        list.pair(b, "");
        list.set_permissions(&a, Permissions::CONTROL.with(Permissions::SCREEN));
        assert_eq!(TrustList::from_text(&list.to_text()), list);

        let text = format!("{a} 1 first\nnot a line\n{a} 31 second for the same machine\nabcd 1 short\n{b} many x\n");
        let read = TrustList::from_text(&text);
        assert_eq!(read.peers().len(), 1);
        assert_eq!(read.get(&a).unwrap().name, "first");
        assert_eq!(read.get(&a).unwrap().permissions, Permissions::CONTROL);
    }
}
