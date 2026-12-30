//! CRX3 signature verification for local packages and store downloads.
//! Verify every proof over the same signed header and ZIP, then distinguish
//! an extension's own key from the Chrome Web Store production publisher.
use prost::Message;
use ring::signature::{self, UnparsedPublicKey};
use sha2::{Digest, Sha256};
use spki::{ObjectIdentifier as Oid, SubjectPublicKeyInfoRef, der::Decode};

#[derive(Message)]
struct Header {
    #[prost(message, repeated, tag = "2")]
    rsa: Vec<Proof>,
    #[prost(message, repeated, tag = "3")]
    ecdsa: Vec<Proof>,
    #[prost(bytes = "vec", tag = "10000")]
    signed: Vec<u8>,
}

#[derive(Message)]
struct Proof {
    #[prost(bytes = "vec", tag = "1")]
    key: Vec<u8>,
    #[prost(bytes = "vec", tag = "2")]
    sig: Vec<u8>,
}

#[derive(Message)]
struct Signed {
    #[prost(bytes = "vec", tag = "1")]
    id: Vec<u8>,
}

const RSA: Oid = Oid::new_unwrap("1.2.840.113549.1.1.1");
const EC: Oid = Oid::new_unwrap("1.2.840.10045.2.1");
const P256: Oid = Oid::new_unwrap("1.2.840.10045.3.1.7");

// Chromium components/crx_file/crx_verifier.cc, kPublisherKeyHash.
// SHA-256 of the DER SubjectPublicKeyInfo. Test publishers are never trusted.
const PUBLISHER: [u8; 32] = [
    0x61, 0xf7, 0xf2, 0xa6, 0xbf, 0xcf, 0x74, 0xcd, 0x0b, 0xc1, 0xfe, 0x24, 0x97, 0xcc, 0x9b, 0x04,
    0x25, 0x4c, 0x65, 0x8f, 0x79, 0xf2, 0x14, 0x53, 0x92, 0x86, 0x7e, 0xa8, 0x36, 0x63, 0x67, 0xcf,
];

pub struct Verified<'a> {
    pub zip: &'a [u8],
    pub developer: Vec<u8>,
    pub publisher: bool,
}

pub fn verified(data: &[u8]) -> Option<Verified<'_>> {
    if !data.starts_with(b"Cr24\x03\0\0\0") {
        return None;
    }
    let n = u32::from_le_bytes(data.get(8..12)?.try_into().ok()?) as usize;
    if n > 256 * 1024 {
        return None;
    }
    let header = Header::decode(data.get(12..12 + n)?).ok()?;
    let zip = data.get(12 + n..)?;
    if !zip.starts_with(b"PK\x03\x04") || header.rsa.len() + header.ecdsa.len() > 16 {
        return None;
    }
    let signed = Signed::decode(header.signed.as_slice()).ok()?;
    if signed.id.len() != 16 {
        return None;
    }
    let mut message = b"CRX3 SignedData\0".to_vec();
    message.extend((header.signed.len() as u32).to_le_bytes());
    message.extend(header.signed);
    message.extend(zip);
    let mut developer = None;
    let mut publisher = false;
    for (proof, rsa) in header
        .rsa
        .into_iter()
        .map(|p| (p, true))
        .chain(header.ecdsa.into_iter().map(|p| (p, false)))
    {
        let spki = SubjectPublicKeyInfoRef::from_der(&proof.key).ok()?;
        let key = spki.subject_public_key.as_bytes()?;
        let algorithm: &dyn signature::VerificationAlgorithm = if rsa {
            spki.algorithm.assert_algorithm_oid(RSA).ok()?;
            &signature::RSA_PKCS1_2048_8192_SHA256
        } else {
            spki.algorithm.assert_oids(EC, P256).ok()?;
            &signature::ECDSA_P256_SHA256_ASN1
        };
        UnparsedPublicKey::new(algorithm, key)
            .verify(&message, &proof.sig)
            .ok()?;
        let hash: [u8; 32] = Sha256::digest(&proof.key).into();
        if hash == PUBLISHER {
            publisher = true;
        } else if hash[..16] == signed.id {
            developer = Some(proof.key)
        }
    }
    Some(Verified {
        zip,
        developer: developer?,
        publisher,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::{
        rand::SystemRandom,
        signature::{ECDSA_P256_SHA256_ASN1_SIGNING, EcdsaKeyPair, KeyPair},
    };
    use spki::der::{Encode, asn1::BitStringRef};

    #[test]
    fn developer_proof_cannot_impersonate_store_and_tampering_fails() {
        let rng = SystemRandom::new();
        let alg = &ECDSA_P256_SHA256_ASN1_SIGNING;
        let pk = EcdsaKeyPair::generate_pkcs8(alg, &rng).unwrap();
        let pair = EcdsaKeyPair::from_pkcs8(alg, pk.as_ref(), &rng).unwrap();
        let spki = spki::SubjectPublicKeyInfo {
            algorithm: spki::AlgorithmIdentifier {
                oid: EC,
                parameters: Some(P256),
            },
            subject_public_key: BitStringRef::from_bytes(pair.public_key().as_ref()).unwrap(),
        }
        .to_der()
        .unwrap();
        let zip = b"PK\x03\x04example";
        let signed = Signed {
            id: Sha256::digest(&spki)[..16].to_vec(),
        }
        .encode_to_vec();
        let mut bytes = b"CRX3 SignedData\0".to_vec();
        bytes.extend((signed.len() as u32).to_le_bytes());
        bytes.extend(&signed);
        bytes.extend(zip);
        let sig = pair.sign(&rng, &bytes).unwrap().as_ref().to_vec();
        let h = Header {
            rsa: vec![],
            ecdsa: vec![Proof {
                key: spki.clone(),
                sig,
            }],
            signed,
        }
        .encode_to_vec();
        let mut file = b"Cr24\x03\0\0\0".to_vec();
        file.extend((h.len() as u32).to_le_bytes());
        file.extend(h);
        file.extend(zip);
        let crx = verified(&file).unwrap();
        assert_eq!(crx.zip, zip);
        assert_eq!(crx.developer, spki);
        assert!(!crx.publisher);
        let id = super::super::manifest::chrome_id(&Sha256::digest(&crx.developer));
        assert!(super::super::archive::from_store(&file, &id).is_err());
        *file.last_mut().unwrap() ^= 1;
        assert!(verified(&file).is_none());
        assert!(verified(b"Cr24\x03\0\0\0\xff\xff\xff\xff").is_none());
    }
}
