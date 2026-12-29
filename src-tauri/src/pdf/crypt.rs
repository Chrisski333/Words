// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 AUTEVICO Bureau contributors
//
// Encryption of PDF files (standard security handler, revisions 2 to 6: RC4 with 40 to 128
// bits, AES-128 and AES-256; ISO 32000-2, 7.6). Used by the reader to decrypt, by the saver to
// encrypt new objects of an encrypted file and by the writer to protect new files.

use aes::cipher::{BlockDecrypt, BlockEncrypt, KeyInit};
use md5::{Digest, Md5};
use sha2::{Sha256, Sha384, Sha512};

use super::object::Obj;

pub fn rc4(key: &[u8], data: &[u8]) -> Vec<u8> {
    if key.is_empty() {
        return data.to_vec();
    }
    let mut s: [u8; 256] = std::array::from_fn(|i| i as u8);
    let mut j: u8 = 0;
    for i in 0..256 {
        j = j.wrapping_add(s[i]).wrapping_add(key[i % key.len()]);
        s.swap(i, j as usize);
    }
    let (mut i, mut j) = (0u8, 0u8);
    data.iter()
        .map(|&b| {
            i = i.wrapping_add(1);
            j = j.wrapping_add(s[i as usize]);
            s.swap(i as usize, j as usize);
            b ^ s[s[i as usize].wrapping_add(s[j as usize]) as usize]
        })
        .collect()
}

enum Aes {
    A128(aes::Aes128),
    A192(aes::Aes192),
    A256(aes::Aes256),
}

impl Aes {
    fn new(key: &[u8]) -> Option<Aes> {
        match key.len() {
            16 => aes::Aes128::new_from_slice(key).ok().map(Aes::A128),
            24 => aes::Aes192::new_from_slice(key).ok().map(Aes::A192),
            32 => aes::Aes256::new_from_slice(key).ok().map(Aes::A256),
            _ => None,
        }
    }
    fn encrypt(&self, block: &mut [u8; 16]) {
        let b = aes::Block::from_mut_slice(block);
        match self {
            Aes::A128(c) => c.encrypt_block(b),
            Aes::A192(c) => c.encrypt_block(b),
            Aes::A256(c) => c.encrypt_block(b),
        }
    }
    fn decrypt(&self, block: &mut [u8; 16]) {
        let b = aes::Block::from_mut_slice(block);
        match self {
            Aes::A128(c) => c.decrypt_block(b),
            Aes::A192(c) => c.decrypt_block(b),
            Aes::A256(c) => c.decrypt_block(b),
        }
    }
}

/// AES in CBC mode. With iv_first the IV is the first 16 bytes; removes the padding.
pub fn aes_decrypt(key: &[u8], data: &[u8], iv_first: bool, remove_padding: bool) -> Vec<u8> {
    let Some(aes) = Aes::new(key) else { return Vec::new() };
    let mut iv = [0u8; 16];
    let mut pos = 0;
    if iv_first {
        if data.len() < 16 {
            return Vec::new();
        }
        iv.copy_from_slice(&data[..16]);
        pos = 16;
    }
    let mut out = Vec::with_capacity(data.len());
    while pos + 16 <= data.len() {
        let mut block = [0u8; 16];
        block.copy_from_slice(&data[pos..pos + 16]);
        let cipher = block;
        aes.decrypt(&mut block);
        for i in 0..16 {
            block[i] ^= iv[i];
        }
        iv = cipher;
        out.extend_from_slice(&block);
        pos += 16;
    }
    if remove_padding {
        if let Some(&pad) = out.last() {
            let pad = pad as usize;
            if (1..=16).contains(&pad) && pad <= out.len() {
                out.truncate(out.len() - pad);
            }
        }
    }
    out
}

