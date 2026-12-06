/**
 * Bản xem trước web (tĩnh, không cần máy chủ): chạy logic máy chủ ngay trong trình duyệt
 * và chặn các lệnh gọi /api/* để trả kết quả cục bộ. Dữ liệu lưu trong localStorage.
 */
import './env';
import { API_METHODS, callApi, ensureSeeded, listAvailableUsers } from '../server/bhxhCore.js';
import { DEFAULT_ADMIN_EMAIL, runWithUserEmail } from '../server/gasShim.ts';
import vnFontRegularUrl from './fonts/LiberationSans-Regular.ttf?url';
import vnFontBoldUrl from './fonts/LiberationSans-Bold.ttf?url';

// Xuất PDF trong trình duyệt: phông tiếng Việt chỉ tải khi bấm "PDF" lần đầu
let vnFonts: Promise<void> | null = null;
(globalThis as { __loadVnPdfFonts?: () => Promise<void> }).__loadVnPdfFonts = () =>
  (vnFonts ??= Promise.all(
    [vnFontRegularUrl, vnFontBoldUrl].map(async (u) => {
      const r = await fetch(u);
      if (!r.ok) throw new Error('Không tải được phông chữ cho PDF.');
      return new Uint8Array(await r.arrayBuffer());
    }),
  ).then(([regular, bold]) => {
    (globalThis as { __VN_PDF_FONTS?: unknown }).__VN_PDF_FONTS = { regular, bold };
  }).catch((e) => { vnFonts = null; throw e; }));

ensureSeeded();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// ---- Đăng nhập Google trong bản tĩnh ----
// Không có máy chủ nên chỉ kiểm tra được nội dung token (aud, hạn, email đã xác minh) và danh sách Phân quyền
// lưu trên trình duyệt – đủ để chặn người lạ ở bản demo, KHÔNG thay thế xác thực phía máy chủ.
const CLIENT_ID = String(import.meta.env.VITE_GOOGLE_CLIENT_ID || '').trim();
// Bắt buộc đăng nhập; chỉ tắt khi build với VITE_AUTH_DISABLED=true (bản xem trước nội bộ)
const AUTH_ON = String(import.meta.env.VITE_AUTH_DISABLED || '').toLowerCase() !== 'true';
const SKEY = 'vd.preview.session';
const authorized = (email: string) => listAvailableUsers().find((u: { email: string }) => u.email === email.toLowerCase().trim()) || null;
function sessionEmail(): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(SKEY) || 'null');
    return s && s.x > Date.now() && authorized(s.e) ? s.e : null;
  } catch { return null; }
}
function decodeJwt(t: string): Record<string, unknown> {
  const p = String(t).split('.')[1] || '';
  const json = decodeURIComponent(atob(p.replace(/-/g, '+').replace(/_/g, '/')).split('').map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
  return JSON.parse(json);
}

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const a = url.match(/\/api\/auth\/(config|me|google|logout)/);
  if (a) {
    if (a[1] === 'config') return json(200, { enabled: AUTH_ON, clientId: CLIENT_ID || null, allowedDomain: null });
    if (a[1] === 'logout') { sessionStorage.removeItem(SKEY); return json(200, { ok: true }); }
    if (a[1] === 'me') {
      const e = sessionEmail();
      return e ? json(200, { enabled: true, user: authorized(e) }) : json(401, { enabled: true, user: null });
    }
    try {
      const c = decodeJwt(JSON.parse(String(init?.body || '{}')).credential);
      if (!CLIENT_ID || c.aud !== CLIENT_ID || Number(c.exp) * 1000 < Date.now() || !c.email_verified) throw new Error('Phiên đăng nhập Google không hợp lệ.');
      const u = authorized(String(c.email));
      if (!u) return json(403, { error: `Tài khoản ${c.email} không có trong danh sách phân quyền hoặc đã bị khóa. Vui lòng liên hệ quản trị viên.`, code: 'not_authorized', email: c.email });
      sessionStorage.setItem(SKEY, JSON.stringify({ e: u.email, x: Date.now() + 12 * 3600_000 }));
      return json(200, { ok: true, user: { ...u, picture: c.picture } });
    } catch (err) {
      return json(401, { error: err instanceof Error ? err.message : String(err) });
    }
  }
  const m = url.match(/\/api\/(rpc\/([^?#]+)|users|health)/);
  if (!m) return realFetch(input, init);
  if (m[1] === 'health') return json(200, { status: 'ok' });
  const sess = AUTH_ON ? sessionEmail() : null;
  if (AUTH_ON && !sess) return json(401, { ok: false, error: 'Vui lòng đăng nhập lại.', code: 'auth_required' });
  if (m[1] === 'users') return json(200, { users: AUTH_ON ? [] : listAvailableUsers(), defaultEmail: DEFAULT_ADMIN_EMAIL });
  const fn = decodeURIComponent(m[2]);
  if (!Object.prototype.hasOwnProperty.call(API_METHODS, fn)) return json(404, { error: `Không tìm thấy chức năng "${fn}".` });
  const headers = new Headers(init?.headers);
  const email = sess || headers.get('X-User-Email') || DEFAULT_ADMIN_EMAIL;
  let args: unknown[] = [];
  try { args = JSON.parse(String(init?.body || '{}')).args || []; } catch { /* ignore */ }
  try {
    const data = await runWithUserEmail(String(email), () => callApi(fn, args));
    return json(200, { ok: true, data });
  } catch (err) {
    return json(400, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
};

import('../src/main.tsx');
