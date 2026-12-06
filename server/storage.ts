/**
 * Lưu trữ dữ liệu dùng chung cho mọi thiết bị / trình duyệt.
 *
 * - Có biến môi trường DATABASE_URL (postgres://…): toàn bộ dữ liệu lưu trong PostgreSQL – dùng được với
 *   Supabase, Neon, Railway, Render, Vercel Postgres, Postgres trên VPS… Nhiều máy chủ chạy song song vẫn thấy
 *   cùng một dữ liệu.
 * - Không có DATABASE_URL: lưu vào file data/bhxh-db.json (hoặc DATA_FILE) trên máy chủ – hợp với 1 máy chủ
 *   có ổ đĩa bền vững (VPS, Hostinger Node.js, Docker có volume).
 *
 * Dữ liệu là một tài liệu JSON (các "sheet" + thuộc tính). Mỗi yêu cầu chạy trong một giao dịch có khóa
 * (pg_advisory_xact_lock) để các máy chủ lần lượt xử lý: nạp bản mới nhất nếu máy chủ khác đã ghi (so sánh số
 * phiên bản), chạy nghiệp vụ, rồi ghi lại nếu có thay đổi.
 */
import pg from 'pg';
import { exportState, importState, isStateDirty, markStateClean, useExternalStorage } from './gasShim.ts';

const TABLE = 'bhxh_state';
const ROW_ID = 'main';
const LOCK_KEY = 726_480_211; // khóa dùng chung giữa các máy chủ

export class StorageConflictError extends Error {}

let pool: pg.Pool | null = null;
let version = 0;
let onReload: (() => void) | null = null;

export const storageKind = (): 'postgres' | 'file' => (pool ? 'postgres' : 'file');

/**
 * Khởi tạo lưu trữ. Với Postgres: tạo bảng nếu chưa có; nếu bảng trống thì đưa dữ liệu hiện có
 * (file data/bhxh-db.json hoặc dữ liệu mẫu do seed() tạo) lên làm dữ liệu ban đầu.
 */
export async function initStorage(opts: { seed: () => void; onReload?: () => void }): Promise<void> {
  onReload = opts.onReload || null;
  const url = process.env.DATABASE_URL;
  if (!url) {
    opts.seed();
    console.log('[BHXH] Lưu trữ: file JSON trên máy chủ (đặt DATABASE_URL để dùng PostgreSQL dùng chung).');
    return;
  }
  const ssl = /sslmode=disable/.test(url) || /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? undefined : { rejectUnauthorized: false };
  pool = new pg.Pool({ connectionString: url, ssl, max: Number(process.env.DATABASE_POOL_MAX || 5) });
  useExternalStorage();
  await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
    id text PRIMARY KEY,
    data jsonb NOT NULL,
    version bigint NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`);
  const r = await pool.query(`SELECT data, version FROM ${TABLE} WHERE id = $1`, [ROW_ID]);
  if (r.rowCount) {
    importState(r.rows[0].data);
    version = Number(r.rows[0].version);
    onReload?.();
  } else {
    opts.seed(); // dùng dữ liệu đã nạp từ file (nếu có) hoặc tạo dữ liệu mẫu
    const ins = await pool.query(
      `INSERT INTO ${TABLE} (id, data, version) VALUES ($1, $2, 1) ON CONFLICT (id) DO NOTHING RETURNING version`,
      [ROW_ID, JSON.stringify(exportState())],
    );
    if (ins.rowCount) {
      version = 1;
      markStateClean();
    } else {
      await refresh(); // máy chủ khác vừa khởi tạo trước
    }
  }
  console.log('[BHXH] Lưu trữ: PostgreSQL (dữ liệu dùng chung).');
}

/** Nạp bản mới nhất nếu máy chủ khác đã ghi. */
async function refresh(db: pg.Pool | pg.PoolClient | null = pool): Promise<void> {
  if (!db) return;
  const v = await db.query(`SELECT version FROM ${TABLE} WHERE id = $1`, [ROW_ID]);
  const latest = Number(v.rows[0]?.version || 0);
  if (latest === version && !isStateDirty()) return;
  const r = await db.query(`SELECT data, version FROM ${TABLE} WHERE id = $1`, [ROW_ID]);
  if (!r.rowCount) return;
  importState(r.rows[0].data);
  version = Number(r.rows[0].version);
  onReload?.();
}

/** Ghi lại nếu có thay đổi. */
async function save(db: pg.Pool | pg.PoolClient | null = pool): Promise<void> {
  if (!db || !isStateDirty()) return;
  const r = await db.query(
    `UPDATE ${TABLE} SET data = $2, version = version + 1, updated_at = now() WHERE id = $1 AND version = $3 RETURNING version`,
    [ROW_ID, JSON.stringify(exportState()), version],
  );
  if (!r.rowCount) throw new StorageConflictError('Dữ liệu vừa được thay đổi ở nơi khác.');
  version = Number(r.rows[0].version);
  markStateClean();
}

// Chạy tuần tự từng yêu cầu trong một máy chủ để không lẫn dữ liệu giữa các thao tác
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

/** Chạy một thao tác trên dữ liệu mới nhất rồi lưu kết quả (nếu có thay đổi). */
export function withData<T>(fn: () => T | Promise<T>): Promise<T> {
  return exclusive(async () => {
    if (!pool) return fn(); // lưu file: gasShim tự ghi
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
      await refresh(client);
      const out = await fn();
      await save(client);
      await client.query('COMMIT');
      return out;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      // Bỏ thay đổi dở dang: lần sau sẽ nạp lại bản trong CSDL
      if (isStateDirty()) version = -1;
      throw err;
    } finally {
      client.release();
    }
  });
}
