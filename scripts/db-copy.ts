/**
 * Chép toàn bộ dữ liệu BHXH từ CSDL này sang CSDL khác (vd: MySQL của Hostinger → Supabase).
 *
 *   FROM_URL="mysql://…" TO_URL="postgresql://…" npm run db:copy
 *
 * Thêm --force để ghi đè khi CSDL đích đã có dữ liệu. Sau khi chép xong, đổi DATABASE_URL của
 * ứng dụng sang TO_URL rồi khởi động lại.
 */
import 'dotenv/config';
import { openDb } from '../server/db.ts';

const from = (process.env.FROM_URL || '').trim();
const to = (process.env.TO_URL || '').trim();
const force = process.argv.includes('--force');
if (!from || !to) {
  console.error('Cần đặt FROM_URL và TO_URL (chuỗi kết nối postgres://, postgresql:// hoặc mysql://).');
  process.exit(1);
}

const src = openDb(from);
const dst = openDb(to);
try {
  const row = await src.transaction((tx) => tx.readRow());
  if (!row) throw new Error('CSDL nguồn chưa có dữ liệu.');
  await dst.init();
  await dst.transaction(async (tx) => {
    const existing = await tx.readRow();
    if (!existing) {
      await tx.insert(row.data, row.version);
    } else if (!force) {
      throw new Error('CSDL đích đã có dữ liệu. Chạy lại với --force để ghi đè.');
    } else if ((await tx.write(row.data, existing.version)) === null) {
      throw new Error('Không ghi được vào CSDL đích.');
    }
  });
  console.log(`Đã chép dữ liệu (phiên bản ${row.version}) từ ${src.kind} sang ${dst.kind}.`);
} catch (err) {
  console.error('Lỗi:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
} finally {
  await src.close();
  await dst.close();
}
