/**
 * Đồng bộ danh mục từ data/bhxh-db.json (đi kèm mã nguồn) vào cơ sở dữ liệu đang chạy.
 *
 * Các bảng Khoản trích đóng, Mã phân loại, Tỉ lệ Công đoàn được quản lý trong mã nguồn: khi nội dung của chúng
 * trong data/bhxh-db.json thay đổi (vd. đồng bộ theo BHXH Khánh Hội), lần khởi động sau máy chủ sẽ ghi đè
 * đúng 3 bảng này trong CSDL – một lần cho mỗi phiên bản danh mục. Nhân viên, kỳ BHXH, phân quyền… giữ nguyên.
 * Sửa tay trong Thiết lập vẫn được giữ cho tới khi danh mục trong mã nguồn đổi lần nữa.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { exportState, touchState } from './gasShim.ts';
import { withData } from './storage.ts';

export const CATALOG_SHEETS = ['Khoản trích đóng', 'Mã phân loại', 'Tỉ lệ Công đoàn'];
const PROP = 'CATALOG_SYNC';

function stamp(): string {
  const d = new Date(Date.now() + 7 * 3600_000); // giờ Việt Nam
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export async function syncCatalogs(onChanged: () => void): Promise<void> {
  const file = path.resolve(process.cwd(), 'data/bhxh-db.json');
  if (!fs.existsSync(file)) return;
  const seed = JSON.parse(fs.readFileSync(file, 'utf8')) as { sheets?: Record<string, unknown[][]> };
  const catalogs = CATALOG_SHEETS.filter((n) => Array.isArray(seed.sheets?.[n])).map((n) => [n, seed.sheets![n]] as const);
  if (!catalogs.length) return;
  const hash = crypto.createHash('sha256').update(JSON.stringify(catalogs)).digest('hex').slice(0, 16);

  await withData(() => {
    const state = exportState();
    if (state.properties[PROP] === hash) return;
    const changed = catalogs.filter(([n, rows]) => JSON.stringify(state.sheets[n]) !== JSON.stringify(rows));
    for (const [n, rows] of changed) {
      state.sheets[n] = JSON.parse(JSON.stringify(rows));
      if (!state.sheetOrder.includes(n)) state.sheetOrder.push(n);
    }
    state.properties[PROP] = hash;
    if (changed.length) {
      // Đổi phiên bản dữ liệu để bộ nhớ tạm các báo cáo tính lại theo danh mục mới
      state.properties.dataVer = Date.now().toString(36) + 'cat';
      const log = state.sheets['Nhật ký'];
      if (Array.isArray(log)) log.push([stamp(), 'hệ thống', 'Đồng bộ danh mục', changed.map(([n]) => n).join(', ')]);
      onChanged();
      console.log(`[BHXH] Đã đồng bộ danh mục từ mã nguồn: ${changed.map(([n]) => n).join(', ')}`);
    }
    touchState();
  });
}
