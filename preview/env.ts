// Phải được nạp TRƯỚC mã máy chủ: cung cấp Buffer & process cho môi trường trình duyệt.
import { Buffer } from 'buffer';
const g = globalThis as unknown as Record<string, unknown>;
if (!g.Buffer) g.Buffer = Buffer;
if (!g.process) g.process = { env: {}, cwd: () => '/' };

// Gói `buffer` chưa hỗ trợ mã hoá 'base64url' (máy chủ Node có) – bổ sung cho toString / from.
const proto = Buffer.prototype as unknown as { toString: (enc?: string, s?: number, e?: number) => string };
const origToString = proto.toString;
proto.toString = function (this: Buffer, enc?: string, s?: number, e?: number) {
  if (enc === 'base64url') return origToString.call(this, 'base64', s, e).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return origToString.call(this, enc, s, e);
};
const origFrom = Buffer.from as unknown as (...a: unknown[]) => Buffer;
(Buffer as unknown as { from: (...a: unknown[]) => Buffer }).from = function (v: unknown, enc?: unknown, ...rest: unknown[]) {
  if (enc === 'base64url' && typeof v === 'string') return origFrom.call(Buffer, v.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  return origFrom.call(Buffer, v, enc, ...rest);
};
