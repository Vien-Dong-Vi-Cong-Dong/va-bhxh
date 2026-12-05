// Thay thế createHash('md5') bằng băm FNV-1a 128 bit – chỉ dùng làm khoá bộ nhớ tạm, không dùng cho bảo mật.
import { Buffer } from 'buffer';

function hash128(input: string): Buffer {
  const out = Buffer.alloc(16);
  const seeds = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b];
  seeds.forEach((seed, k) => {
    let h = seed >>> 0;
    for (let i = 0; i < input.length; i++) {
      h ^= input.charCodeAt(i) + k;
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out.writeUInt32BE(h >>> 0, k * 4);
  });
  return out;
}

function createHash() {
  let data = '';
  const api = {
    update(s: string | Uint8Array) {
      data += typeof s === 'string' ? s : Buffer.from(s).toString('binary');
      return api;
    },
    digest(enc?: string) {
      const b = hash128(data);
      return enc ? b.toString(enc as BufferEncoding) : b;
    },
  };
  return api;
}
const randomUUID = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : String(Date.now()) + Math.random());
export { createHash, randomUUID };
export default { createHash, randomUUID };