/// AES-CBC with the given IV, which is written before the data; PKCS#5 padding if asked.
pub fn aes_encrypt(key: &[u8], iv: &[u8; 16], data: &[u8], padding: bool) -> Vec<u8> {
    let Some(aes) = Aes::new(key) else { return Vec::new() };
    let mut input = data.to_vec();
    if padding {
        let pad = 16 - input.len() % 16;
        input.extend(std::iter::repeat_n(pad as u8, pad));
    } else if !input.len().is_multiple_of(16) {
        input.extend(std::iter::repeat_n(0u8, 16 - input.len() % 16));
    }
    let mut out = iv.to_vec();
    let mut chain = *iv;
    for chunk in input.chunks(16) {
        let mut block = [0u8; 16];
        for i in 0..16 {
            block[i] = chunk[i] ^ chain[i];
        }
        aes.encrypt(&mut block);
        chain = block;
        out.extend_from_slice(&block);
    }
    out
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    if getrandom::getrandom(&mut b).is_err() {
        // Fall back to the time; only used for IVs and file identifiers.
        let t = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        for (i, x) in b.iter_mut().enumerate() {
            *x = (t >> ((i % 16) * 8)) as u8 ^ (i as u8).wrapping_mul(151);
        }
    }
    b
}

const PADDING: [u8; 32] = [
    0x28, 0xBF, 0x4E, 0x5E, 0x4E, 0x75, 0x8A, 0x41, 0x64, 0x00, 0x4E, 0x56, 0xFF, 0xFA, 0x01, 0x08, 0x2E, 0x2E, 0x00, 0xB6,
    0xD0, 0x68, 0x3E, 0x80, 0x2F, 0x0C, 0xA9, 0xFE, 0x64, 0x53, 0x69, 0x7A,
];

fn padded(password: &[u8]) -> Vec<u8> {
    let mut p = password[..password.len().min(32)].to_vec();
    p.extend_from_slice(&PADDING[..32 - p.len()]);
    p
}

