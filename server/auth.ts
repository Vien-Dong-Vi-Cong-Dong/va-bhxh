/**
 * Đăng nhập bằng Google cho các tài khoản có trong tab "Phân quyền".
 *
 * - Luôn bắt buộc (trừ khi AUTH_DISABLED=true); cần GOOGLE_CLIENT_ID (OAuth Client ID loại "Web application").
 * - Trình duyệt lấy ID token qua Google Identity Services, gửi lên POST /api/auth/google.
 * - Máy chủ xác minh token với Google (chữ ký, aud, hạn, email đã xác minh), rồi chỉ cho vào
 *   nếu email có trong Phân quyền và không ở trạng thái "Khóa".
 * - Phiên đăng nhập là cookie HttpOnly ký HMAC-SHA256 (SESSION_SECRET), mặc định 12 giờ.
 */
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { listAvailableUsers } from './bhxhCore.js';

export const GOOGLE_CLIENT_ID = (process.env.GOOGLE_CLIENT_ID || '').trim();
/** Bắt buộc đăng nhập. Chỉ tắt khi đặt rõ AUTH_DISABLED=true (môi trường phát triển). */
export const AUTH_ENABLED = String(process.env.AUTH_DISABLED || '').toLowerCase() !== 'true';
if (AUTH_ENABLED && !GOOGLE_CLIENT_ID) {
  console.warn('[BHXH] Bắt buộc đăng nhập nhưng chưa đặt GOOGLE_CLIENT_ID: chưa ai đăng nhập được.');
}
/** Tùy chọn: chỉ nhận tài khoản thuộc tên miền Google Workspace này (vd: viendong.me). */
const ALLOWED_HD = (process.env.GOOGLE_ALLOWED_DOMAIN || '').trim().toLowerCase();
const SESSION_HOURS = Math.max(1, Number(process.env.SESSION_HOURS) || 12);
const COOKIE = 'bhxh_session';

const SECRET = (() => {
  const s = (process.env.SESSION_SECRET || '').trim();
  if (s) return s;
  if (AUTH_ENABLED) {
    console.warn('[BHXH] SESSION_SECRET chưa đặt: dùng khóa ngẫu nhiên, mọi phiên sẽ mất khi khởi động lại máy chủ.');
  }
  return crypto.randomBytes(32).toString('hex');
})();

export interface AuthUser {
  email: string;
  hoTen: string;
  vaiTro: string;
  picture?: string;
}

/** Tài khoản còn hiệu lực trong Phân quyền (không bị Khóa), hoặc null. */
export function findAuthorizedUser(email: string): AuthUser | null {
  const e = String(email || '').toLowerCase().trim();
  if (!e) return null;
  const u = listAvailableUsers().find((x: { email: string }) => x.email === e);
  return u ? { email: u.email, hoTen: u.hoTen, vaiTro: u.vaiTro } : null;
}

// ---------- Cookie phiên ----------
const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const sign = (data: string) => crypto.createHmac('sha256', SECRET).update(data).digest('base64url');

function makeToken(email: string, picture?: string): string {
  const payload = b64url(JSON.stringify({ e: email, p: picture || '', x: Date.now() + SESSION_HOURS * 3600_000 }));
  return payload + '.' + sign(payload);
}

function readToken(token: string): { email: string; picture?: string } | null {
  const [payload, sig] = String(token || '').split('.');
  if (!payload || !sig) return null;
  const expect = sign(payload);
  if (sig.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expect))) return null;
  try {
    const d = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!d.e || typeof d.x !== 'number' || d.x < Date.now()) return null;
    return { email: String(d.e), picture: d.p || undefined };
  } catch {
    return null;
  }
}

function getCookie(req: Request, name: string): string {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function setSessionCookie(req: Request, res: Response, value: string, maxAgeSec: number) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.setHeader(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? '; Secure' : ''}`,
  );
}

/** Người dùng của phiên hiện tại (kiểm tra lại Phân quyền mỗi lần, để khóa tài khoản có hiệu lực ngay). */
export function sessionUser(req: Request): AuthUser | null {
  const t = readToken(getCookie(req, COOKIE));
  if (!t) return null;
  const u = findAuthorizedUser(t.email);
  return u ? { ...u, picture: t.picture } : null;
}

// ---------- Xác minh ID token Google ----------
interface GoogleClaims {
  aud: string;
  iss: string;
  exp: string | number;
  email?: string;
  email_verified?: string | boolean;
  hd?: string;
  picture?: string;
  name?: string;
}

/** Xác minh bằng endpoint tokeninfo của Google (Google kiểm tra chữ ký), rồi tự kiểm aud/iss/hạn/email. */
export async function verifyGoogleIdToken(idToken: string): Promise<GoogleClaims> {
  if (!idToken || idToken.length > 4096) throw new Error('Thiếu thông tin đăng nhập Google.');
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(idToken));
  if (!r.ok) throw new Error('Phiên đăng nhập Google không hợp lệ hoặc đã hết hạn.');
  const c = (await r.json()) as GoogleClaims;
  if (c.aud !== GOOGLE_CLIENT_ID) throw new Error('Token không dành cho ứng dụng này.');
  if (c.iss !== 'accounts.google.com' && c.iss !== 'https://accounts.google.com') throw new Error('Nguồn token không hợp lệ.');
  if (Number(c.exp) * 1000 < Date.now()) throw new Error('Phiên đăng nhập Google đã hết hạn.');
  if (!c.email || !(c.email_verified === true || c.email_verified === 'true')) throw new Error('Email Google chưa được xác minh.');
  if (ALLOWED_HD && String(c.hd || '').toLowerCase() !== ALLOWED_HD) {
    throw new Error(`Chỉ chấp nhận tài khoản thuộc tên miền ${ALLOWED_HD}.`);
  }
  return c;
}

// ---------- Route handlers ----------
export function authConfig(_req: Request, res: Response) {
  res.json({ enabled: AUTH_ENABLED, clientId: GOOGLE_CLIENT_ID || null, allowedDomain: ALLOWED_HD || null });
}

export function authMe(req: Request, res: Response) {
  if (!AUTH_ENABLED) return res.json({ enabled: false, user: null });
  const u = sessionUser(req);
  if (!u) return res.status(401).json({ enabled: true, user: null });
  res.json({ enabled: true, user: u });
}

export async function authGoogle(req: Request, res: Response) {
  if (!AUTH_ENABLED) return res.status(400).json({ error: 'Đăng nhập đang tắt (AUTH_DISABLED=true).' });
  if (!GOOGLE_CLIENT_ID) return res.status(503).json({ error: 'Máy chủ chưa cấu hình GOOGLE_CLIENT_ID.' });
  try {
    const claims = await verifyGoogleIdToken(String(req.body?.credential || ''));
    const email = String(claims.email).toLowerCase().trim();
    const u = findAuthorizedUser(email);
    if (!u) {
      return res.status(403).json({
        error: `Tài khoản ${email} không có trong danh sách phân quyền hoặc đã bị khóa. Vui lòng liên hệ quản trị viên.`,
        code: 'not_authorized',
        email,
      });
    }
    setSessionCookie(req, res, makeToken(email, claims.picture), SESSION_HOURS * 3600);
    res.json({ ok: true, user: { ...u, picture: claims.picture } });
  } catch (err) {
    res.status(401).json({ error: err instanceof Error ? err.message : String(err) });
  }
}

export function authLogout(req: Request, res: Response) {
  setSessionCookie(req, res, '', 0);
  res.json({ ok: true });
}
