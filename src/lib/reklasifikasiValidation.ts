import { supabase } from "@/integrations/supabase/client";
import { getTahunPerolehan } from "@/lib/registerNumber";

export interface DuplikasiResult {
  isDuplicate: boolean;
  reason: string;
}

/** Pesan penolakan standar untuk kebutuhan Black Box Testing. */
export const MSG_SUDAH_DIREKLASIFIKASI =
  "Penolakan Duplikasi: Aset ini sudah direklasifikasi ke 04 - Aset Lainnya sebelumnya dan tidak dapat diajukan ulang.";
export const MSG_DALAM_ANTREAN =
  "Penolakan Duplikasi: Aset ini sudah masuk dalam antrean/pengajuan reklasifikasi yang sedang diproses.";
export const MSG_DRAFT_PENGAJUAN =
  "Penolakan Duplikasi: Aset ini sudah masuk dalam daftar tunggu Papan Rekonsiliasi (draft_pengajuan) dan tidak dapat diusulkan ganda.";

/**
 * Mode validasi:
 *  - "entry" = pintu masuk antrean (verifikasi laporan / input sensus).
 *  - "batch" = pengiriman bundel dari Papan Rekonsiliasi ke BKAD.
 */
export type ValidasiMode = "entry" | "batch";

/** Status `custom_data.status_rekon` yang diblokir per mode. */
const STATUS_REKON_ENTRY_BLOCKED = ["draft_pengajuan", "siap_reklas", "menunggu_bkad", "disetujui"];
const STATUS_REKON_BATCH_BLOCKED = ["menunggu_bkad", "disetujui"];

/** Petakan status_rekon yang memblokir ke pesan penolakan yang sesuai. */
function messageForStatusRekon(statusRekon: string): string {
  if (statusRekon === "draft_pengajuan") return MSG_DRAFT_PENGAJUAN;
  if (statusRekon === "disetujui") return MSG_SUDAH_DIREKLASIFIKASI;
  // siap_reklas / menunggu_bkad
  return MSG_DALAM_ANTREAN;
}

/** Ambil id aset dari satu entri snapshot (mendukung beberapa konvensi penamaan). */
function extractAssetId(entry: unknown): string | null {
  if (!entry || typeof entry !== "object") return null;
  const obj = entry as Record<string, unknown>;
  const candidate = obj.id ?? obj.asset_id ?? obj.assetId;
  return candidate ? String(candidate) : null;
}

/**
 * Kumpulkan seluruh asset id dari JSON `data_otorisasi`.
 * Mendukung dua struktur yang dipakai aplikasi:
 *  - Array langsung: [{ id, ... }, ...]
 *  - Object bertingkat: { aset_detail: [...] , ... }
 */
function collectAssetIds(data: unknown): string[] {
  const ids: string[] = [];
  const pushFrom = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      const id = extractAssetId(entry);
      if (id) ids.push(id);
    }
  };

  if (Array.isArray(data)) {
    pushFrom(data);
    return ids;
  }
  if (data && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    // Struktur bertingkat yang dikenal
    pushFrom(obj.aset_detail);
    pushFrom(obj.asetDetail);
    pushFrom(obj.assets);
    pushFrom(obj.data_aset);
    // Jaring pengaman: cek satu level di bawah untuk setiap nilai yang berupa array
    for (const value of Object.values(obj)) {
      if (Array.isArray(value)) pushFrom(value);
    }
  }
  return ids;
}

/**
 * Validasi terpusat penolakan duplikasi reklasifikasi.
 * Mengecek:
 *  1. Master `assets` (id = assetId): kib === "04 - Aset Lainnya" ATAU custom_data.status_rekon
 *     yang diblokir sesuai `mode`.
 *  2. `document_archives` (filter company_id bila ada) dengan status_approval
 *     ["menunggu_bkad", "disetujui"]: apakah assetId sudah tercantum di JSON `data_otorisasi`.
 *
 * @param mode "entry" (pintu masuk antrean) atau "batch" (pengiriman bundel ke BKAD).
 *             Pada mode "batch", status "draft_pengajuan" diizinkan (karena itulah yang sedang dikirim).
 */
