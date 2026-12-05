import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { API_METHODS, callApi, ensureSeeded, listAvailableUsers } from './server/bhxhCore.js';
import { DEFAULT_ADMIN_EMAIL, runWithUserEmail } from './server/gasShim.ts';
import { AUTH_ENABLED, authConfig, authGoogle, authLogout, authMe, sessionUser } from './server/auth.ts';

async function startServer() {
  ensureSeeded();

  const app = express();
  const PORT = 3000;

  app.set('trust proxy', true);
  app.use(express.json({ limit: '25mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // ---- Đăng nhập Google (bật khi có GOOGLE_CLIENT_ID) ----
  app.get('/api/auth/config', authConfig);
  app.get('/api/auth/me', authMe);
  app.post('/api/auth/google', authGoogle);
  app.post('/api/auth/logout', authLogout);
  if (AUTH_ENABLED) {
    // Mọi API dữ liệu đều cần phiên đăng nhập hợp lệ của tài khoản có trong Phân quyền
    app.use(['/api/users', '/api/rpc'], (req, res, next) => {
      const u = sessionUser(req);
      if (!u) {
        res.status(401).json({ ok: false, error: 'Phiên đăng nhập đã hết hạn hoặc tài khoản không còn quyền truy cập. Vui lòng đăng nhập lại.', code: 'auth_required' });
        return;
      }
      res.locals.userEmail = u.email;
      next();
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
      const data = await runWithUserEmail(String(email), () => callApi(fn, args));
      res.json({ ok: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: msg });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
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
        res.status(404).send('Not built');
      }
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[BHXH] Server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('[BHXH] Fatal startup error:', err);
  process.exit(1);
});
