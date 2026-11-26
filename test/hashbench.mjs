// The question: can EVERYTHING be hashed on every snapshot, or is a
// cheap pre-filter needed? We measure the throughput on this phone.
import { createHash, webcrypto } from 'node:crypto';

const MB = 1048576;
const buf = Buffer.alloc(8 * MB);
for (let i = 0; i < buf.length; i++) buf[i] = (i * 2654435761) & 0xff;

/**
 * @param {string} name
 * @param {(b: Buffer) => Promise<unknown>} fn
 * @returns {Promise<number>}
 */
async function bench(name, fn) {
  await fn(buf.subarray(0, MB)); // warm-up
  const t0 = performance.now();
  await fn(buf);
  const ms = performance.now() - t0;
  const mbps = (buf.length / MB) / (ms / 1000);
  console.log(`${name.padEnd(22)} ${ms.toFixed(0).padStart(6)} ms  ${mbps.toFixed(0).padStart(5)} MB/s`);
  return mbps;
}

console.log('Hashing 8 MB, Snapdragon 732G / Node ' + process.version + '\n');

const sha256 = await bench('node sha256', async (/** @type {Buffer} */ b) =>
  createHash('sha256').update(b).digest());
const sha1 = await bench('node sha1', async (/** @type {Buffer} */ b) =>
  createHash('sha1').update(b).digest());
const wc = await bench('WebCrypto SHA-256', async (/** @type {Buffer} */ b) =>
  webcrypto.subtle.digest('SHA-256', new Uint8Array(b)));

// FNV-1a in JS — what is available without WebCrypto in synchronous code
const fnv = await bench('FNV-1a (pure JS)', async (/** @type {Buffer} */ b) => {
  let h = 2166136261;
  for (let i = 0; i < b.length; i++) {
    h ^= b[i] ?? 0;
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
});

console.log('\n--- How long a full snapshot through WebCrypto takes:');
/** @type {Array<[string, number]>} */
const cases = [['500 files x 200 KB', 500 * 0.2], ['2000 x 500 KB', 2000 * 0.5], ['5000 x 1 MB', 5000]];
for (const [n, sz] of cases) {
  console.log(`  ${n.padEnd(22)} = ${String(sz).padStart(5)} MB -> ${(sz / wc).toFixed(1)} s`);
}