export async function cekDuplikasiReklasifikasi(
  assetId: string,
  companyId?: string | null,
  mode: ValidasiMode = "entry",
): Promise<DuplikasiResult> {
  if (!assetId) return { isDuplicate: false, reason: "" };

  const blockedStatuses = mode === "batch" ? STATUS_REKON_BATCH_BLOCKED : STATUS_REKON_ENTRY_BLOCKED;

  try {
    // ── 1. Cek master aset ────────────────────────────────
    const { data: asset, error: assetErr } = await supabase
      .from("assets")
      .select("id, kib, custom_data")
      .eq("id", assetId)
      .maybeSingle();

    if (assetErr) {
      console.error("[cekDuplikasiReklasifikasi] asset query error:", assetErr);
    }

    if (asset) {
      const cd =
        typeof asset.custom_data === "object" && asset.custom_data && !Array.isArray(asset.custom_data)
          ? (asset.custom_data as Record<string, unknown>)
          : {};

      const kibStr = String(asset.kib || "").trim();
      const statusRekon = String(cd["status_rekon"] || "").trim().toLowerCase();

      // Sudah berstatus KIB 04 - Aset Lainnya → sudah direklasifikasi
      if (kibStr === "04 - Aset Lainnya") {
        return { isDuplicate: true, reason: MSG_SUDAH_DIREKLASIFIKASI };
      }
      // Status rekon yang diblokir sesuai mode (entry vs batch)
      if (blockedStatuses.includes(statusRekon)) {
        return { isDuplicate: true, reason: messageForStatusRekon(statusRekon) };
      }
    }

    // ── 2. Cek document_archives ──────────────────────────
    let query = supabase
      .from("document_archives")
      .select("id, status_approval, data_otorisasi")
      .in("status_approval", ["menunggu_bkad", "disetujui"]);

    if (companyId) {
      query = query.eq("company_id", companyId);
    }

    const { data: archives, error: arcErr } = await query;
    if (arcErr) {
      console.error("[cekDuplikasiReklasifikasi] archive query error:", arcErr);
    }

    if (archives && archives.length > 0) {
      for (const arc of archives) {
        const ids = collectAssetIds((arc as { data_otorisasi?: unknown }).data_otorisasi);
        if (ids.includes(assetId)) {
          const approved = String((arc as { status_approval?: string }).status_approval) === "disetujui";
          return {
            isDuplicate: true,
            reason: approved ? MSG_SUDAH_DIREKLASIFIKASI : MSG_DALAM_ANTREAN,
          };
        }
      }
    }

    return { isDuplicate: false, reason: "" };
  } catch (err) {
    console.error("[cekDuplikasiReklasifikasi] unexpected error:", err);
    return { isDuplicate: false, reason: "" };
  }
}

// ─── Skenario 3: Validasi Kelengkapan Dokumen & Bukti Foto Fisik ─────────────

export interface KelengkapanError {
  assetId: string;
  namaAset: string;
  reason: string;
}

