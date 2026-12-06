import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import * as XLSX from 'xlsx';

export const DEFAULT_ADMIN_EMAIL = 'admin@congty.vn';

const userContext = new AsyncLocalStorage<{ email: string }>();

export function runWithUserEmail<T>(email: string, fn: () => T): T {
  const normalized = String(email || DEFAULT_ADMIN_EMAIL).toLowerCase().trim() || DEFAULT_ADMIN_EMAIL;
  return userContext.run({ email: normalized }, fn);
}

export function getCurrentUserEmail(): string {
  return userContext.getStore()?.email || DEFAULT_ADMIN_EMAIL;
}

// Có thể đổi vị trí file dữ liệu bằng biến môi trường DATA_FILE (vd: /var/data/bhxh-db.json trên ổ đĩa bền vững)
const DB_FILE = path.resolve(process.cwd(), process.env.DATA_FILE || 'data/bhxh-db.json');
const DATA_DIR = path.dirname(DB_FILE);

interface PersistedState {
  sheets: Record<string, unknown[][]>;
  sheetOrder: string[];
  properties: Record<string, string>;
}

const state: PersistedState = {
  sheets: {},
  sheetOrder: [],
  properties: {},
};

// Dữ liệu ban đầu đi kèm mã nguồn – dùng khi file dữ liệu (DATA_FILE) hoặc CSDL còn trống
const SEED_FILE = path.resolve(process.cwd(), 'data/bhxh-db.json');

function loadPersistedState(): void {
  try {
    const src = fs.existsSync(DB_FILE) ? DB_FILE : fs.existsSync(SEED_FILE) ? SEED_FILE : null;
    if (src) {
      const raw = fs.readFileSync(src, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      if (parsed && typeof parsed === 'object') {
        state.sheets = parsed.sheets || {};
        state.sheetOrder = parsed.sheetOrder || Object.keys(state.sheets);
        state.properties = parsed.properties || {};
      }
    }
  } catch (err) {
    console.warn('[BHXH] Could not load persisted state, starting fresh:', err);
  }
}

loadPersistedState();

// ---- Lưu trữ ----
// Mặc định ghi ra file data/bhxh-db.json. Khi dùng cơ sở dữ liệu ngoài (Postgres – xem server/storage.ts)
// thì chỉ đánh dấu "có thay đổi"; storage.ts sẽ ghi vào CSDL sau mỗi yêu cầu.
let fileMode = true;
let dirty = false;

export function useExternalStorage(): void {
  fileMode = false;
}
export function isStateDirty(): boolean {
  return dirty;
}
export function markStateClean(): void {
  dirty = false;
}
/** Báo đã sửa trực tiếp state (vd. đồng bộ danh mục) để được lưu lại. */
export function touchState(): void {
  schedulePersist();
}
export function exportState(): PersistedState {
  return state;
}
export function importState(data: Partial<PersistedState> | null | undefined): void {
  state.sheets = data?.sheets || {};
  state.sheetOrder = data?.sheetOrder || Object.keys(state.sheets);
  state.properties = data?.properties || {};
  dirty = false;
  memCache.clear();
}

let saveTimer: NodeJS.Timeout | null = null;
export function persistStateNow(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!fileMode) return;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    fs.writeFileSync(DB_FILE, JSON.stringify(state), 'utf8');
    dirty = false;
  } catch (err) {
    console.warn('[BHXH] Failed to persist state:', err);
  }
}

function schedulePersist(): void {
  dirty = true;
  if (!fileMode || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persistStateNow();
  }, 50);
}

function parseColLetters(letters: string): number {
  let n = 0;
  const up = letters.toUpperCase();
  for (let i = 0; i < up.length; i++) {
    n = n * 26 + (up.charCodeAt(i) - 64);
  }
  return n;
}

