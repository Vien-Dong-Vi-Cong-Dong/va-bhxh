// Lưu "cơ sở dữ liệu" của bản xem trước vào localStorage của trình duyệt (dữ liệu mẫu ban đầu lấy từ data/bhxh-db.json).
import seed from '../../data/bhxh-db.json';

const KEY = 'vd.preview.db';
const isDb = (p: string) => String(p).endsWith('bhxh-db.json');
let memory: string | null = null;

function read(): string {
  try {
    const v = localStorage.getItem(KEY);
    if (v) return v;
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
