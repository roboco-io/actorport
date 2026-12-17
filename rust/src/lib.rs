//! Strict, integer-only evidence profile. No actor code is loaded.
pub mod counter;
pub mod execution;
pub mod portable;
#[cfg(feature = "lambda")]
pub mod process;
pub mod worker;
use base64::{engine::general_purpose::STANDARD, Engine};
use ed25519_dalek::{pkcs8::DecodePublicKey, Signature, VerifyingKey};
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fmt};
use time::{macros::format_description, PrimitiveDateTime};

const SAFE: u64 = (1 << 53) - 1;
pub const MAX_BYTES: usize = 16 * 1024 * 1024;
struct Strict(Value);
struct Json;
impl<'de> Deserialize<'de> for Strict {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        d.deserialize_any(Json)
    }
}
impl<'de> Visitor<'de> for Json {
    type Value = Strict;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("portable JSON")
    }
    fn visit_i64<E: Error>(self, v: i64) -> Result<Strict, E> {
        if v.unsigned_abs() > SAFE {
            return Err(E::custom("unsafe integer"));
        }
        Ok(Strict(v.into()))
    }
    fn visit_u64<E: Error>(self, v: u64) -> Result<Strict, E> {
        if v > SAFE {
            return Err(E::custom("unsafe integer"));
        }
        Ok(Strict(v.into()))
    }
    fn visit_unit<E: Error>(self) -> Result<Strict, E> {
        Ok(Strict(Value::Null))
    }
    fn visit_bool<E: Error>(self, v: bool) -> Result<Strict, E> {
        Ok(Strict(v.into()))
    }
    fn visit_str<E: Error>(self, v: &str) -> Result<Strict, E> {
        Ok(Strict(v.into()))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Strict, A::Error> {
        let mut arr = Vec::new();
        while let Some(Strict(v)) = seq.next_element()? {
            arr.push(v)
        }
        Ok(Strict(Value::Array(arr)))
    }
    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Strict, A::Error> {
        let mut obj = serde_json::Map::new();
        while let Some(k) = map.next_key::<String>()? {
            if obj.contains_key(&k) {
                return Err(A::Error::custom("duplicate name"));
            }
            obj.insert(k, map.next_value::<Strict>()?.0);
        }
        Ok(Strict(Value::Object(obj)))
    }
}
fn parse(bytes: &[u8]) -> Result<Value, &'static str> {
    if bytes.len() > MAX_BYTES {
        return Err("input too large");
    }
    serde_json::from_slice::<Strict>(bytes)
        .map(|v| v.0)
        .map_err(|_| "unsupported or invalid JSON")
}
fn encode(v: &Value, output: &mut String) {
    match v {
        Value::Object(m) => {
            let mut keys: Vec<_> = m.keys().collect();
            keys.sort_unstable_by(|x, y| x.encode_utf16().cmp(y.encode_utf16()));
            output.push('{');
            for (i, key) in keys.into_iter().enumerate() {
                if i > 0 {
                    output.push(',')
                }
                output.push_str(&Value::String(key.clone()).to_string());
                output.push(':');
                encode(&m[key], output);
            }
            output.push('}');
        }
        Value::Array(arr) => {
            output.push('[');
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    output.push(',')
                }
                encode(item, output);
            }
            output.push(']');
        }
        _ => output.push_str(&v.to_string()),
    }
}
fn canonical(v: &Value) -> String {
    let mut output = String::new();
    encode(v, &mut output);
    output
}
pub fn canonical_bytes(bytes: &[u8]) -> Result<String, &'static str> {
    Ok(canonical(&parse(bytes)?))
}
fn id(v: &Value) -> Result<&str, &'static str> {
    v.as_str()
        .filter(|s| {
            (1..=200).contains(&s.len())
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_.:@/-".contains(&c))
        })
        .ok_or("invalid identifier")
}
fn valid_time(s: &str) -> bool {
    let format =
        format_description!("[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:3]Z");
    s.len() == 24 && PrimitiveDateTime::parse(s, format).is_ok()
}
/// The caller supplies a trusted actor ID, public key and latest checkpoint.
pub fn verify(
    history: &[u8],
    proof: &[u8],
    pem: &str,
    actor: &str,
) -> Result<String, &'static str> {
    let (head, bytes) = checked_checkpoint(history, proof, actor)?;
    let signature = Signature::from_slice(&bytes).map_err(|_| "invalid signature")?;
    let key = VerifyingKey::from_public_key_pem(pem).map_err(|_| "invalid Ed25519 public key")?;
    let signed = canonical(&head);
    key.verify_strict(signed.as_bytes(), &signature)
        .map_err(|_| "signature verification failed")?;
    Ok(signed)
}

