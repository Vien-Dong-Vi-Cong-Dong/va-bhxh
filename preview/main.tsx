/**
 * Bản xem trước web (tĩnh, không cần máy chủ): chạy logic máy chủ ngay trong trình duyệt
 * và chặn các lệnh gọi /api/* để trả kết quả cục bộ. Dữ liệu lưu trong localStorage.
 */
import './env';
import { API_METHODS, callApi, ensureSeeded, listAvailableUsers } from '../server/bhxhCore.js';
import { DEFAULT_ADMIN_EMAIL, runWithUserEmail } from '../server/gasShim.ts';

ensureSeeded();

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const realFetch = window.fetch.bind(window);
window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const m = url.match(/\/api\/(rpc\/([^?#]+)|users|health)/);
  if (!m) return realFetch(input, init);
  if (m[1] === 'health') return json(200, { status: 'ok' });
  if (m[1] === 'users') return json(200, { users: listAvailableUsers(), defaultEmail: DEFAULT_ADMIN_EMAIL });
  const fn = decodeURIComponent(m[2]);
  if (!Object.prototype.hasOwnProperty.call(API_METHODS, fn)) return json(404, { error: `Không tìm thấy chức năng "${fn}".` });
  const headers = new Headers(init?.headers);
  const email = headers.get('X-User-Email') || DEFAULT_ADMIN_EMAIL;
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
