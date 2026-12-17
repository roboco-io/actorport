//! RFC 0001 integer-1. Keep legacy evidence parsing independent.
use super::{canonical, MAX_BYTES, SAFE};
use serde_json::Value;

type Checked<T> = Result<T, &'static str>;

pub fn preimage(bytes: &[u8]) -> Checked<String> {
    let output = canonical(&decode(bytes)?);
    if output.len() > MAX_BYTES {
        return Err("size");
    }
    Ok(output)
}

pub(crate) fn decode(bytes: &[u8]) -> Checked<Value> {
    if bytes.len() > MAX_BYTES {
        return Err("size");
    }
    let mut input = Input(std::str::from_utf8(bytes).map_err(|_| "utf8")?);
    let value = input.value(0)?;
    if input.peek().is_some() {
        return Err("syntax");
    }
    Ok(value)
}

struct Input<'a>(&'a str);

impl Input<'_> {
    fn peek(&mut self) -> Option<u8> {
        self.0 = self.0.trim_start_matches([' ', '\t', '\r', '\n']);
        self.0.bytes().next()
    }

    fn take(&mut self, token: &str) -> bool {
        self.peek();
        if let Some(rest) = self.0.strip_prefix(token) {
            self.0 = rest;
            true
        } else {
            false
        }
    }

    fn string(&mut self) -> Checked<String> {
        if self.peek() != Some(b'"') {
            return Err("syntax");
        }
        // Check escape syntax separately so decoding failures identify lone surrogates.
        let mut bytes = self.0.bytes().enumerate().skip(1);
        while let Some((i, byte)) = bytes.next() {
            match byte {
                b'"' => {
                    let (token, rest) = self.0.split_at(i + 1);
                    self.0 = rest;
                    return serde_json::from_str(token).map_err(|_| "unicode");
                }
                b'\\' => match bytes.next() {
                    Some((_, b'u')) => {
                        for _ in 0..4 {
                            if !bytes.next().is_some_and(|(_, x)| x.is_ascii_hexdigit()) {
                                return Err("syntax");
                            }
                        }
                    }
                    Some((_, b'"' | b'\\' | b'/' | b'b' | b'f' | b'n' | b'r' | b't')) => (),
                    _ => return Err("syntax"),
                },
                0..=31 => return Err("syntax"),
                _ => (),
            }
        }
        Err("syntax")
    }

    fn value(&mut self, depth: usize) -> Checked<Value> {
        match self.peek() {
            Some(b'[' | b'{') if depth >= 64 => Err("depth"),
            Some(b'[') => {
                self.take("[");
                let mut items = Vec::new();
                if !self.take("]") {
                    loop {
                        if items.len() == 65536 {
                            return Err("collection");
                        }
                        items.push(self.value(depth + 1)?);
                        if self.take("]") {
                            break;
                        }
                        if !self.take(",") {
                            return Err("syntax");
                        }
                    }
                }
                Ok(Value::Array(items))
            }
            Some(b'{') => {
                self.take("{");
                let mut map = serde_json::Map::new();
                if !self.take("}") {
                    loop {
                        if map.len() == 65536 {
                            return Err("collection");
                        }
                        let key = self.string()?;
                        if map.contains_key(&key) {
                            return Err("duplicate");
                        }
                        if !self.take(":") {
                            return Err("syntax");
                        }
                        map.insert(key, self.value(depth + 1)?);
                        if self.take("}") {
                            break;
                        }
                        if !self.take(",") {
                            return Err("syntax");
                        }
                    }
                }
                Ok(Value::Object(map))
            }
            Some(b'"') => self.string().map(Value::String),
            _ if self.take("true") => Ok(true.into()),
            _ if self.take("false") => Ok(false.into()),
            _ if self.take("null") => Ok(Value::Null),
            _ => self.number(),
        }
    }

    fn digits(&mut self) -> Checked<()> {
        let rest = self.0.trim_start_matches(|c: char| c.is_ascii_digit());
        if rest.len() == self.0.len() {
            return Err("syntax");
        }
        self.0 = rest;
        Ok(())
    }

    fn number(&mut self) -> Checked<Value> {
        let start = self.0;
        self.0 = start.strip_prefix('-').unwrap_or(start);
        if let Some(rest) = self.0.strip_prefix('0') {
            self.0 = rest;
        } else {
            self.digits()?;
        }
        let fraction = self.0.starts_with('.');
        if fraction {
            self.0 = &self.0[1..];
            self.digits()?;
        }
        if let Some(rest) = self.0.strip_prefix(['e', 'E']) {
            self.0 = rest.strip_prefix(['+', '-']).unwrap_or(rest);
            self.digits()?;
            return Err("number");
        }
        let token = &start[..start.len() - self.0.len()];
        if fraction || token == "-0" {
            return Err("number");
        }
        token
            .parse::<i64>()
            .ok()
            .filter(|n| n.unsigned_abs() <= SAFE)
            .map(Value::from)
            .ok_or("range")
    }
}
