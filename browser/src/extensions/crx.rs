//! Signed Chrome packages (components/crx_file/crx3.proto). We check the
//! developer signature, not store membership. An unknown publisher is untrusted.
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

pub fn verified(data: &[u8]) -> Option<(&[u8], Vec<u8>)> {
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
        if Sha256::digest(&proof.key)[..16] == signed.id {
            developer = Some(proof.key)
        }
    }
    Some((zip, developer?))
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
    fn verifies_publisher_and_rejects_modified_crx() {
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
        assert_eq!(verified(&file), Some((zip.as_slice(), spki)));
        *file.last_mut().unwrap() ^= 1;
        assert!(verified(&file).is_none());
        assert!(verified(b"Cr24\x03\0\0\0\xff\xff\xff\xff").is_none());
    }
}
