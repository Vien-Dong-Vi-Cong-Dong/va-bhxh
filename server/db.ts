/**
 * Trình kết nối cơ sở dữ liệu dùng chung – chọn theo DATABASE_URL:
 *   postgres://…  hoặc postgresql://…  → PostgreSQL (Supabase, Neon, Railway, Render…)
 *   mysql://…                          → MySQL / MariaDB (Hostinger, cPanel, PlanetScale…)
 *
 * Toàn bộ dữ liệu ứng dụng là MỘT bản ghi JSON trong bảng bhxh_state (id = 'main') kèm số phiên bản,
 * nên chuyển từ CSDL này sang CSDL khác chỉ là chép một dòng (xem scripts/db-copy.ts).
 */
import mysql from 'mysql2/promise';
import pg from 'pg';

export const TABLE = 'bhxh_state';
export const ROW_ID = 'main';

export interface StoredRow {
  data: unknown;
  version: number;
}

/** Các thao tác trong một giao dịch đang giữ khóa dòng dữ liệu. */
export interface Tx {
  readVersion(): Promise<number | null>;
  readRow(): Promise<StoredRow | null>;
  /** Ghi nếu phiên bản còn khớp; trả về phiên bản mới hoặc null nếu xung đột. */
  write(data: unknown, expectVersion: number): Promise<number | null>;
  insert(data: unknown, version: number): Promise<boolean>;
}

export interface Db {
  kind: 'postgres' | 'mysql';
  init(): Promise<void>;
  /** Chạy fn trong một giao dịch; các máy chủ khác phải chờ tới khi giao dịch kết thúc. */
  transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

const parseData = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

function postgres(url: string): Db {
  const local = /sslmode=disable/.test(url) || /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new pg.Pool({
    connectionString: url,
    ssl: local ? undefined : { rejectUnauthorized: false },
    max: Number(process.env.DATABASE_POOL_MAX || 5),
  });
  const LOCK_KEY = 726_480_211;
  return {
    kind: 'postgres',
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        id text PRIMARY KEY,
        data jsonb NOT NULL,
        version bigint NOT NULL,
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    },
    async transaction(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query('SELECT pg_advisory_xact_lock($1)', [LOCK_KEY]);
        const out = await fn({
          async readVersion() {
            const r = await c.query(`SELECT version FROM ${TABLE} WHERE id = $1`, [ROW_ID]);
            return r.rowCount ? Number(r.rows[0].version) : null;
          },
          async readRow() {
            const r = await c.query(`SELECT data, version FROM ${TABLE} WHERE id = $1`, [ROW_ID]);
            return r.rowCount ? { data: parseData(r.rows[0].data), version: Number(r.rows[0].version) } : null;
          },
          async write(data, expectVersion) {
            const r = await c.query(
              `UPDATE ${TABLE} SET data = $2, version = version + 1, updated_at = now() WHERE id = $1 AND version = $3 RETURNING version`,
              [ROW_ID, JSON.stringify(data), expectVersion],
            );
            return r.rowCount ? Number(r.rows[0].version) : null;
          },
          async insert(data, version) {
            const r = await c.query(
              `INSERT INTO ${TABLE} (id, data, version) VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
              [ROW_ID, JSON.stringify(data), version],
            );
            return !!r.rowCount;
          },
        });
        await c.query('COMMIT');
        return out;
      } catch (err) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

function mysqlDb(url: string): Db {
  const pool = mysql.createPool({
    uri: url,
    connectionLimit: Number(process.env.DATABASE_POOL_MAX || 5),
    charset: 'utf8mb4',
    supportBigNumbers: true,
  });
  const LOCK_NAME = 'bhxh_state_lock';
  return {
    kind: 'mysql',
    async init() {
      await pool.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        id VARCHAR(32) NOT NULL PRIMARY KEY,
        data LONGTEXT NOT NULL,
        version BIGINT NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) DEFAULT CHARSET = utf8mb4`);
    },
    async transaction(fn) {
      const c = await pool.getConnection();
      let locked = false;
      try {
        const [lk] = await c.query('SELECT GET_LOCK(?, 30) AS ok', [LOCK_NAME]);
        if (Number((lk as Array<{ ok: number }>)[0]?.ok) !== 1) throw new Error('Cơ sở dữ liệu đang bận, vui lòng thử lại.');
        locked = true;
        await c.beginTransaction();
        const out = await fn({
          async readVersion() {
            const [rows] = await c.query(`SELECT version FROM ${TABLE} WHERE id = ?`, [ROW_ID]);
            const r = rows as Array<{ version: number | string }>;
            return r.length ? Number(r[0].version) : null;
          },
          async readRow() {
            const [rows] = await c.query(`SELECT data, version FROM ${TABLE} WHERE id = ?`, [ROW_ID]);
            const r = rows as Array<{ data: string; version: number | string }>;
            return r.length ? { data: parseData(r[0].data), version: Number(r[0].version) } : null;
          },
          async write(data, expectVersion) {
            const [res] = await c.query(
              `UPDATE ${TABLE} SET data = ?, version = version + 1 WHERE id = ? AND version = ?`,
              [JSON.stringify(data), ROW_ID, expectVersion],
            );
            return (res as mysql.ResultSetHeader).affectedRows ? expectVersion + 1 : null;
          },
          async insert(data, version) {
            const [res] = await c.query(`INSERT IGNORE INTO ${TABLE} (id, data, version) VALUES (?, ?, ?)`, [
              ROW_ID,
              JSON.stringify(data),
              version,
            ]);
            return !!(res as mysql.ResultSetHeader).affectedRows;
          },
        });
        await c.commit();
        return out;
      } catch (err) {
        await c.rollback().catch(() => undefined);
        throw err;
      } finally {
        if (locked) await c.query('SELECT RELEASE_LOCK(?)', [LOCK_NAME]).catch(() => undefined);
        c.release();
      }
    },
    close: () => pool.end(),
  };
}

export function openDb(url: string): Db {
  if (/^postgres(ql)?:\/\//i.test(url)) return postgres(url);
  if (/^mysql:\/\//i.test(url)) return mysqlDb(url);
  throw new Error('DATABASE_URL phải bắt đầu bằng postgres://, postgresql:// hoặc mysql://');
}
