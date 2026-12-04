// 4 位 PIN 的哈希与校验：PBKDF2-SHA256 + 随机盐，只在本机保存，不上传。
// 不支持 crypto.subtle 的老 WebView 退化为多轮 FNV 摘要（仍带盐，强度低于 PBKDF2）。
const ITER = 120000;
const PIN_RE = /^\d{4}$/;

export function isValidPin(pin) {
  return PIN_RE.test(String(pin || ''));
}

function hex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomSalt() {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && globalThis.crypto.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return hex(bytes);
}

async function pbkdf2(pin, salt, iter) {
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) return null;
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations: iter, hash: 'SHA-256' },
    key,
    256
  );
  return hex(bits);
}

function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function fallbackHash(pin, salt, rounds) {
  let acc = fnv(salt + '|' + pin);
  for (let i = 0; i < rounds; i += 1) acc = fnv(acc + pin + i);
  return 'fb' + acc + fnv(acc + salt);
}

export async function createRecord(pin) {
  if (!isValidPin(pin)) throw new Error('PIN 必须是 4 位数字');
  const salt = randomSalt();
  const hash = await pbkdf2(pin, salt, ITER);
  if (hash) return { v: 1, algo: 'pbkdf2-sha256', iter: ITER, salt, hash };
  return { v: 1, algo: 'fb', iter: 20000, salt, hash: fallbackHash(pin, salt, 20000) };
}

export async function verifyRecord(pin, record) {
  if (!record || !isValidPin(pin)) return false;
  if (record.algo === 'pbkdf2-sha256') {
    const h = await pbkdf2(pin, record.salt, record.iter || ITER);
    return Boolean(h) && h === record.hash;
  }
  if (record.algo === 'fb') {
    return fallbackHash(pin, record.salt, record.iter || 20000) === record.hash;
  }
  return false;
}

export { ITER };