function parseA1(a1: string, maxRows: number, maxCols: number): { r1: number; c1: number; r2: number; c2: number } {
  const clean = a1.trim();
  const parts = clean.split(':');
  const parsePart = (p: string) => {
    const m = p.match(/^([A-Za-z]+)(\d+)?$/);
    if (!m) throw new Error(`Invalid A1 range: ${a1}`);
    return {
      col: parseColLetters(m[1]),
      row: m[2] ? Number(m[2]) : null,
    };
  };
  const a = parsePart(parts[0]);
  const b = parts[1] ? parsePart(parts[1]) : a;
  return {
    r1: a.row ?? 1,
    c1: a.col,
    r2: b.row ?? maxRows,
    c2: b.col || maxCols,
  };
}

class SheetRange {
  private sheet: VirtualSheet;
  private r1: number;
  private c1: number;
  private numRows: number;
  private numCols: number;

  constructor(sheet: VirtualSheet, r1: number, c1: number, numRows: number, numCols: number) {
    this.sheet = sheet;
    this.r1 = r1;
    this.c1 = c1;
    this.numRows = Math.max(1, numRows);
    this.numCols = Math.max(1, numCols);
  }

  getValues(): unknown[][] {
    const out: unknown[][] = [];
    for (let r = 0; r < this.numRows; r++) {
      const rowArr: unknown[] = [];
      const rowData = this.sheet._rows[this.r1 - 1 + r] || [];
      for (let c = 0; c < this.numCols; c++) {
        const val = rowData[this.c1 - 1 + c];
        rowArr.push(val === undefined || val === null ? '' : val);
      }
      out.push(rowArr);
    }
    return out;
  }

  getValue(): unknown {
    return this.getValues()[0]?.[0] ?? '';
  }

  setValues(values: unknown[][]): this {
    for (let r = 0; r < values.length; r++) {
      const targetRowIdx = this.r1 - 1 + r;
      if (!this.sheet._rows[targetRowIdx]) this.sheet._rows[targetRowIdx] = [];
      const srcRow = values[r] || [];
      for (let c = 0; c < srcRow.length; c++) {
        const val = srcRow[c];
        this.sheet._rows[targetRowIdx][this.c1 - 1 + c] = val === undefined || val === null ? '' : val;
      }
    }
    this.sheet._markDirty();
    return this;
  }

  setValue(val: unknown): this {
    return this.setValues([[val]]);
  }

  clearContent(): this {
    for (let r = 0; r < this.numRows; r++) {
      const targetRowIdx = this.r1 - 1 + r;
      const rowData = this.sheet._rows[targetRowIdx];
      if (!rowData) continue;
      for (let c = 0; c < this.numCols; c++) {
        if (this.c1 - 1 + c < rowData.length) {
          rowData[this.c1 - 1 + c] = '';
        }
      }
    }
    this.sheet._markDirty();
    return this;
  }

  setNumberFormat(_fmt: string): this { return this; }
  setFontWeight(_w: string): this { return this; }
  setBackground(_c: string): this { return this; }
  setFontColor(_c: string): this { return this; }
  setWrap(_w: boolean): this { return this; }
  setDataValidation(_rule: unknown): this { return this; }
  setFontFamily(_f: string): this { return this; }
  setFontSize(_s: number): this { return this; }
  setVerticalAlignment(_a: string): this { return this; }
  setHorizontalAlignment(_a: string): this { return this; }
  setFontStyle(_s: string): this { return this; }
  setBorder(..._args: unknown[]): this { return this; }
  merge(): this { return this; }
}

class VirtualSheet {
  name: string;
  _rows: unknown[][];
  private persistent: boolean;

  constructor(name: string, rows: unknown[][], persistent = true) {
    this.name = name;
    this._rows = rows;
    this.persistent = persistent;
  }

  _markDirty(): void {
    if (this.persistent) {
      state.sheets[this.name] = this._rows;
      schedulePersist();
    }
  }

  getName(): string {
    return this.name;
  }

  setName(newName: string): this {
    if (this.persistent && this.name !== newName) {
      delete state.sheets[this.name];
      const idx = state.sheetOrder.indexOf(this.name);
      if (idx >= 0) state.sheetOrder[idx] = newName;
      state.sheets[newName] = this._rows;
      schedulePersist();
    }
    this.name = newName;
    return this;
  }

