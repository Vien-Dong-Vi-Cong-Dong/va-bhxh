/**
 * Xóa dữ liệu mẫu (7 nhân viên NV001–NV007 cùng dữ liệu kỳ, kết quả tính, truy thu và yêu cầu mở khóa của họ)
 * khỏi cơ sở dữ liệu đang chạy – chạy một lần khi máy chủ khởi động.
 *
 * Chỉ xóa dòng khớp ĐÚNG Mã NV + Họ và tên của nhân viên mẫu, nên nhân viên thật có trùng mã (vd. NV001)
 * nhưng khác tên vẫn được giữ nguyên.
 */
import { exportState, touchState } from './gasShim.ts';
import { withData } from './storage.ts';

const PROP = 'SAMPLE_CLEANUP_V1';
const SAMPLE_NV: Record<string, string> = {
  NV001: 'Phạm Quốc Anh',
  NV002: 'Lê Thu Hương',
  NV003: 'Nguyễn Minh Nhập',
  NV004: 'Trần Bảo Ngọc',
  NV005: 'Kenji Takahashi',
  NV006: 'Vũ Văn Bình',
  NV007: 'Đỗ Lan Phương',
};
const SHEETS = ['Danh sách nhân viên', 'Dữ liệu kỳ', 'Kết quả tính', 'Truy thu - Thoái thu', 'Yêu cầu mở khóa NV'];

function stamp(): string {
  const d = new Date(Date.now() + 7 * 3600_000); // giờ Việt Nam
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

export async function removeSampleData(onChanged: () => void): Promise<void> {
  await removeSampleEmployees(onChanged);
  await removeSamplePeriods(onChanged);
}

async function removeSampleEmployees(onChanged: () => void): Promise<void> {
  await withData(() => {
    const state = exportState();
    if (state.properties[PROP] === '1') return;
    const removed: string[] = [];
    for (const name of SHEETS) {
      const rows = state.sheets[name];
      if (!Array.isArray(rows) || rows.length < 2) continue;
      const header = rows[0].map((h) => String(h).trim());
      const iMa = header.indexOf('Mã NV');
      const iTen = header.indexOf('Họ và tên');
      if (iMa < 0 || iTen < 0) continue;
      const keep = rows.filter((r, i) => {
        if (i === 0) return true;
        const ma = String(r[iMa] ?? '').trim();
        return !(SAMPLE_NV[ma] && SAMPLE_NV[ma] === String(r[iTen] ?? '').trim());
      });
      if (keep.length !== rows.length) {
        removed.push(`${name}: ${rows.length - keep.length}`);
        rows.splice(0, rows.length, ...keep); // giữ nguyên mảng để các tham chiếu khác vẫn đúng
      }
    }
    state.properties[PROP] = '1';
    if (removed.length) {
      state.properties.dataVer = Date.now().toString(36) + 'clean';
      const log = state.sheets['Nhật ký'];
      if (Array.isArray(log)) log.push([stamp(), 'hệ thống', 'Xóa dữ liệu mẫu', removed.join('; ')]);
      onChanged();
      console.log(`[BHXH] Đã xóa dữ liệu mẫu – ${removed.join('; ')}`);
    }
    touchState();
  });
}

/**
 * Xóa các kỳ BHXH mẫu (do tài khoản mẫu admin@congty.vn tạo). Kỳ nào đã có dữ liệu thật
 * (Dữ liệu kỳ, Kết quả tính, Truy thu – Thoái thu) thì giữ lại.
 */
const PROP_KY = 'SAMPLE_CLEANUP_KY_V1';
const SAMPLE_CREATOR = 'admin@congty.vn';
const KY_DATA_SHEETS = ['Dữ liệu kỳ', 'Kết quả tính', 'Truy thu - Thoái thu'];

async function removeSamplePeriods(onChanged: () => void): Promise<void> {
  await withData(() => {
    const state = exportState();
    if (state.properties[PROP_KY] === '1') return;
    const used = new Set<string>();
    for (const name of KY_DATA_SHEETS) {
      const rows = state.sheets[name];
      if (!Array.isArray(rows) || rows.length < 2) continue;
      const cols = rows[0].map((h, i) => (String(h).trim().startsWith('Kỳ') ? i : -1)).filter((i) => i >= 0);
      for (const r of rows.slice(1)) for (const i of cols) used.add(String(r[i] ?? '').trim());
    }
    const rows = state.sheets['Kỳ BHXH'];
    const removed: string[] = [];
    if (Array.isArray(rows) && rows.length > 1) {
      const header = rows[0].map((h) => String(h).trim());
      const iKy = header.indexOf('Kỳ');
      const iTao = header.indexOf('Người tạo');
      if (iKy >= 0 && iTao >= 0) {
        const keep = rows.filter((r, i) => {
          if (i === 0) return true;
          const ky = String(r[iKy] ?? '').trim();
          const sample = String(r[iTao] ?? '').trim().toLowerCase() === SAMPLE_CREATOR && !used.has(ky);
          if (sample) removed.push(ky);
          return !sample;
        });
        rows.splice(0, rows.length, ...keep);
      }
    }
    state.properties[PROP_KY] = '1';
    if (removed.length) {
      state.properties.dataVer = Date.now().toString(36) + 'cleanky';
      const log = state.sheets['Nhật ký'];
      if (Array.isArray(log)) log.push([stamp(), 'hệ thống', 'Xóa kỳ BHXH mẫu', removed.join(', ')]);
      onChanged();
      console.log(`[BHXH] Đã xóa kỳ BHXH mẫu: ${removed.join(', ')}`);
    }
    touchState();
  });
}
