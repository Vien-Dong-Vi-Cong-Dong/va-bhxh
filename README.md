# Quản lý BHXH – Viễn Đông

Ứng dụng quản lý BHXH gồm:

- **Front End**: React + Vite (`src/`, `index.html`)
- **Back End**: Node.js + Express (`server.ts`, `server/`) – nghiệp vụ, đăng nhập Google, xuất Excel/PDF
- **Cơ sở dữ liệu**: PostgreSQL (dùng chung cho mọi thiết bị, trình duyệt, máy chủ) hoặc file JSON

## Chạy trên máy

```bash
bun install
cp .env.example .env   # điền GOOGLE_CLIENT_ID, SESSION_SECRET, DATABASE_URL…
bun run dev            # http://localhost:3000
```

## Cơ sở dữ liệu

| Biến môi trường | Lưu ở đâu | Khi nào dùng |
| --- | --- | --- |
| `DATABASE_URL=postgres://…` | Bảng `bhxh_state` trong PostgreSQL (tự tạo khi chạy lần đầu) | Chạy thật, nhiều người dùng, mọi nền tảng |
| (để trống) | File `data/bhxh-db.json` (hoặc `DATA_FILE`) | Chạy thử trên máy / 1 máy chủ có ổ đĩa bền vững |

Lần đầu kết nối CSDL trống, dữ liệu trong `data/bhxh-db.json` (gồm danh sách Phân quyền) được đưa lên làm dữ liệu ban đầu.
Mọi thay đổi sau đó (nhân viên, kỳ BHXH, phân quyền…) lưu trong CSDL và mọi người dùng đều thấy ngay.

PostgreSQL có thể lấy miễn phí/giá rẻ ở Supabase, Neon, Railway, Render, Vercel Postgres, hoặc cài trên VPS.

## Hostinger (Node.js) + Supabase

- Hostinger hPanel → Websites → Node.js: kết nối repo GitHub, nhánh `main`, Build command `npm run build`,
  Entry file `dist-server/server.js`, Node 22.
- Biến môi trường (hPanel → Node.js → Environment variables): `NODE_ENV=production`, `DATABASE_URL`
  (Supabase → Project Settings → Database → Connection string, chế độ **Session pooler**, cổng 5432),
  `GOOGLE_CLIENT_ID`, `SESSION_SECRET`.

## Đưa lên nền tảng khác

Ứng dụng cần một nơi chạy Node.js (không phải trang tĩnh):

- **Docker** (VPS Hostinger, Render, Railway, Fly.io, Google Cloud Run…): dùng `Dockerfile` có sẵn.
- **Node.js trực tiếp** (Hostinger Node.js, VPS…):
  ```bash
  bun install && bun run build          # giao diện → dist/, máy chủ → dist-server/server.js
  NODE_ENV=production PORT=3000 node dist-server/server.js
  ```

Biến môi trường cần đặt trên nền tảng: `DATABASE_URL`, `GOOGLE_CLIENT_ID` (hoặc cấu hình Firebase),
`SESSION_SECRET`, và tùy chọn `GOOGLE_ALLOWED_DOMAIN`, `ADMIN_EMAIL`, `PORT`. Xem `.env.example`.

Đăng nhập Google: thêm địa chỉ trang (vd. `https://bhxh.viendong.me`) vào **Authorized JavaScript origins**
của OAuth Client trong Google Cloud Console.