  getLastRow(): number {
    for (let r = this._rows.length - 1; r >= 0; r--) {
      const row = this._rows[r];
      if (row && row.some((v) => v !== '' && v !== null && v !== undefined)) {
        return r + 1;
      }
    }
    return 0;
  }

  getLastColumn(): number {
    let maxCol = 0;
    for (let r = 0; r < this._rows.length; r++) {
      const row = this._rows[r];
      if (!row) continue;
      for (let c = row.length - 1; c >= 0; c--) {
        if (row[c] !== '' && row[c] !== null && row[c] !== undefined) {
          if (c + 1 > maxCol) maxCol = c + 1;
          break;
        }
      }
    }
    return maxCol;
  }

  getMaxRows(): number {
    return Math.max(this._rows.length, 100);
  }

  getMaxColumns(): number {
    return Math.max(this.getLastColumn(), 26);
  }

  insertColumnsAfter(_after: number, _howMany: number): this {
    return this;
  }

  insertRowsAfter(_after: number, _howMany: number): this {
    return this;
  }

  deleteRow(rowPosition: number): this {
    const idx = rowPosition - 1;
    if (idx >= 0 && idx < this._rows.length) {
      this._rows.splice(idx, 1);
      this._markDirty();
    }
    return this;
  }

  setFrozenRows(_rows: number): this { return this; }
  setColumnWidth(_col: number, _w: number): this { return this; }
  autoResizeColumns(_start: number, _num: number): this { return this; }

  getRangeList(_a1s: string[]): { setNumberFormat: (fmt: string) => void } {
    return { setNumberFormat: (_fmt: string) => {} };
  }

  getRange(rowOrA1: number | string, col?: number, numRows?: number, numCols?: number): SheetRange {
    if (typeof rowOrA1 === 'string') {
      const parsed = parseA1(rowOrA1, this.getMaxRows(), this.getMaxColumns());
      return new SheetRange(
        this,
        parsed.r1,
        parsed.c1,
        parsed.r2 - parsed.r1 + 1,
        parsed.c2 - parsed.c1 + 1
      );
    }
    return new SheetRange(this, rowOrA1, col || 1, numRows || 1, numCols || 1);
  }
}

const activeSpreadsheet = {
  getSpreadsheetTimeZone: () => 'Asia/Ho_Chi_Minh',
  setSpreadsheetTimeZone: (_tz: string) => {},
  getSheetByName: (name: string): VirtualSheet | null => {
    if (!state.sheets[name]) return null;
    return new VirtualSheet(name, state.sheets[name], true);
  },
  insertSheet: (name: string, index?: number): VirtualSheet => {
    if (!state.sheets[name]) {
      state.sheets[name] = [];
      if (typeof index === 'number' && index >= 0 && index <= state.sheetOrder.length) {
        state.sheetOrder.splice(index, 0, name);
      } else {
        state.sheetOrder.push(name);
      }
      schedulePersist();
    }
    return new VirtualSheet(name, state.sheets[name], true);
  },
  toast: (_msg: string, _title?: string, _timeout?: number) => {},
};

const validationBuilder = () => {
  const b = {
    requireValueInList: (_list: unknown[], _showDropdown?: boolean) => b,
    requireValueInRange: (_range: unknown, _showDropdown?: boolean) => b,
    setAllowInvalid: (_allow: boolean) => b,
    build: () => ({}),
  };
  return b;
};

export const SpreadsheetApp = {
  BorderStyle: { SOLID: 'SOLID' },
  getActive: () => activeSpreadsheet,
  getUi: () => ({
    createMenu: () => ({ addItem: () => ({ addItem: () => ({ addSeparator: () => ({ addItem: () => ({ addToUi: () => {} }) }) }) }) }),
    showModalDialog: () => {},
  }),
  newDataValidation: validationBuilder,
  flush: () => {
    persistStateNow();
  },
};

