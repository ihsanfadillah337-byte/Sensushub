// Helper terpusat untuk atribut aset yang disimpan di kolom JSONB `custom_data`:
// Nomor Register, Tahun Perolehan, dan rincian identitas KIB 02 (Rangka/Mesin/BPKB).
// Tidak mengubah skema kolom tabel `assets` — semua nilai tetap berada di `custom_data`.

type AnyRecord = Record<string, unknown>;

function isPlainObject(v: unknown): v is AnyRecord {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * Kumpulkan semua "kantong" data yang mungkin memuat atribut aset, dengan urutan
 * prioritas: assetData (snapshot/otorisasi) → custom_data objek utama → objek itu sendiri.
 * Mendukung input berupa baris aset (memiliki `custom_data`), custom_data mentah (flat),
 * maupun item snapshot otorisasi (memiliki `assetData` bertingkat).
 */
function collectSources(input: unknown): AnyRecord[] {
  const sources: AnyRecord[] = [];
  if (!isPlainObject(input)) return sources;

  const assetData = (input as AnyRecord).assetData;
  if (isPlainObject(assetData)) {
    if (isPlainObject(assetData.custom_data)) sources.push(assetData.custom_data as AnyRecord);
    sources.push(assetData);
  }
  if (isPlainObject((input as AnyRecord).custom_data)) {
    sources.push((input as AnyRecord).custom_data as AnyRecord);
  }
  sources.push(input as AnyRecord);
  return sources;
}

/** Ambil nilai string pertama yang tidak kosong dari daftar key (prioritas key > prioritas sumber). */
function pickRaw(input: unknown, keys: string[]): string {
  const sources = collectSources(input);
  for (const key of keys) {
    for (const src of sources) {
      const v = src[key];
      if (v === null || v === undefined) continue;
      const s = String(v).trim();
      if (s) return s;
    }
  }
  return "";
}

const NOMOR_REGISTER_KEYS = [
  "Nomor Register", "No. Reg", "No Reg", "No. Register", "Nomor Reg",
  "Kode Register", "no_register", "nomor_register", "no_reg", "register",
];
const TAHUN_KEYS = ["Tahun Perolehan", "Tahun", "tahun_perolehan", "tahun"];
const TANGGAL_PEROLEHAN_KEYS = ["Tanggal Perolehan", "tgl_perolehan", "tanggal_perolehan"];
const NO_RANGKA_KEYS = ["Nomor Rangka", "No. Rangka", "No Rangka", "no_rangka", "nomor_rangka", "rangka"];
const NO_MESIN_KEYS = ["Nomor Mesin", "No. Mesin", "No Mesin", "no_mesin", "nomor_mesin", "mesin"];
const NO_BPKB_KEYS = ["Nomor BPKB", "No. BPKB", "No BPKB", "no_bpkb", "nomor_bpkb", "bpkb"];

function extractYear(value: string): string {
  const m = value.match(/\b(19|20)\d{2}\b/);
  return m ? m[0] : "";
}

/** Membaca Nomor Register aset. Mengembalikan "-" hanya bila benar-benar kosong. */
export function getNomorRegister(assetOrCustomData: unknown): string {
  return pickRaw(assetOrCustomData, NOMOR_REGISTER_KEYS) || "-";
}

/**
 * Membaca Tahun Perolehan aset. Mengutamakan key tahun eksplisit, lalu mengekstrak
 * 4 digit tahun dari "Tanggal Perolehan". JANGAN memakai `created_at` sistem.
 * Mengembalikan "-" bila benar-benar kosong.
 */
export function getTahunPerolehan(assetOrCustomData: unknown): string {
  const direct = pickRaw(assetOrCustomData, TAHUN_KEYS);
  if (direct) {
    const y = extractYear(direct);
    return y || direct;
  }
  const tgl = pickRaw(assetOrCustomData, TANGGAL_PEROLEHAN_KEYS);
  if (tgl) {
    const y = extractYear(tgl);
    if (y) return y;
  }
  return "-";
}

/** Membaca rincian identitas KIB 02 (Peralatan & Mesin). Nilai kosong menjadi "-". */
export function getAtributKib02(assetOrCustomData: unknown): { noRangka: string; noMesin: string; noBpkb: string } {
  return {
    noRangka: pickRaw(assetOrCustomData, NO_RANGKA_KEYS) || "-",
    noMesin: pickRaw(assetOrCustomData, NO_MESIN_KEYS) || "-",
    noBpkb: pickRaw(assetOrCustomData, NO_BPKB_KEYS) || "-",
  };
}

function pad4(n: number): string {
  const safe = Number.isFinite(n) && n > 0 ? Math.floor(n) : 1;
  return String(safe).padStart(4, "0");
}

function registerNumberValue(reg: string): number {
  const digits = reg.replace(/\D/g, "");
  if (!digits) return 0;
  const n = parseInt(digits, 10);
  return Number.isFinite(n) ? n : 0;
}

function kodeOf(asset: unknown): string {
  if (!isPlainObject(asset)) return "";
  const v = (asset as AnyRecord).kode_aset;
  return v === null || v === undefined ? "" : String(v).trim();
}

/** Angka register tertinggi dari aset yang memiliki `kode_aset` sama. */
function highestExistingRegister(kodeAset: string, existingAssets: unknown): number {
  if (!Array.isArray(existingAssets)) return 0;
  const target = kodeAset.trim();
  if (!target) return 0;
  let max = 0;
  for (const a of existingAssets) {
    if (kodeOf(a) !== target) continue;
    const n = registerNumberValue(getNomorRegister(a));
    if (n > max) max = n;
  }
  return max;
}

/** Nomor urut 4 digit berikutnya untuk input aset satuan, dikelompokkan berdasarkan `kode_aset`. */
export function getNextNomorRegister(kodeAset: string | null | undefined, existingAssets: unknown): string {
  const target = kodeAset === null || kodeAset === undefined ? "" : String(kodeAset).trim();
  return pad4(highestExistingRegister(target, existingAssets) + 1);
}

/**
 * Menetapkan Nomor Register untuk proses impor massal Excel/CSV.
 * - Baris yang sudah memiliki nilai register dipertahankan.
 * - Baris kosong diisi nomor urut 4 digit, dikelompokkan per `kode_aset`,
 *   melanjutkan urutan angka tertinggi dari `existingAssets` dengan `kode_aset` sama.
 */
export function assignBatchNomorRegister<T extends Record<string, unknown>>(
  rows: T[],
  existingAssets: unknown,
): (T & { "Nomor Register": string })[] {
  const nextByKode = new Map<string, number>();
  const nextFor = (kode: string): number => {
    if (!nextByKode.has(kode)) {
      nextByKode.set(kode, highestExistingRegister(kode, existingAssets) + 1);
    }
    const current = nextByKode.get(kode)!;
    nextByKode.set(kode, current + 1);
    return current;
  };

  return (rows || []).map((row) => {
    const existing = pickRaw(row, NOMOR_REGISTER_KEYS);
    const kode = kodeOf(row);
    const register = existing || pad4(kode ? nextFor(kode) : 1);
    return { ...row, "Nomor Register": register };
  });
}
