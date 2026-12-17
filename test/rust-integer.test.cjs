const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { resolve } = require('node:path');
const cases = require('../protocol/integer-1.json');

class Reject extends Error {}
function reject(code) { throw new Reject(code); }

// Parse tokens before JSON.parse can merge names or round a number.
function preimage(bytes) {
  if (bytes.length > 16777216) reject('size');
  let source;
  try {
    source = new TextDecoder('utf8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    reject('utf8');
  }
  let pos = 0;
  function read(pattern) {
    pattern.lastIndex = pos;
    const match = pattern.exec(source);
    if (!match) return undefined;
    pos = pattern.lastIndex;
    return match[0];
  }
  function take(char) {
    read(/[ \t\r\n]*/y);
    if (source[pos] !== char) return false;
    pos++;
    return true;
  }
  function string() {
    const token = read(/"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[\da-fA-F]{4}))*"/y);
    if (!token) reject('syntax');
    const decoded = JSON.parse(token);
    if (!decoded.isWellFormed()) reject('unicode');
    return decoded;
  }
  function value(depth) {
    const object = take('{');
    if (object || take('[')) {
      if (depth >= 64) reject('depth');
      const end = object ? '}' : ']';
      const members = new Map();
      const items = [];
      if (!take(end)) {
        do {
          if (members.size + items.length >= 65536) reject('collection');
          if (object) {
            read(/[ \t\r\n]*/y);
            const key = string();
            if (members.has(key)) reject('duplicate');
            if (!take(':')) reject('syntax');
            members.set(key, value(depth + 1));
          } else {
            items.push(value(depth + 1));
          }
        } while (take(','));
        if (!take(end)) reject('syntax');
      }
      if (!object) return '[' + items.join(',') + ']';
      return '{' + [...members.keys()].sort().map(key =>
        JSON.stringify(key) + ':' + members.get(key)).join(',') + '}';
    }
    if (source[pos] === '"') return JSON.stringify(string());
    const literal = read(/true|false|null/y);
    if (literal) return literal;
    const token = read(/-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y);
    if (!token) reject('syntax');
    if (token === '-0' || /[.eE]/.test(token)) reject('number');
    const digits = token.replace(/^-/, '');
    if (digits.length > 16 || (digits.length === 16 && digits > '9007199254740991')) reject('range');
    return token;
  }
  const output = value(0);
  read(/[ \t\r\n]*/y);
  if (pos !== source.length) reject('syntax');
  return Buffer.from(output);
}

function expand(parts) {
  if (typeof parts === 'string') return Buffer.from(parts);
  return Buffer.from(parts.map(p => typeof p === 'string' ? p : p[0].repeat(p[1])).join(''));
}

test('integer-1 Node raw inputs', () => {
  const ids = new Set();
  for (const c of cases) {
    assert.ok(c.id && !ids.has(c.id));
    ids.add(c.id);
    assert.notEqual('raw' in c, 'hex' in c);
    assert.notEqual('canonical' in c, 'error' in c);
    const data = c.hex === undefined ? expand(c.raw) : Buffer.from(c.hex, 'hex');
    if (c.error) {
      assert.throws(() => preimage(data), e => e instanceof Reject && e.message === c.error, c.id);
    } else {
      assert.ok(preimage(data).equals(expand(c.canonical)), c.id);
    }
  }
  assert.ok(ids.size > 0);
});

const cwd = resolve(__dirname, '..');
test('integer-1 Python raw inputs', () => {
  execFileSync('python3', ['-I', 'protocol/integer_check.py'], { cwd });
});
test('integer-1 Rust raw inputs', () => {
  execFileSync('cargo', ['test', '--offline', '--locked', '--manifest-path',
    'rust/Cargo.toml', '--target-dir', 'rust/target', '--test', 'integer'], { cwd });
});
