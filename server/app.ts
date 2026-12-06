import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { API_METHODS, callApi, ensureSeeded, listAvailableUsers, resetMemos } from './bhxhCore.js';
import { DEFAULT_ADMIN_EMAIL, runWithUserEmail } from './gasShim.ts';
import { AUTH_ENABLED, authConfig, authGoogle, authLogout, authMe, sessionUser, verifyCsrf } from './auth.ts';
import { initStorage, withData } from './storage.ts';
import { syncCatalogs } from './catalogSync.ts';
import { removeSampleData } from './sampleCleanup.ts';

/**
 * Chạy phần còn lại của yêu cầu trên dữ liệu mới nhất; giữ câu trả lời (res.json) lại cho tới khi
 * thay đổi (nếu có) đã được lưu vào CSDL.
 */
function withFreshData(req: Request, res: Response, next: NextFunction) {
  const realJson = res.json.bind(res);
  withData(
    () =>
      new Promise<{ status: number; body: unknown }>((resolve) => {
        res.json = ((body: unknown) => {
          resolve({ status: res.statusCode, body });
          return res;
        }) as Response['json'];
        // Phòng khi bộ xử lý trả lời bằng cách khác res.json (hoặc báo lỗi) – không giữ hàng đợi mãi
        res.once('finish', () => resolve({ status: -1, body: null }));
        next();
      }),
  )
    .then(({ status, body }) => {
      res.json = realJson;
      if (status < 0 || res.headersSent) return;
      res.status(status);
      realJson(body);
    })
    .catch((err) => {
      res.json = realJson;
      res.status(500);
      realJson({ ok: false, error: err instanceof Error ? err.message : String(err) });
    });
}

export async function createApp(opts: { serveClient?: boolean } = {}) {
  await initStorage({ seed: ensureSeeded, onReload: resetMemos });
  await syncCatalogs(resetMemos);
  await removeSampleData(resetMemos);

  const app = express();

  app.set('trust proxy', true);
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // ---- Đăng nhập Google (Firebase Auth hoặc GOOGLE_CLIENT_ID) ----
  app.get('/__/auth/handler', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="vi">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Xác thực Google · Quản lý BHXH</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; display: grid; place-items: center; min-height: 100vh; margin: 0; background: #f7f8f7; color: #1a2420; padding: 20px; text-align: center; }
    .box { max-width: 380px; background: #fff; border: 1px solid #e6eae7; border-radius: 16px; padding: 24px; box-shadow: 0 8px 24px rgba(16,24,20,.08); }
  </style>
</head>
<body>
  <div class="box" id="msg">Đang hoàn tất đăng nhập Google…</div>
  <script>
    (function () {
      var msgEl = document.getElementById('msg');
      var hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      var query = new URLSearchParams(window.location.search);
      var idToken = hash.get('id_token') || '';
      var state = hash.get('state') || query.get('state') || '';
      var err = hash.get('error_description') || hash.get('error') || query.get('error_description') || query.get('error') || '';
      var payload = { type: 'vd-google-oauth', idToken: idToken, state: state, error: err };
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage(payload, window.location.origin);
          msgEl.textContent = err ? ('Đăng nhập không thành công: ' + err) : 'Đã xác thực xong. Cửa sổ này sẽ tự đóng…';
          setTimeout(function () { window.close(); }, 350);
          return;
        } catch (e) {}
      }
      msgEl.textContent = err
        ? ('Đăng nhập không thành công: ' + err)
        : 'Không thể gửi kết quả về cửa sổ chính (trình duyệt đã tách cửa sổ). Hãy đóng tab này và mở ứng dụng ở tab mới để đăng nhập.';
    })();
  </script>
</body>
</html>`);
  });
  app.get('/api/auth/config', authConfig);
  // Các API còn lại đọc/ghi dữ liệu: luôn làm việc trên bản mới nhất trong CSDL và lưu lại trước khi trả lời
  app.use(['/api/auth/me', '/api/auth/google', '/api/auth/logout', '/api/users'], withFreshData);
  app.get('/api/auth/me', authMe);
  app.post('/api/auth/google', verifyCsrf, authGoogle);
  app.post('/api/auth/logout', verifyCsrf, authLogout);
  if (AUTH_ENABLED) {
    // Mọi API dữ liệu đều cần phiên đăng nhập hợp lệ của tài khoản có trong Phân quyền
    app.use(['/api/users', '/api/rpc'], verifyCsrf, (req, res, next) => {
      // /api/users đã chạy trong withFreshData; /api/rpc thì nạp bản Phân quyền mới nhất trước khi kiểm tra
      const check = () => sessionUser(req);
      const pending = req.baseUrl.startsWith('/api/rpc') ? withData(check) : Promise.resolve(check());
      pending
        .then((u) => {
          if (!u) {
            res.status(401).json({ ok: false, error: 'Phiên đăng nhập đã hết hạn hoặc tài khoản không còn quyền truy cập. Vui lòng đăng nhập lại.', code: 'auth_required' });
            return;
          }
          res.locals.userEmail = u.email;
          next();
        })
        .catch(next);
    });
  }

  app.get('/api/users', (_req, res) => {
    try {
      res.json({
        // Khi đã bật đăng nhập Google thì không cho chuyển tài khoản thử quyền
        users: AUTH_ENABLED ? [] : listAvailableUsers(),
        defaultEmail: DEFAULT_ADMIN_EMAIL,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/rpc/:fn', async (req, res) => {
    const fn = String(req.params.fn || '');
    if (!Object.prototype.hasOwnProperty.call(API_METHODS, fn)) {
      res.status(404).json({ error: `Không tìm thấy chức năng "${fn}".` });
      return;
    }
    const headerEmail = req.headers['x-user-email'];
    // Đã bật đăng nhập: chỉ tin email của phiên (bỏ qua header X-User-Email do trình duyệt gửi)
    const email = AUTH_ENABLED
      ? String(res.locals.userEmail)
      : (Array.isArray(headerEmail) ? headerEmail[0] : headerEmail) || DEFAULT_ADMIN_EMAIL;
    const args = Array.isArray(req.body?.args) ? req.body.args : [];

    try {
      const data = await withData(() => runWithUserEmail(String(email), () => callApi(fn, args)));
      res.json({ ok: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  if (opts.serveClient === false) return app;
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const idx = path.join(distDir, 'index.html');
      if (fs.existsSync(idx)) {
        res.sendFile(idx);
      } else {
        res.status(404).send('Chưa build giao diện: chạy "npm run build".');
      }
    });
  }
  return app;
}