export const PropertiesService = {
  getScriptProperties: () => ({
    getProperty: (k: string): string | null => (k in state.properties ? state.properties[k] : null),
    setProperty: (k: string, v: string) => {
      state.properties[k] = String(v);
      schedulePersist();
    },
    deleteProperty: (k: string) => {
      delete state.properties[k];
      schedulePersist();
    },
  }),
};

const memCache = new Map<string, { value: string; expiresAt: number }>();

export const CacheService = {
  getScriptCache: () => ({
    get: (k: string): string | null => {
      const hit = memCache.get(k);
      if (!hit) return null;
      if (Date.now() > hit.expiresAt) {
        memCache.delete(k);
        return null;
      }
      return hit.value;
    },
    getAll: (keys: string[]): Record<string, string> => {
      const out: Record<string, string> = {};
      for (const k of keys) {
        const hit = memCache.get(k);
        if (hit && Date.now() <= hit.expiresAt) {
          out[k] = hit.value;
        }
      }
      return out;
    },
    put: (k: string, v: string, ttlSec = 600) => {
      memCache.set(k, { value: String(v), expiresAt: Date.now() + ttlSec * 1000 });
    },
    putAll: (map: Record<string, string>, ttlSec = 600) => {
      const exp = Date.now() + ttlSec * 1000;
      for (const [k, v] of Object.entries(map)) {
        memCache.set(k, { value: String(v), expiresAt: exp });
      }
    },
  }),
};

export const LockService = {
  getScriptLock: () => ({
    waitLock: (_ms: number) => {},
    releaseLock: () => {
      persistStateNow();
    },
  }),
};

export const Session = {
  getActiveUser: () => ({
    getEmail: () => getCurrentUserEmail(),
  }),
  getEffectiveUser: () => ({
    getEmail: () => DEFAULT_ADMIN_EMAIL,
  }),
  getScriptTimeZone: () => 'Asia/Ho_Chi_Minh',
};

function formatInTz(date: Date, _tz: string, pattern: string): string {
  // Use Asia/Ho_Chi_Minh (+07:00) consistently
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
  const yyyy = get('year');
  const MM = get('month');
  const dd = get('day');
  const HH = get('hour') === '24' ? '00' : get('hour');
  const mm = get('minute');
  const ss = get('second');

  if (pattern === 'yyyy-MM') return `${yyyy}-${MM}`;
  if (pattern === 'yyyy-MM-dd') return `${yyyy}-${MM}-${dd}`;
  if (pattern === 'dd/MM/yyyy') return `${dd}/${MM}/${yyyy}`;
  if (pattern === 'dd/MM/yyyy HH:mm:ss') return `${dd}/${MM}/${yyyy} ${HH}:${mm}:${ss}`;
  return `${yyyy}-${MM}-${dd} ${HH}:${mm}:${ss}`;
}

export function parseCsvLine(text: string, delimiter = ','): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const s = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field);
        field = '';
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export const Utilities = {
  DigestAlgorithm: { MD5: 'md5' },
  Charset: { UTF_8: 'utf8' },
  formatDate: (date: Date, tz: string, pattern: string) => formatInTz(date, tz, pattern),
  base64Encode: (bytes: Buffer | Uint8Array | string) =>
    Buffer.isBuffer(bytes) ? bytes.toString('base64') : Buffer.from(bytes).toString('base64'),
  base64EncodeWebSafe: (bytes: Buffer | Uint8Array) =>
    Buffer.from(bytes).toString('base64url'),
  base64Decode: (b64: string) => Buffer.from(b64, 'base64'),
  computeDigest: (_alg: string, input: string, _charset?: string) =>
    crypto.createHash('md5').update(input, 'utf8').digest(),
  parseCsv: (text: string, delimiter = ',') => parseCsvLine(text, delimiter),
  newBlob: (bytes: Buffer | Uint8Array | string, _mime?: string, _name?: string) => ({
    getBytes: () => (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)),
    getDataAsString: (enc = 'utf8') =>
      (Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)).toString(enc.toLowerCase() === 'utf-8' ? 'utf8' : 'utf8'),
  }),
};

