# Actor Protocol working area

[RFC 0001](RFC-0001.md) · [Research and observed behavior](../research/protocol/README.md) · [Migration stages](../docs/rust-migration.md)

This is a development proposal. The original signed [counter export](preview.json) comes from the public ActorPort [preview demo](https://github.com/roboco-io/actorport/blob/9db2843/docs/sample.json). Its embedded public key supports a regression test only. Real verification needs an independent trusted key, expected actor ID and latest checkpoint.

The initial Rust experiment accepts UTF-8 JSON in a restricted integer profile. Reject duplicate decoded member names, unpaired surrogates, fraction and exponent tokens, negative zero and integers outside the inclusive range −9007199254740991 to 9007199254740991. Keep strings unchanged and compare object names as UTF-16 code units. Use compact JSON with no optional whitespace. Preserve absent fields, null and array order. The prototype limits each file to 16 MiB. It requires four-digit year timestamps with UTC millisecond precision. Other valid legacy exports can require a different profile. Do not convert their stored data.

From the repository root, run `cargo test --locked --manifest-path rust/Cargo.toml`. To inspect a signed export, run `cargo run --locked --manifest-path rust/Cargo.toml -- verify ACTOR HISTORY CHECKPOINT PUBLIC_KEY`. The command prints the verified head and exits zero on success. It does not establish freshness, authenticate the original caller or execute a reducer.