pub fn md5(data: &[u8]) -> Vec<u8> {
    Md5::digest(data).to_vec()
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Method {
    None,
    Rc4,
    Aes128,
    Aes256,
}

fn method_of(filter: &Obj) -> Method {
    match filter.get("CFM").bytes() {
        b"AESV2" => Method::Aes128,
        b"AESV3" => Method::Aes256,
        b"None" => Method::None,
        _ => Method::Rc4,
    }
}

/// The decryption state of a document.
#[derive(Clone, Debug)]
pub struct SecurityHandler {
    version: i64,
    revision: i64,
    length: usize, // key length in bytes
    o: Vec<u8>,
    u: Vec<u8>,
    oe: Vec<u8>,
    ue: Vec<u8>,
    pub permissions: i32,
    pub encrypt_metadata: bool,
    file_id: Vec<u8>,
    string_method: Method,
    stream_method: Method,
    key: Vec<u8>,
    pub owner: bool,
}

impl SecurityHandler {
    /// Sets up the handler from the encryption dictionary and the first file identifier.
    pub fn new(encrypt: &Obj, file_id: &[u8]) -> Option<SecurityHandler> {
        if !encrypt.get("Filter").is_name_of("Standard") {
            return None;
        }
        let version = encrypt.get("V").as_int(0);
        let revision = encrypt.get("R").as_int(0);
        let mut h = SecurityHandler {
            version,
            revision,
            length: 5,
            o: encrypt.get("O").bytes().to_vec(),
            u: encrypt.get("U").bytes().to_vec(),
            oe: encrypt.get("OE").bytes().to_vec(),
            ue: encrypt.get("UE").bytes().to_vec(),
            permissions: encrypt.get("P").as_int(0) as i32,
            encrypt_metadata: encrypt.get("EncryptMetadata").as_bool(true),
            file_id: file_id.to_vec(),
            string_method: Method::Rc4,
            stream_method: Method::Rc4,
            key: Vec::new(),
            owner: false,
        };
        if version == 2 || version == 3 {
            h.length = (encrypt.get("Length").as_int(40) / 8) as usize;
        }
        if version == 4 || version == 5 {
            let filters = encrypt.get("CF");
            let stm = if encrypt.get("StmF").is_name() { encrypt.get("StmF").name_str() } else { "Identity" };
            let strf = if encrypt.get("StrF").is_name() { encrypt.get("StrF").name_str() } else { "Identity" };
            h.stream_method = if stm == "Identity" { Method::None } else { method_of(filters.get(stm)) };
            h.string_method = if strf == "Identity" { Method::None } else { method_of(filters.get(strf)) };
            h.length = if version == 5 { 32 } else { 16 };
            let length = filters.get(stm).get("Length");
            if version == 4 && length.is_int() {
                let bits = length.as_int(16);
                h.length = if bits > 32 { bits / 8 } else { bits } as usize;
            }
        }
        if h.length < 5 || h.length > 32 {
            h.length = if version >= 4 { 16 } else { 5 };
        }
        if !(1..=5).contains(&version) || !(2..=6).contains(&revision) {
            return None;
        }
        Some(h)
    }

    pub fn is_authenticated(&self) -> bool {
        !self.key.is_empty()
    }

    fn compute_key(&self, password: &[u8]) -> Vec<u8> {
        let mut input = padded(password);
        input.extend_from_slice(&self.o[..self.o.len().min(32)]);
        input.extend_from_slice(&self.permissions.to_le_bytes());
        input.extend_from_slice(&self.file_id);
        if self.revision >= 4 && !self.encrypt_metadata {
            input.extend_from_slice(&[0xFF; 4]);
        }
        let mut key = md5(&input);
        let n = if self.revision == 2 { 5 } else { self.length };
        if self.revision >= 3 {
            for _ in 0..50 {
                key = md5(&key[..n.min(key.len())]);
            }
        }
        key.truncate(n);
        key
    }

    fn hash_2b(&self, password: &[u8], salt: &[u8], user_key: &[u8]) -> Vec<u8> {
        let mut k = Sha256::digest([password, salt, user_key].concat()).to_vec();
        if self.revision < 6 {
            return k;
        }
        let mut round = 0;
        loop {
            let block = [password, &k, user_key].concat();
            let k1 = block.repeat(64);
            let iv: [u8; 16] = k[16..32].try_into().unwrap();
            let e = aes_encrypt(&k[..16], &iv, &k1, false)[16..].to_vec();
            let sum: u32 = e[..16].iter().map(|&b| b as u32).sum();
            k = match sum % 3 {
                0 => Sha256::digest(&e).to_vec(),
                1 => Sha384::digest(&e).to_vec(),
                _ => Sha512::digest(&e).to_vec(),
            };
            if round + 1 >= 64 && (*e.last().unwrap() as i64) <= round + 1 - 32 {
                break;
            }
            if round > 2000 {
                break;
            }
            round += 1;
        }
        k.truncate(32);
        k
    }

    fn check_user(&self, password: &[u8]) -> Option<Vec<u8>> {
        if self.revision >= 5 {
            let pw = &password[..password.len().min(127)];
            if self.u.len() < 48 {
                return None;
            }
            if self.hash_2b(pw, &self.u[32..40], &[]) != self.u[..32] {
                return None;
            }
            let intermediate = self.hash_2b(pw, &self.u[40..48], &[]);
            let mut data = vec![0u8; 16];
            data.extend_from_slice(&self.ue[..self.ue.len().min(32)]);
            let key = aes_decrypt(&intermediate, &data, true, false);
            return (key.len() == 32).then_some(key);
        }
        let k = self.compute_key(password);
        if self.revision == 2 {
            if rc4(&k, &PADDING) != self.u[..self.u.len().min(32)] {
                return None;
            }
        } else {
            let mut x = md5(&[&PADDING[..], &self.file_id].concat());
            x = rc4(&k, &x);
            for i in 1..=19u8 {
                let ki: Vec<u8> = k.iter().map(|c| c ^ i).collect();
                x = rc4(&ki, &x);
            }
            if self.u.len() < 16 || x[..16] != self.u[..16] {
                return None;
            }
        }
        Some(k)
    }

    fn check_owner(&self, password: &[u8]) -> Option<Vec<u8>> {
        if self.revision >= 5 {
            let pw = &password[..password.len().min(127)];
            if self.o.len() < 48 || self.u.len() < 48 {
                return None;
            }
            if self.hash_2b(pw, &self.o[32..40], &self.u[..48]) != self.o[..32] {
                return None;
            }
            let intermediate = self.hash_2b(pw, &self.o[40..48], &self.u[..48]);
            let mut data = vec![0u8; 16];
            data.extend_from_slice(&self.oe[..self.oe.len().min(32)]);
            let key = aes_decrypt(&intermediate, &data, true, false);
            return (key.len() == 32).then_some(key);
        }
        let mut k = md5(&padded(password));
        let n = if self.revision == 2 { 5 } else { self.length };
        if self.revision >= 3 {
            for _ in 0..50 {
                k = md5(&k[..n.min(k.len())]);
            }
        }
        k.truncate(n);
        let mut user = self.o[..self.o.len().min(32)].to_vec();
        if self.revision == 2 {
            user = rc4(&k, &user);
        } else {
            for i in (0..=19u8).rev() {
                let ki: Vec<u8> = k.iter().map(|c| c ^ i).collect();
                user = rc4(&ki, &user);
            }
        }
        self.check_user(&user)
    }

    /// Tries a password (empty for the user password of most files).
    pub fn authenticate(&mut self, password: &[u8]) -> bool {
        if let Some(key) = self.check_owner(password) {
            self.key = key;
            self.owner = true;
            return true;
        }
        if let Some(key) = self.check_user(password) {
            self.key = key;
            self.owner = false;
            return true;
        }
        false
    }

    fn object_key(&self, num: i32, gen: i32, method: Method) -> Vec<u8> {
        if method == Method::Aes256 {
            return self.key.clone();
        }
        let mut input = self.key.clone();
        input.extend_from_slice(&[num as u8, (num >> 8) as u8, (num >> 16) as u8, gen as u8, (gen >> 8) as u8]);
        if method == Method::Aes128 {
            input.extend_from_slice(b"sAlT");
        }
        let mut k = md5(&input);
        k.truncate((self.key.len() + 5).min(16));
        k
    }

    fn crypt(&self, data: &[u8], num: i32, gen: i32, method: Method, encrypt: bool) -> Vec<u8> {
        if self.key.is_empty() || method == Method::None {
            return data.to_vec();
        }
        let key = self.object_key(num, gen, method);
        if method == Method::Rc4 {
            return rc4(&key, data);
        }
        if encrypt {
            return aes_encrypt(&key, &random_bytes::<16>(), data, true);
        }
        aes_decrypt(&key, data, true, true)
    }

    pub fn decrypt_string(&self, data: &[u8], num: i32, gen: i32) -> Vec<u8> {
        self.crypt(data, num, gen, self.string_method, false)
    }
    pub fn decrypt_stream(&self, data: &[u8], num: i32, gen: i32) -> Vec<u8> {
        self.crypt(data, num, gen, self.stream_method, false)
    }
    pub fn encrypt_string(&self, data: &[u8], num: i32, gen: i32) -> Vec<u8> {
        self.crypt(data, num, gen, self.string_method, true)
    }
    pub fn encrypt_stream(&self, data: &[u8], num: i32, gen: i32) -> Vec<u8> {
        self.crypt(data, num, gen, self.stream_method, true)
    }
    pub fn streams_identity(&self) -> bool {
        self.stream_method == Method::None
    }
    pub fn revision(&self) -> i64 {
        self.revision
    }
    pub fn version(&self) -> i64 {
        self.version
    }
}

/// Builds the encryption dictionary and the key for a new file protected with AES-256
/// (revision 6). Returns the dictionary and a handler that encrypts with it.
pub fn new_aes256(user: &str, owner: &str, permissions: i32, file_id: &[u8]) -> (Obj, SecurityHandler) {
    use super::object::{dict_of, Dict};
    let key = random_bytes::<32>().to_vec();
    let owner = if owner.is_empty() { user } else { owner };
    let user_pw = sasl_prep(user);
    let owner_pw = sasl_prep(owner);
    let mut h = SecurityHandler {
        version: 5,
        revision: 6,
        length: 32,
        o: Vec::new(),
        u: Vec::new(),
        oe: Vec::new(),
        ue: Vec::new(),
        permissions: 0,
        encrypt_metadata: true,
        file_id: file_id.to_vec(),
        string_method: Method::Aes256,
        stream_method: Method::Aes256,
        key: key.clone(),
        owner: true,
    };
    h.permissions = (permissions & 0xF3C) | !0xFFF_i32 | 0xC0;
    // U and UE (algorithm 8)
    let vs = random_bytes::<8>();
    let ks = random_bytes::<8>();
    let mut u = h.hash_2b(&user_pw, &vs, &[]);
    u.extend_from_slice(&vs);
    u.extend_from_slice(&ks);
    let ik = h.hash_2b(&user_pw, &ks, &[]);
    let ue = aes_encrypt(&ik, &[0; 16], &key, false)[16..].to_vec();
    h.u = u.clone();
    // O and OE (algorithm 9)
    let vs = random_bytes::<8>();
    let ks = random_bytes::<8>();
    let mut o = h.hash_2b(&owner_pw, &vs, &u);
    o.extend_from_slice(&vs);
    o.extend_from_slice(&ks);
    let ik = h.hash_2b(&owner_pw, &ks, &u);
    let oe = aes_encrypt(&ik, &[0; 16], &key, false)[16..].to_vec();
    // Perms (algorithm 10)
    let mut perms = [0u8; 16];
    perms[..4].copy_from_slice(&h.permissions.to_le_bytes());
    perms[4..8].copy_from_slice(&[0xFF; 4]);
    perms[8] = b'T';
    perms[9..12].copy_from_slice(b"adb");
    perms[12..16].copy_from_slice(&random_bytes::<4>());
    let perms = aes_encrypt(&key, &[0; 16], &perms, false)[16..32].to_vec();
    let aes = Obj::dict(dict_of([("CFM", Obj::name("AESV3")), ("AuthEvent", Obj::name("DocOpen")), ("Length", Obj::Int(32))]));
    let mut cf = Dict::new();
    cf.insert(b"StdCF".to_vec(), aes);
    let encrypt = Obj::dict(dict_of([
        ("Filter", Obj::name("Standard")),
        ("V", Obj::Int(5)),
        ("R", Obj::Int(6)),
        ("Length", Obj::Int(256)),
        ("CF", Obj::dict(cf)),
        ("StmF", Obj::name("StdCF")),
        ("StrF", Obj::name("StdCF")),
        ("O", Obj::hex(&o)),
        ("U", Obj::hex(&u)),
        ("OE", Obj::hex(&oe)),
        ("UE", Obj::hex(&ue)),
        ("Perms", Obj::hex(&perms)),
        ("P", Obj::Int(h.permissions as i64)),
    ]));
    h.o = o;
    h.oe = oe;
    h.ue = ue;
    (encrypt, h)
}

/// Passwords of revision 6 are UTF-8 (SASLprep is reduced to NFC-free UTF-8 here), at most 127 bytes.
fn sasl_prep(s: &str) -> Vec<u8> {
    let b = s.as_bytes();
    b[..b.len().min(127)].to_vec()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rc4_and_aes() {
        assert_eq!(rc4(b"Key", b"Plaintext"), [0xBB, 0xF3, 0x16, 0xE8, 0xD9, 0x40, 0xAF, 0x0A, 0xD3]);
        let key = [7u8; 16];
        let iv = [3u8; 16];
        let enc = aes_encrypt(&key, &iv, b"hello world", true);
        assert_eq!(aes_decrypt(&key, &enc, true, true), b"hello world");
    }

    #[test]
    fn aes256_roundtrip() {
        let id = [1u8; 16];
        let (dict, h) = new_aes256("user", "owner", 0xF3C, &id);
        let data = h.encrypt_string(b"secret", 5, 0);
        let mut reader = SecurityHandler::new(&dict, &id).unwrap();
        assert!(!reader.authenticate(b"wrong"));
        assert!(reader.authenticate(b"user"));
        assert!(!reader.owner);
        assert_eq!(reader.decrypt_string(&data, 5, 0), b"secret");
        let mut reader = SecurityHandler::new(&dict, &id).unwrap();
        assert!(reader.authenticate(b"owner"));
        assert!(reader.owner);
    }
}