/// The trusted head must come from a source independent of the archive.
pub fn verify_kms_rsa(
    history: &[u8],
    proof: &[u8],
    pem: &str,
    trusted_head: &[u8],
) -> Result<String, &'static str> {
    use spki::{der::DecodePem, ObjectIdentifier, SubjectPublicKeyInfoOwned};
    const RSA: ObjectIdentifier = ObjectIdentifier::new_unwrap("1.2.840.113549.1.1.1");
    let expected = parse(trusted_head)?;
    let (head, signature) = checked_checkpoint(history, proof, id(&expected["actor"])?)?;
    if head != expected {
        return Err("unexpected archive head");
    }
    let key = SubjectPublicKeyInfoOwned::from_pem(pem).map_err(|_| "invalid public key")?;
    if key.algorithm.oid != RSA || !key.algorithm.parameters.is_some_and(|p| p.is_null()) {
        return Err("expected RSA public key");
    }
    let der = key.subject_public_key.as_bytes().ok_or("invalid RSA key")?;
    let signed = canonical(&head);
    let message = format!("ActorPort/checkpoint/v1\n{signed}");
    ring::signature::UnparsedPublicKey::new(&ring::signature::RSA_PKCS1_2048_8192_SHA256, der)
        .verify(message.as_bytes(), &signature)
        .map_err(|_| "archive signature verification failed")?;
    Ok(signed)
}

fn checked_checkpoint(
    history: &[u8],
    proof: &[u8],
    actor: &str,
) -> Result<(Value, Vec<u8>), &'static str> {
    let entries = parse(history)?;
    let rows = entries
        .as_array()
        .filter(|a| !a.is_empty())
        .ok_or("empty or invalid history")?;
    let mut previous = String::new();
    let mut commands = HashSet::new();
    let mut attempts = HashSet::new();
    for (i, row) in rows.iter().enumerate() {
        let mut body = row.as_object().ok_or("invalid entry")?.clone();
        let hash = body.remove("hash").ok_or("missing digest")?;
        if id(&row["actor"])? != actor
            || row["version"].as_u64() != Some(i as u64 + 1)
            || row["previous"] != previous
            || !body.contains_key("command")
            || !body.contains_key("state")
            || !row["time"].as_str().is_some_and(valid_time)
            || !commands.insert(id(&row["id"])?)
            || !attempts.insert(id(&row["attempt"])?)
        {
            return Err("invalid chain");
        }
        id(&row["caller"])?;
        id(&row["code"])?;
        previous = format!("{:x}", Sha256::digest(canonical(&Value::Object(body))));
        if hash != previous {
            return Err("digest mismatch");
        }
    }
    let mut head = parse(proof)?;
    let sig = head
        .as_object_mut()
        .and_then(|m| m.remove("signature"))
        .ok_or("missing signature")?;
    if head != json!({"actor":actor,"version":rows.len(),"hash":previous}) {
        return Err("checkpoint mismatch");
    }
    let bytes = STANDARD
        .decode(sig.as_str().ok_or("invalid signature")?)
        .map_err(|_| "invalid encoding")?;
    Ok((head, bytes))
}
