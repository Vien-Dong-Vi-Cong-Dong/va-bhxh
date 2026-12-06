/**
 * Lưu trữ dữ liệu dùng chung cho mọi thiết bị / trình duyệt.
 *
 * - DATABASE_URL = postgres://… (Supabase…) hoặc mysql://… (MySQL của Hostinger…): toàn bộ dữ liệu nằm trong
 *   CSDL (bảng bhxh_state, xem server/db.ts). Mọi thiết bị, trình duyệt và máy chủ đều thấy cùng một dữ liệu.
 * - Không có DATABASE_URL: lưu vào file data/bhxh-db.json (hoặc DATA_FILE) trên máy chủ – chỉ để chạy thử.
 *
 * Mỗi yêu cầu chạy trong một giao dịch có khóa để các máy chủ lần lượt xử lý: nạp bản mới nhất nếu nơi khác
 * đã ghi (so sánh số phiên bản), chạy nghiệp vụ, rồi ghi lại nếu có thay đổi.
 */
import { openDb, type Db, type Tx } from './db.ts';
import { exportState, importState, isStateDirty, markStateClean, useExternalStorage } from './gasShim.ts';

let db: Db | null = null;
let version = 0;
let onReload: (() => void) | null = null;

export const storageKind = (): 'postgres' | 'mysql' | 'file' => db?.kind || 'file';

/**
 * Khởi tạo lưu trữ: tạo bảng nếu chưa có; nếu bảng trống thì đưa dữ liệu hiện có
 * (file data/bhxh-db.json hoặc dữ liệu mẫu do seed() tạo) lên làm dữ liệu ban đầu.
 */
export async function initStorage(opts: { seed: () => void; onReload?: () => void }): Promise<void> {
  onReload = opts.onReload || null;
  const url = (process.env.DATABASE_URL || '').trim();
  if (!url) {
    opts.seed();
    console.log('[BHXH] Lưu trữ: file JSON trên máy chủ (đặt DATABASE_URL để dùng cơ sở dữ liệu dùng chung).');
    return;
  }
  db = openDb(url);
  useExternalStorage();
  await db.init();
  await db.transaction(async (tx) => {
    const row = await tx.readRow();
    if (row) {
      load(row.data, row.version);
      return;
    }
    opts.seed(); // dùng dữ liệu đã nạp từ file (nếu có) hoặc tạo dữ liệu mẫu
    await tx.insert(exportState(), 1);
    version = 1;
    markStateClean();
  });
  console.log(`[BHXH] Lưu trữ: ${db.kind === 'mysql' ? 'MySQL' : 'PostgreSQL'} (dữ liệu dùng chung).`);
}

function load(data: unknown, v: number) {
  importState(data as Parameters<typeof importState>[0]);
  version = v;
  onReload?.();
}

/** Nạp bản mới nhất nếu nơi khác đã ghi. */
async function refresh(tx: Tx): Promise<void> {
  const latest = await tx.readVersion();
  if (latest === null || (latest === version && !isStateDirty())) return;
  const row = await tx.readRow();
  if (row) load(row.data, row.version);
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
    if (!db) return fn(); // lưu file: gasShim tự ghi
    try {
      return await db.transaction(async (tx) => {
        await refresh(tx);
        const out = await fn();
        if (isStateDirty()) {
          const v = await tx.write(exportState(), version);
          if (v === null) throw new Error('Dữ liệu vừa được thay đổi ở nơi khác, vui lòng thử lại.');
          version = v;
          markStateClean();
        }
        return out;
      });
    } catch (err) {
      // Bỏ thay đổi dở dang: lần sau sẽ nạp lại bản trong CSDL
      if (isStateDirty()) version = -1;
      throw err;
    }
  });
}
