use actorport_verify::{canonical_bytes, verify, MAX_BYTES};
use std::{fs::File, io::Read};
fn read(path: &str) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| "cannot open file")?
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "cannot read file")?;
    if bytes.len() > MAX_BYTES {
        return Err("file too large");
    }
    Ok(bytes)
}
fn run() -> Result<String, &'static str> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    match args.as_slice() {
        [mode, path] if mode == "canonical" => canonical_bytes(&read(path)?),
        [mode, actor, history, checkpoint, key] if mode == "verify" => verify(
            &read(history)?,
            &read(checkpoint)?,
            std::str::from_utf8(&read(key)?).map_err(|_| "invalid key")?,
            actor,
        ),
        [mode, history, proof, key, head] if mode == "verify-kms-rsa" => actorport_verify::verify_kms_rsa(
            &read(history)?,
            &read(proof)?,
            std::str::from_utf8(&read(key)?).map_err(|_| "invalid key")?,
            &read(head)?,
        ),
        _ => Err(
            "usage: actorport-verify canonical FILE | verify ACTOR HISTORY CHECKPOINT PUBLIC_KEY | verify-kms-rsa HISTORY PROOF PUBLIC_KEY TRUSTED_HEAD",
        ),
    }
}
fn main() -> std::process::ExitCode {
    match run() {
        Ok(data) => {
            println!("{data}");
            std::process::ExitCode::SUCCESS
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::ExitCode::FAILURE
        }
    }
}
