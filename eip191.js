// Keccak-256, EIP-55 checksums and EIP-191 signer recovery. Checked against an independent signer in the test suite.
const MASK = (1n << 64n) - 1n;
const turn = (x,n) => n ? ((x << n) | (x >> (64n - n))) & MASK : x;
const ROUNDS = [], OFFSETS = Array(25).fill(0n);
{
  let r = 1;
  for (let i = 0; i < 24; i++) {
    let value = 0n;
    for (let j = 0; j < 7; j++) {
      if (r & 1) value |= 1n << ((1n << BigInt(j)) - 1n);
      r = r & 128 ? (r << 1) ^ 0x171 : r << 1;
    }
    ROUNDS.push(value);
  }
  let x = 1, y = 0;
  for (let t = 0; t < 24; t++) {
    OFFSETS[x + 5 * y] = BigInt((t + 1) * (t + 2) / 2 % 64);
    [x,y] = [y,(2 * x + 3 * y) % 5];
  }
}
function permute(a) {
  for (const constant of ROUNDS) {
    const c = [0,1,2,3,4].map(x => a[x] ^ a[x+5] ^ a[x+10] ^ a[x+15] ^ a[x+20]);
    const d = c.map((_,x) => c[(x+4)%5] ^ turn(c[(x+1)%5],1n));
    const b = Array(25);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) b[y + 5*((2*x+3*y)%5)] = turn(a[x+5*y] ^ d[x],OFFSETS[x+5*y]);
    for (let x = 0; x < 5; x++) for (let y = 0; y < 5; y++) a[x+5*y] = b[x+5*y] ^ (~b[(x+1)%5+5*y] & MASK & b[(x+2)%5+5*y]);
    a[0] ^= constant;
  }
}
export function keccak256(bytes) {
  const rate = 136, padded = new Uint8Array((Math.floor(bytes.length / rate) + 1) * rate), state = Array(25).fill(0n);
  padded.set(bytes);
  padded[bytes.length] ^= 1;
  padded[padded.length - 1] ^= 128;
  const view = new DataView(padded.buffer);
  for (let at = 0; at < padded.length; at += rate) {
    for (let i = 0; i < 17; i++) state[i] ^= view.getBigUint64(at + i * 8,true);
    permute(state);
  }
  const out = new DataView(new ArrayBuffer(32));
  for (let i = 0; i < 4; i++) out.setBigUint64(i * 8,state[i],true);
  return new Uint8Array(out.buffer);
}
const utf8 = new TextEncoder();
export const toHex = bytes => Array.from(bytes,b => b.toString(16).padStart(2,'0')).join('');
export const personalSignParams = (text,address) => ['0x' + toHex(utf8.encode(text)),address];

export function checksum(address) {
  if (typeof address !== 'string' || !/^0x[0-9a-f]{40}$/i.test(address)) throw new TypeError('Invalid EVM address');
  const body = address.slice(2).toLowerCase(), hash = toHex(keccak256(utf8.encode(body)));
  return '0x' + Array.from(body,(c,i) => parseInt(hash[i],16) > 7 ? c.toUpperCase() : c).join('');
}

const P = (1n << 256n) - (1n << 32n) - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n];
const mod = (x,m) => { const r = x % m; return r < 0n ? r + m : r; };
function power(base,exponent,m) {
  let result = 1n;
  for (base = mod(base,m); exponent; exponent >>= 1n) {
    if (exponent & 1n) result = result * base % m;
    base = base * base % m;
  }
  return result;
}
function inverse(x,m) {
  let a = mod(x,m), b = m, u = 1n, v = 0n;
  while (a > 1n) { const q = b / a; [a,b,u,v] = [b - q * a,a,v - q * u,u]; }
  return mod(u,m);
}
function add(a,b) {
  if (!a) return b;
  if (!b) return a;
  if (a[0] === b[0] && a[1] !== b[1]) return null;
  const slope = a[0] === b[0] ? 3n * a[0] * a[0] * inverse(2n * a[1],P) : (b[1] - a[1]) * inverse(b[0] - a[0],P);
  const x = mod(slope * slope - a[0] - b[0],P);
  return [x,mod(slope * (a[0] - x) - a[1],P)];
}
function multiply(point,k) {
  let sum = null;
  for (; k; k >>= 1n) { if (k & 1n) sum = add(sum,point); point = add(point,point); }
  return sum;
}

// The address that produced a personal_sign signature, or null when the signature is malformed.
export function recover(message,signature) {
  if (typeof message !== 'string' || typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature)) return null;
  const r = BigInt(signature.slice(0,66)), s = BigInt('0x' + signature.slice(66,130));
  let v = parseInt(signature.slice(130),16);
  if (v === 27 || v === 28) v -= 27;
  // Accept only canonical low-s signatures and message recovery parity.
  if (v > 1 || !r || !s || r >= N || s > N / 2n) return null;
  const square = mod(r ** 3n + 7n,P);
  let y = power(square,(P + 1n) / 4n,P);
  if (y * y % P !== square) return null;
  if (Number(y & 1n) !== v) y = P - y;
  const body = utf8.encode(message), head = utf8.encode('\x19Ethereum Signed Message:\n' + body.length);
  const z = BigInt('0x' + toHex(keccak256(new Uint8Array([...head,...body])))), back = inverse(r,N);
  const key = add(multiply([r,y],mod(s * back,N)),multiply(G,mod(-z * back,N)));
  if (!key) return null;
  const packed = key.map(n => n.toString(16).padStart(64,'0')).join('').match(/../g).map(h => parseInt(h,16));
  return '0x' + toHex(keccak256(new Uint8Array(packed))).slice(24);
}