export interface KelengkapanResult {
  valid: boolean;
  errors: KelengkapanError[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Ambil nilai string pertama yang tidak kosong dari daftar key pada suatu objek. */
function pickString(obj: unknown, keys: string[]): string {
  if (!isRecord(obj)) return "";
  for (const k of keys) {
    const v = obj[k];
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

/**
 * Cari foto bukti dari satu baris snapshot aset.
 * Sumber (prioritas): foto_url di snapshot → assetData → custom_data (rekon_foto_bukti / foto_url / image_url).
 * Tidak mem-fetch database di sini (untuk performa batch); pemanggil bisa lewatkan
 * data audit/report yang sudah termuat di dalam snapshot.
 */
function fotoDariSnapshot(item: unknown): string {
  if (!isRecord(item)) return "";
  const topKeys = [
    "foto_url", "fotoUrl", "image_url", "imageUrl",
    "rekon_foto_bukti", "foto_perbaikan_url",
  ];
  const direct = pickString(item, topKeys);
  if (direct) return direct;

  const ad = item.assetData;
  if (isRecord(ad)) {
    const fromAd = pickString(ad, topKeys);
    if (fromAd) return fromAd;
  }

  const cd = item.custom_data;
  if (isRecord(cd)) {
    const fromCd = pickString(cd, topKeys);
    if (fromCd) return fromCd;
  }
  return "";
}

/**
 * Validasi kelengkapan dokumen & bukti foto fisik untuk SELURUH baris aset terpilih.
 * Tidak berhenti di error pertama — seluruh baris diperiksa sekaligus agar operator
 * tahu daftar lengkap aset yang belum memenuhi syarat.
 *
 * Saat ini mensyaratkan setiap baris memiliki `foto_url` (dari snapshot, assetData,
 * atau custom_data). Bila `companyId` diberikan, juga akan memeriksa tabel
 * `asset_audits` dan `asset_reports` sebagai sumber fallback.
 */
export async function validasiKelengkapanDokumenDanFoto(
  items: unknown[],
  companyId?: string | null,
): Promise<KelengkapanResult> {
  const errors: KelengkapanError[] = [];

  // 1. Periksa dari snapshot lebih dulu (cepat, tanpa query DB).
  const rows = Array.isArray(items) ? items : [];
  const needDbFallback: { item: Record<string, unknown>; assetId: string; namaAset: string; kodeAset: string }[] = [];

  for (const entry of rows) {
    if (!isRecord(entry)) continue;
    const assetId = String(entry.id ?? entry.asset_id ?? entry.assetId ?? "").trim();
    const namaAset = String(entry.nama_aset ?? entry.nama_barang ?? entry["Nama Aset"] ?? entry["Nama Barang"] ?? "—").trim() || "—";
    const kodeAset = String(entry.kode_aset ?? entry.kode_barang ?? entry["Kode Aset"] ?? entry["Kode Barang"] ?? "").trim();

    const foto = fotoDariSnapshot(entry);
    if (foto) continue;

    if (companyId && (assetId || kodeAset)) {
      needDbFallback.push({ item: entry, assetId, namaAset, kodeAset });
    } else {
      errors.push({
        assetId: assetId || kodeAset || "—",
        namaAset,
        reason: "Tidak ada foto bukti kondisi fisik terlampir pada snapshot.",
      });
    }
  }

  // 2. Fallback ke DB (asset_audits / asset_reports) untuk baris yang fotonya
  //    tidak ditemukan di snapshot.
  if (needDbFallback.length > 0 && companyId) {
    const idList = needDbFallback.map((r) => r.assetId).filter((v) => !!v);
    const kodeList = needDbFallback.map((r) => r.kodeAset).filter((v) => !!v);

    type FotoHit = { url: string; source: "audit" | "report" };
    const byId = new Map<string, FotoHit>();
    const byKode = new Map<string, FotoHit>();

    try {
      if (idList.length > 0 || kodeList.length > 0) {
        const idQuery = idList.length > 0
          ? supabase.from("assets").select("id, kode_aset, asset_audits(foto_url, created_at), asset_reports(image_url, created_at)").in("id", idList)
          : null;
        const kodeQuery = kodeList.length > 0
          ? supabase.from("assets").select("id, kode_aset, asset_audits(foto_url, created_at), asset_reports(image_url, created_at)").in("kode_aset", kodeList)
          : null;

        const results = await Promise.all([idQuery, kodeQuery].filter(Boolean) as any[]);

        for (const res of results) {
          const rows2 = (res as any)?.data || [];
          for (const row of rows2) {
            const audits = (row.asset_audits || []) as any[];
            const reports = (row.asset_reports || []) as any[];
            const latestAudit = audits
              .filter((a) => a.foto_url)
              .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
            const latestReport = reports
              .filter((r) => r.image_url)
              .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];

            let hit: FotoHit | undefined;
            if (latestAudit && (!latestReport || new Date(latestAudit.created_at) >= new Date(latestReport.created_at))) {
              hit = { url: latestAudit.foto_url, source: "audit" };
            } else if (latestReport) {
              hit = { url: latestReport.image_url, source: "report" };
            } else if (latestAudit) {
              hit = { url: latestAudit.foto_url, source: "audit" };
            }
            if (!hit) continue;
            if (row.id) byId.set(String(row.id), hit);
            if (row.kode_aset) byKode.set(String(row.kode_aset), hit);
          }
        }
      }
    } catch (e) {
      console.error("[validasiKelengkapanDokumenDanFoto] DB fallback error:", e);
    }

    for (const r of needDbFallback) {
      const hit = (r.assetId && byId.get(r.assetId)) || (r.kodeAset && byKode.get(r.kodeAset));
      if (!hit) {
        errors.push({
          assetId: r.assetId || r.kodeAset || "—",
          namaAset: r.namaAset,
          reason: "Belum melampirkan foto bukti kondisi fisik aset (wajib untuk pengajuan reklasifikasi).",
        });
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

// ─── Skenario 4: Validasi Masa Manfaat (Permendagri 47/2021) ─────────────────
// Aset hanya boleh direklasifikasi ke "04 - Aset Lainnya" bila masa manfaatnya
// sudah habis (sisa masa manfaat <= 0). Selama masih bersisa, aset tidak boleh
// diusulkan rubah kondisi.

const MASA_MANFAAT_KEYS = ["Masa Manfaat", "Umur Ekonomis", "masa_manfaat", "umur_ekonomis"];

/** Kumpulkan "kantong" data yang mungkin memuat atribut aset (assetData → custom_data → objek). */
function collectDataSources(input: unknown): Record<string, unknown>[] {
  const sources: Record<string, unknown>[] = [];
  if (!isRecord(input)) return sources;
  const ad = input.assetData;
  if (isRecord(ad)) {
    if (isRecord(ad.custom_data)) sources.push(ad.custom_data);
    sources.push(ad);
  }
  if (isRecord(input.custom_data)) sources.push(input.custom_data);
  sources.push(input);
  return sources;
}

/** Baca Masa Manfaat (tahun) sebagai angka bulat > 0. Mengembalikan 0 bila tidak ada. */
function readMasaManfaat(input: unknown): number {
  const sources = collectDataSources(input);
  for (const key of MASA_MANFAAT_KEYS) {
    for (const src of sources) {
      const v = src[key];
      if (v === null || v === undefined) continue;
      const m = String(v).match(/\d+/);
      if (!m) continue;
      const n = parseInt(m[0], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return 0;
}

/** Nama aset dari berbagai konvensi (top-level maupun assetData). */
function namaAsetOf(input: unknown): string {
  if (!isRecord(input)) return "aset";
  const direct = input.nama_aset ?? input.nama_barang ?? input["Nama Aset"] ?? input["Nama Barang"];
  if (direct && String(direct).trim()) return String(direct).trim();
  const ad = input.assetData;
  if (isRecord(ad)) {
    const fromAd = ad.nama_aset ?? ad.nama_barang ?? ad["Nama Aset"] ?? ad["Nama Barang"];
    if (fromAd && String(fromAd).trim()) return String(fromAd).trim();
  }
  return "aset";
}

/** Kode aset dari berbagai konvensi (top-level maupun assetData). */
function kodeAsetOf(input: unknown): string {
  if (!isRecord(input)) return "";
  const direct = input.kode_aset ?? input.kode_barang ?? input["Kode Aset"] ?? input["Kode Barang"];
  if (direct && String(direct).trim()) return String(direct).trim();
  const ad = input.assetData;
  if (isRecord(ad)) {
    const fromAd = ad.kode_aset ?? ad.kode_barang ?? ad["Kode Aset"] ?? ad["Kode Barang"];
    if (fromAd && String(fromAd).trim()) return String(fromAd).trim();
  }
  return "";
}

export interface MasaManfaatResult {
  valid: boolean;
  sisaMasaManfaat?: number;
  tahunPerolehan?: number;
  masaManfaat?: number;
  reason?: string;
}

/**
 * Cek apakah aset masih memiliki sisa masa manfaat.
 *  - Tahun perolehan dibaca via `getTahunPerolehan` (ekstraksi 4 digit, tanpa `created_at`).
 *  - Masa manfaat dibaca dari `custom_data` dengan fallback alias "Umur Ekonomis" / "masa_manfaat" / "umur_ekonomis".
 *
 * Bila salah satu tidak terisi → `{ valid: true }` (aset lama tanpa data tetap lolos).
 * Bila keduanya terisi dan sisa masa manfaat masih > 0 → `{ valid: false, ... , reason }`.
 */
export function cekMasaManfaatAset(assetOrCustomData: unknown): MasaManfaatResult {
  const tahunStr = getTahunPerolehan(assetOrCustomData);
  const tahunPerolehan = /^\d{4}$/.test(tahunStr) ? parseInt(tahunStr, 10) : NaN;
  const masaManfaat = readMasaManfaat(assetOrCustomData);

  // Tanpa salah satu data → tidak dapat dihitung, izinkan lolos.
  if (!Number.isFinite(tahunPerolehan) || masaManfaat <= 0) {
    return { valid: true };
  }

  const tahunHabis = tahunPerolehan + masaManfaat;
  const sisaMasaManfaat = tahunHabis - new Date().getFullYear();

  if (sisaMasaManfaat > 0) {
    const nama = namaAsetOf(assetOrCustomData);
    const kode = kodeAsetOf(assetOrCustomData);
    const label = kode ? `${nama} (${kode})` : nama;
    return {
      valid: false,
      sisaMasaManfaat,
      tahunPerolehan,
      masaManfaat,
      reason:
        `Penolakan Masa Manfaat: Aset ${label} masih memiliki sisa masa manfaat ` +
        `${sisaMasaManfaat} tahun (perolehan ${tahunPerolehan}, masa manfaat ${masaManfaat} tahun, ` +
        `habis ${tahunHabis}) sehingga belum dapat direklasifikasi ke Aset Lainnya.`,
    };
  }

  return { valid: true, sisaMasaManfaat, tahunPerolehan, masaManfaat };
}

export interface MasaManfaatError {
  assetId: string;
  namaAset: string;
  reason: string;
}

export interface MasaManfaatBatchResult {
  valid: boolean;
  errors: MasaManfaatError[];
}

/**
 * Validasi masa manfaat untuk SELURUH baris terpilih sekaligus.
 * Tidak berhenti di error pertama — seluruh baris diperiksa agar operator tahu
 * daftar lengkap aset yang masih memiliki sisa masa manfaat.
 */
export function validasiMasaManfaatBatch(items: unknown[]): MasaManfaatBatchResult {
  const errors: MasaManfaatError[] = [];
  const rows = Array.isArray(items) ? items : [];

  for (const entry of rows) {
    if (!isRecord(entry)) continue;
    const res = cekMasaManfaatAset(entry);
    if (res.valid) continue;

    const assetId = String(
      entry.id ?? entry.asset_id ?? entry.assetId ?? kodeAsetOf(entry),
    ).trim() || "—";
    errors.push({
      assetId,
      namaAset: namaAsetOf(entry),
      reason: res.reason || "Aset masih memiliki sisa masa manfaat.",
    });
  }

  return { valid: errors.length === 0, errors };
}

