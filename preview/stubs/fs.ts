// Lưu "cơ sở dữ liệu" của bản xem trước vào localStorage của trình duyệt (dữ liệu mẫu ban đầu lấy từ data/bhxh-db.json).
import seed from '../../data/bhxh-db.json';

const KEY = 'vd.preview.db';
const isDb = (p: string) => String(p).endsWith('bhxh-db.json');
let memory: string | null = null;

const PQ = 'Phân quyền';
type Db = { sheets: Record<string, unknown[][]> };

/** Thêm vào dữ liệu đã lưu các tài khoản Phân quyền có trong dữ liệu gốc mà trình duyệt chưa có
 *  (vd: Admin mới được thêm sau khi người dùng đã mở bản cũ). Không ghi đè dòng đã có. */
function mergeSeedPermissions(stored: string): string {
  try {
    const db = JSON.parse(stored) as Db;
    const cur = db.sheets?.[PQ];
    const base = (seed as unknown as Db).sheets?.[PQ];
    if (!Array.isArray(cur) || !Array.isArray(base)) return stored;
    const have = new Set(cur.slice(1).map((r) => String(r[0] || '').toLowerCase().trim()));
    const missing = base.slice(1).filter((r) => !have.has(String(r[0] || '').toLowerCase().trim()));
    if (!missing.length) return stored;
    cur.push(...missing.map((r) => [...r]));
    return JSON.stringify(db);
  } catch {
    return stored;
  }
}

function read(): string {
  try {
    const v = localStorage.getItem(KEY);
    if (v) return mergeSeedPermissions(v);
  } catch { /* ignore */ }
  return memory ?? JSON.stringify(seed);
}

const fs = {
  existsSync: (p: string) => isDb(p),
  readFileSync: (p: string) => {
    if (isDb(p)) return read();
    throw new Error('Không hỗ trợ trong bản xem trước: ' + p);
  },
  writeFileSync: (p: string, data: string) => {
    if (!isDb(p)) return;
    memory = data;
    try { localStorage.setItem(KEY, data); } catch { /* ignore */ }
  },
  mkdirSync: () => undefined,
};
export const { existsSync, readFileSync, writeFileSync, mkdirSync } = fs;
export function resetPreviewDb() {
  memory = null;
  try { localStorage.removeItem(KEY); } catch { /* ignore */ }
}
export default fs;