export const ScriptApp = {
  getService: () => ({
    getUrl: () => process.env.APP_URL || '',
  }),
  getOAuthToken: () => '',
};

export const MailApp = {
  sendEmail: (opts: { to: string; subject: string; htmlBody: string; name?: string }) => {
    console.log(`[BHXH Email Notification] To: ${opts.to} | Subject: ${opts.subject}`);
  },
};

export interface ReportSection {
  title?: string;
  header: string[];
  rows: (string | number)[][];
  total?: (string | number)[] | (string | number)[][];
  numCols?: number[];
}

export interface ReportDoc {
  fileName: string;
  title: string;
  subtitle?: string;
  info: { tenCty?: string; mst?: string; diaChi?: string };
  signers?: Array<{ vaiTro?: string; hoTen?: string }>;
  sections: ReportSection[];
}

function buildCsvString(grid: unknown[][]): string {
  const escCsv = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  return '\uFEFF' + grid.map((r) => r.map(escCsv).join(',')).join('\r\n');
}

function fmtNumExport(n: unknown): string {
  if (typeof n !== 'number' || !isFinite(n)) return String(n ?? '');
  const rounded = n < 0 ? -Math.round(-n) : Math.round(n);
  return rounded.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

export function makeGridFileNode(
  fileName: string,
  grid: unknown[][],
  _headerRow: number,
  _numberFormats: unknown[],
  format: string,
  extraSheets?: Array<{ name: string; grid: unknown[][] }>
): { name: string; mime: string; data: string } {
  if (format === 'csv') {
    const csv = buildCsvString(grid);
    return {
      name: `${fileName}.csv`,
      mime: 'text/csv;charset=utf-8',
      data: Buffer.from(csv, 'utf8').toString('base64'),
    };
  }
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(grid);
  XLSX.utils.book_append_sheet(wb, ws, 'Data');
  for (const es of extraSheets || []) {
    const ews = XLSX.utils.aoa_to_sheet(es.grid);
    XLSX.utils.book_append_sheet(wb, ews, es.name.slice(0, 31));
  }
  // type 'array' chạy được cả trên máy chủ Node lẫn bản web tĩnh (trình duyệt không có Buffer thật)
  const buf = Buffer.from(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer);
  return {
    name: `${fileName}.xlsx`,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    data: buf.toString('base64'),
  };
}

export async function makeFileNode(
  doc: ReportDoc,
  format: string
): Promise<{ name: string; mime: string; data: string }> {
  if (format === 'pdf') {
    return buildPdfReport(doc);
  }
  const signers = (doc.signers || []).filter((x) => x.vaiTro || x.hoTen);
  let width = 1;
  doc.sections.forEach((s) => {
    if (s.header.length > width) width = s.header.length;
  });
  const grid: unknown[][] = [];
  const push = (arr: unknown[]) => {
    const a = arr.slice();
    while (a.length < width) a.push('');
    grid.push(a);
  };
  push([doc.info?.tenCty || '']);
  push([
    (doc.info?.mst ? 'MST: ' + doc.info.mst : '') +
      (doc.info?.diaChi ? '   Địa chỉ: ' + doc.info.diaChi : ''),
  ]);
  push([doc.title]);
  push([doc.subtitle || '']);
  push([]);

  for (const s of doc.sections) {
    if (s.title) push([s.title]);
    push(s.header);
    s.rows.forEach(push);
    if (s.total) {
      const totals = Array.isArray(s.total[0])
        ? (s.total as (string | number)[][])
        : [s.total as (string | number)[]];
      totals.forEach(push);
    }
    push([]);
  }

  if (signers.length) {
    const n = signers.length;
    const seg = Math.max(1, Math.floor(width / n));
    const segs = signers.map((_, i) => [i * seg, i === n - 1 ? Math.max(1, width - i * seg) : seg]);
    const signRow = (texts: string[]) => {
      const a = new Array(width).fill('');
      texts.forEach((t, i) => {
        if (segs[i] && segs[i][0] < width) a[segs[i][0]] = t;
      });
      push(a);
    };
    signRow(signers.map((x) => String(x.vaiTro || '').toUpperCase()));
    signRow(signers.map(() => '(Ký, ghi rõ họ tên)'));
    push([]);
    push([]);
    push([]);
    signRow(signers.map((x) => x.hoTen || ''));
    signRow(signers.map(() => 'Ngày: ....../......./..........'));
  }

  return makeGridFileNode(doc.fileName, grid, 1, [], format === 'csv' ? 'csv' : 'xlsx');
}

function findVietnameseFont(): { regular: string; bold: string } | null {
  const candidates = [
    // Phông đi kèm mã nguồn (Liberation Sans, giấy phép SIL OFL) – có đủ dấu tiếng Việt trên mọi nền tảng
    {
      regular: path.resolve(process.cwd(), 'server/fonts/LiberationSans-Regular.ttf'),
      bold: path.resolve(process.cwd(), 'server/fonts/LiberationSans-Bold.ttf'),
    },
    {
      regular: '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
      bold: '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
    },
    {
      regular: '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
      bold: '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
    },
  ];
  for (const c of candidates) {
    if (fs.existsSync(c.regular) && fs.existsSync(c.bold)) return c;
  }
  return null;
}

function buildPdfReport(doc: ReportDoc): Promise<{ name: string; mime: string; data: string }> {
  return new Promise((resolve, reject) => {
    const fonts = findVietnameseFont();
    const pdf = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margins: { top: 28, bottom: 28, left: 24, right: 24 },
      bufferPages: true,
      ...(fonts ? { font: fonts.regular } : {}),
    });
    const chunks: Buffer[] = [];
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => {
      const buf = Buffer.concat(chunks);
      resolve({
        name: `${doc.fileName}.pdf`,
        mime: 'application/pdf',
        data: buf.toString('base64'),
      });
    });
    pdf.on('error', reject);

    const fontRegular = fonts ? 'VNRegular' : 'Helvetica';
    const fontBold = fonts ? 'VNBold' : 'Helvetica-Bold';
    if (fonts) {
      pdf.registerFont(fontRegular, fonts.regular);
      pdf.registerFont(fontBold, fonts.bold);
    }

    const pageW = pdf.page.width - pdf.page.margins.left - pdf.page.margins.right;
    const pageBottom = pdf.page.height - pdf.page.margins.bottom;
    const leftX = pdf.page.margins.left;

    pdf.font(fontBold).fontSize(9).fillColor('#1d2733').text(doc.info?.tenCty || '', leftX);
    const meta = [
      doc.info?.mst ? `MST: ${doc.info.mst}` : '',
      doc.info?.diaChi ? `Địa chỉ: ${doc.info.diaChi}` : '',
    ]
      .filter(Boolean)
      .join('   ·   ');
    if (meta) pdf.font(fontRegular).fontSize(8).fillColor('#475467').text(meta, leftX);

    pdf.moveDown(0.4);
    pdf.font(fontBold).fontSize(13).fillColor('#1f4e79').text(doc.title, leftX, pdf.y, {
      width: pageW,
      align: 'center',
    });
    if (doc.subtitle) {
      pdf.font(fontRegular).fontSize(9).fillColor('#475467').text(doc.subtitle, leftX, pdf.y + 2, {
        width: pageW,
        align: 'center',
      });
    }
    pdf.moveDown(0.5);

    for (const s of doc.sections) {
      if (pdf.y > pageBottom - 70) pdf.addPage();
      if (s.title) {
        pdf.font(fontBold).fontSize(9.5).fillColor('#1d2733').text(s.title, leftX, pdf.y + 4);
        pdf.moveDown(0.2);
      }

      const numSet = new Set(s.numCols || []);
      const cols = s.header.length;
      const colWidths = s.header.map((_, i) => {
        if (i === 0 && cols > 5) return 26;
        return numSet.has(i) ? 58 : 74;
      });
      const totalRaw = colWidths.reduce((a, b) => a + b, 0);
      const scaledWidths = colWidths.map((w) => (w / totalRaw) * pageW);

      const drawRow = (cells: (string | number)[], kind: 'head' | 'body' | 'total') => {
        const fontSize = cols > 12 ? 6.2 : cols > 8 ? 7 : 8;
        pdf.font(kind === 'body' ? fontRegular : fontBold).fontSize(fontSize);
        let rowH = 15;
        const formatted = cells.map((val, i) => {
          const txt = numSet.has(i) && typeof val === 'number' ? fmtNumExport(val) : String(val ?? '');
          const h = pdf.heightOfString(txt, { width: Math.max(10, scaledWidths[i] - 5) }) + 6;
          if (h > rowH) rowH = h;
          return txt;
        });

        if (pdf.y + rowH > pageBottom) {
          pdf.addPage();
          if (kind !== 'head') drawRow(s.header, 'head');
        }

        const y0 = pdf.y;
        let x = leftX;
        for (let i = 0; i < cols; i++) {
          const w = scaledWidths[i];
          if (kind === 'head') {
            pdf.save().rect(x, y0, w, rowH).fillAndStroke('#dbe5f1', '#98a2b3').restore();
          } else if (kind === 'total') {
            pdf.save().rect(x, y0, w, rowH).fillAndStroke('#eef2f7', '#98a2b3').restore();
          } else {
            pdf.save().rect(x, y0, w, rowH).stroke('#cbd5e1').restore();
          }
          pdf.fillColor('#1d2733').text(formatted[i] || '', x + 2.5, y0 + 3, {
            width: Math.max(8, w - 5),
            align: numSet.has(i) && kind !== 'head' ? 'right' : kind === 'head' ? 'center' : 'left',
          });
          x += w;
        }
        pdf.y = y0 + rowH;
      };

      drawRow(s.header, 'head');
      for (const r of s.rows) {
        drawRow(r, 'body');
      }
      if (s.total) {
        const totals = Array.isArray(s.total[0])
          ? (s.total as (string | number)[][])
          : [s.total as (string | number)[]];
        for (const t of totals) drawRow(t, 'total');
      }
      pdf.moveDown(0.5);
    }

    const signers = (doc.signers || []).filter((x) => x.vaiTro || x.hoTen);
    if (signers.length) {
      if (pdf.y + 90 > pageBottom) pdf.addPage();
      const ySign = pdf.y + 10;
      const segW = pageW / signers.length;
      signers.forEach((sg, i) => {
        const sx = leftX + i * segW;
        pdf.font(fontBold).fontSize(9).fillColor('#1d2733').text(String(sg.vaiTro || '').toUpperCase(), sx, ySign, {
          width: segW,
          align: 'center',
        });
        pdf.font(fontRegular).fontSize(8).text('(Ký, ghi rõ họ tên)', sx, ySign + 13, {
          width: segW,
          align: 'center',
        });
        pdf.font(fontBold).fontSize(9).text(sg.hoTen || '', sx, ySign + 58, {
          width: segW,
          align: 'center',
        });
        pdf.font(fontRegular).fontSize(8).text('Ngày: ....../......./..........', sx, ySign + 71, {
          width: segW,
          align: 'center',
        });
      });
    }

    pdf.end();
  });
}

export function convertXlsxToRowsNode(bytes: Buffer): unknown[][] {
  const wb = XLSX.read(bytes, { type: 'buffer', cellDates: true });
  const firstSheet = wb.SheetNames[0];
  if (!firstSheet) return [];
  const ws = wb.Sheets[firstSheet];
  return XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' }) as unknown[][];
}

export function parseTextGridNode(text: string): string[][] {
  let s = String(text ?? '');
  if (s.charCodeAt(0) === 0xfeff) s = s.slice(1);
  const firstLine = s.split('\n')[0] || '';
  const counts: Record<string, number> = {
    '\t': firstLine.split('\t').length,
    ';': firstLine.split(';').length,
    ',': firstLine.split(',').length,
  };
  const delim = Object.keys(counts).reduce((a, b) => (counts[b] > counts[a] ? b : a), ',');
  return parseCsvLine(s, delim);
}
