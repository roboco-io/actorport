const test = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync, sign } = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = require('node:fs');
const { resolve, join } = require('node:path');
const { canonical, inspect } = require('../dist/index.js');
const { verifyArchivedHistory } = require('../dist/audit.js');
const { history, proof, key } = require('../protocol/preview.json');

test('offline Rust archive verification agrees with the TypeScript archive verifier', t => {
  const cwd = resolve(__dirname, '..');
  execFileSync('cargo', ['build', '--locked', '--offline', '--manifest-path',
    'rust/Cargo.toml', '--target-dir', 'rust/target'], { cwd });
  const dir = mkdtempSync(join(cwd, 'rust/target/archive-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const run = (...args) => {
    const result = spawnSync(resolve(cwd, 'rust/target/debug/actorport-verify'), args,
      { cwd: dir, encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  };
  const keys = () => generateKeyPairSync('rsa', { modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const { privateKey, publicKey } = keys();
  const latest = inspect(history);
  function checkpoint(head, prefix = 'ActorPort/checkpoint/v1\n') {
    const signature = sign('sha256', Buffer.from(prefix + canonical(head)), privateKey);
    return { ...head, signature: signature.toString('base64') };
  }
  const archive = checkpoint(latest);
  const args = ['verify-kms-rsa', 'history', 'proof', 'key', 'head'];
  function check(ok, rows, signed, pem = publicKey, expected = latest) {
    const reference = () => verifyArchivedHistory(rows, signed, pem, expected);
    if (ok) assert.deepEqual(reference(), expected);
    else assert.throws(reference);
    for (const [name, value] of Object.entries({ history: rows, proof: signed, head: expected })) {
      writeFileSync(join(dir, name), JSON.stringify(value));
    }
    writeFileSync(join(dir, 'key'), pem);
    const result = run(...args);
    assert.equal(result.status, ok ? 0 : 1, result.stderr);
    assert.equal(result.stdout, ok ? canonical(expected) + '\n' : '');
  }
  check(true, history, archive);
  assert.equal(run(...args.slice(0, -1)).status, 1);
  assert.equal(run('verify', latest.actor, 'history', 'proof', 'key').status, 1);
  const prefix = history.slice(0, 1);
  const earlier = inspect(prefix);
  check(true, prefix, checkpoint(earlier), publicKey, earlier);
  check(false, prefix, checkpoint(earlier));
  check(false, history, archive, keys().publicKey);
  check(false, history, archive, key);
  check(false, history, checkpoint(latest, ''));
  check(false, history, { ...archive, signature: archive.signature + ' ' });
  check(false, [{ ...history[0], state: 999 }, ...history.slice(1)], archive);
  check(false, history, proof, key);
  assert.equal(run('verify', latest.actor, 'history', 'proof', 'key').status, 0);
});
