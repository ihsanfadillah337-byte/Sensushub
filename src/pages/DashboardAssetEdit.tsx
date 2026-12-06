import { useState, useRef, useEffect } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Upload, ImagePlus, Save, Package, X, Loader2, Building2, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { useCustomColumns } from "@/contexts/CustomColumnsContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Json } from "@/integrations/supabase/types";
import { getSmartLocation } from "@/lib/smartLocation";
import { getNomorRegister, getNextNomorRegister } from "@/lib/registerNumber";
import { buildAssetCode, buildCodePrefix, type CodeValueMap } from "@/lib/assetCode";
import CascadingDropdown, { getTreeCodeValue, getTreeLabelChain } from "@/components/CascadingDropdown";
import { CreatableCombobox } from "@/components/CreatableCombobox";

const KONDISI_OPTIONS = ["Baik", "Rusak Ringan", "Rusak Berat"];
const MAX_FILE_SIZE = 5 * 1024 * 1024;

export default function DashboardAssetEdit() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { getColumnsForKib, getCodeConfigForKib, masterDivisi, masterKib } = useCustomColumns();
  const { companyId } = useAuth();
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Classification
  const [selectedDivisi, setSelectedDivisi] = useState("");
  const [selectedKib, setSelectedKib] = useState("");

  // Base fields
  const [namaAset, setNamaAset] = useState("");
  const [kondisi, setKondisi] = useState("");
  const [tanggalPerolehan, setTanggalPerolehan] = useState("");
  const [nilaiAset, setNilaiAset] = useState("");
  const [masaManfaat, setMasaManfaat] = useState("");
  const [nomorRegister, setNomorRegister] = useState("");

  // Custom & media
  const [customData, setCustomData] = useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  // Derive KIB label and dynamic columns
  const selectedKibItem = masterKib.find((k) => k.code === selectedKib);
  const kibLabel = selectedKibItem?.label || "";
  const customColumns = getColumnsForKib(kibLabel);

  const { data: asset, isLoading } = useQuery({
    queryKey: ["asset", id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("assets")
        .select("*")
        .eq("id", id!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    enabled: !!id,
  });

  // Kumpulan aset existing (selain aset ini) untuk menghitung nomor register otomatis.
  const { data: existingAssets = [] } = useQuery({
    queryKey: ["assets-register-pool", companyId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("assets")
        .select("id, kode_aset, custom_data")
        .eq("company_id", companyId!);
      if (error) throw error;
      return data ?? [];
    },
    enabled: !!companyId,
  });

  // Pre-fill form when data loads
  useEffect(() => {
    if (!asset) return;
    setNamaAset(asset.nama_aset);
    setImageUrl(asset.image_url ?? null);
    setPreviewUrl(asset.image_url ?? null);

    // Map kode_divisi (label) back to code
    if (asset.kode_divisi) {
      const divItem = masterDivisi.find((d) => d.label === asset.kode_divisi);
      if (divItem) setSelectedDivisi(divItem.code);
    }

    // Map kib (e.g. "02 - Peralatan") back to code
    if (asset.kib) {
      const kibCode = asset.kib.split(" - ")[0]?.trim();
      const kibItem = masterKib.find((k) => k.code === kibCode);
      if (kibItem) setSelectedKib(kibItem.code);
    }

    // Extract base fields from custom_data
    const cd = asset.custom_data as Record<string, Json> | null;
    if (cd && typeof cd === "object" && !Array.isArray(cd)) {
      setKondisi(String(cd["Kondisi"] || "") || "");
      setTanggalPerolehan(String(cd["Tanggal Perolehan"] || "") || "");
      setNilaiAset(cd["Nilai Aset"] !== undefined && cd["Nilai Aset"] !== null ? String(cd["Nilai Aset"]) : "");
      const regExisting = getNomorRegister(asset);
      setNomorRegister(regExisting === "-" ? "" : regExisting);

      // Pre-fill Masa Manfaat (fallback alias "Umur Ekonomis" / "masa_manfaat").
      const mm =
        cd["Masa Manfaat"] ?? cd["Umur Ekonomis"] ?? cd["masa_manfaat"] ?? cd["umur_ekonomis"];
      setMasaManfaat(mm !== null && mm !== undefined && String(mm).trim() !== "" ? String(mm) : "");

      // Map all custom_data values
      const mapped: Record<string, string> = {};
      for (const [k, v] of Object.entries(cd)) {
        if (v !== null && v !== undefined) mapped[k] = String(v);
      }
      setCustomData(mapped);
    }
  }, [asset, masterDivisi, masterKib]);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_SIZE) { toast.error("File terlalu besar. Maksimal 5MB."); return; }
    if (!file.type.startsWith("image/")) { toast.error("Hanya file gambar yang diperbolehkan."); return; }

    setIsUploading(true);
    setPreviewUrl(URL.createObjectURL(file));
    try {
      const ext = file.name.split(".").pop();
      const fileName = `${Date.now()}-${Math.random().toString(36).slice(2)}.${ext}`;
      const userId = (await supabase.auth.getUser()).data.user?.id;
      if (!userId) throw new Error("Not authenticated");
      const filePath = `${userId}/${fileName}`;
      const { error: uploadError } = await supabase.storage.from("asset-photos").upload(filePath, file);
      if (uploadError) throw uploadError;
      const { data: urlData } = supabase.storage.from("asset-photos").getPublicUrl(filePath);
      setImageUrl(urlData.publicUrl);
      toast.success("Foto berhasil diunggah!");
    } catch (err: any) {
      toast.error(err.message || "Gagal mengunggah foto.");
      setPreviewUrl(asset?.image_url ?? null);
      setImageUrl(asset?.image_url ?? null);
    } finally {
      setIsUploading(false);
    }
  };

  const removePhoto = () => {
    setImageUrl(null);
    setPreviewUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSubmit = async () => {
    if (!selectedDivisi && masterDivisi.length > 0) { toast.error("Divisi / Satuan Kerja wajib dipilih."); return; }
    if (!selectedKib && masterKib.length > 0) { toast.error("KIB wajib dipilih."); return; }
    if (!namaAset.trim()) { toast.error("Nama Aset wajib diisi."); return; }
    // Kondisi is now read-only from SIMDA — no validation needed here

    setIsSubmitting(true);
    try {
      const divisiItem = masterDivisi.find((d) => d.code === selectedDivisi);
      const kibItem = masterKib.find((k) => k.code === selectedKib);
      const kodeDivisiLabel = divisiItem ? divisiItem.label : asset?.kode_divisi || null;
      const kibLabelFull = kibItem ? `${kibItem.code} - ${kibItem.label}` : asset?.kib || null;

      // Build custom_data ONLY from current KIB columns + base fields
      const customDataJson: Record<string, string | number | null> = {};

      // Build value map for code generator
      const codeValueMap: CodeValueMap = {};
      if (divisiItem) codeValueMap.divisi = divisiItem.code;
      if (kibItem) codeValueMap.kib = kibItem.code;

      for (const col of customColumns) {
        const val = customData[col.name];
        if (val !== undefined && val !== "") {
          if (col.type === "coded_dropdown") {
            if (col.options_tree) {
              const codeStr = getTreeCodeValue(val);
              const labelStr = getTreeLabelChain(col, val);
              customDataJson[col.name] = labelStr;
              if (codeStr) codeValueMap[col.name] = codeStr;
            } else {
              const selectedOpt = col.options?.find((o) => o.code === val);
              if (selectedOpt) {
                customDataJson[col.name] = selectedOpt.label;
                codeValueMap[col.name] = selectedOpt.code;
              }
            }
          } else {
            customDataJson[col.name] = col.type === "number" 
              ? Math.round(Number(String(val).replace(/[^0-9.-]+/g, ""))) 
              : val;
          }
        }
      }

      // Store base fields in custom_data
      if (kondisi) customDataJson["Kondisi"] = kondisi;
      if (tanggalPerolehan) customDataJson["Tanggal Perolehan"] = tanggalPerolehan;
      if (nilaiAset) customDataJson["Nilai Aset"] = Math.round(Number(String(nilaiAset).replace(/[^0-9.-]+/g, "")));
      // Masa Manfaat (tahun): perbarui bila diisi angka > 0. Bila dikosongkan,
      // key tidak disertakan sehingga otomatis terhapus dari custom_data.
      const masaManfaatNum = Math.round(Number(String(masaManfaat).replace(/[^0-9.-]+/g, "")));
      if (masaManfaat.trim() !== "" && Number.isFinite(masaManfaatNum) && masaManfaatNum > 0) {
        customDataJson["Masa Manfaat"] = masaManfaatNum;
      }



      // Handle Code Re-generation
      const kibCodeConfig = getCodeConfigForKib(kibLabel);
      const newPrefixKode = buildCodePrefix(kibCodeConfig, codeValueMap);
      let finalKodeAset = asset?.kode_aset;

      if (asset?.kode_aset) {
        const oldPrefix = asset.kode_aset.substring(0, asset.kode_aset.lastIndexOf(kibCodeConfig.separator));
        
        if (newPrefixKode && oldPrefix !== newPrefixKode) {
           // Prefix changed, pull new sequential number
           let startNum = 1;
           const prefixReq = await supabase
              .from("assets").select("kode_aset").eq("company_id", companyId)
              .ilike("kode_aset", `${newPrefixKode}${kibCodeConfig.separator}%`);
           if (prefixReq.data && prefixReq.data.length > 0) {
              const numbers = prefixReq.data.map((a) => {
                const parts = a.kode_aset.split(kibCodeConfig.separator);
                return parseInt(parts[parts.length - 1], 10) || 0;
              });
              startNum = Math.max(...numbers) + 1;
           }
           finalKodeAset = buildAssetCode(kibCodeConfig, codeValueMap, startNum);
        } else if (!newPrefixKode) {
           // Changed to fallback strategy, re-apply fallback but respect same increment logic if prefix matches
           const fallbackPrefix = namaAset.trim().toUpperCase().replace(/\s+/g, "-");
           const oldFallbackPrefix = asset.kode_aset.split("-").slice(0, -1).join("-");
           
           if (oldFallbackPrefix !== fallbackPrefix) {
             let startNumFb = 1;
             const fallbackReq = await supabase
                .from("assets").select("kode_aset").eq("company_id", companyId)
                .ilike("kode_aset", `${fallbackPrefix}-%`);
             if (fallbackReq.data && fallbackReq.data.length > 0) {
                const numbersFb = fallbackReq.data.map((a) => { 
                   const match = a.kode_aset.match(/-(\d+)$/); 
                   return match ? parseInt(match[1], 10) : 0; 
                });
                startNumFb = Math.max(...numbersFb) + 1;
             }
             finalKodeAset = `${fallbackPrefix}-${String(startNumFb).padStart(3, "0")}`;
           }
        }
      }

      // Nomor Register: pakai isian manual bila ada, selain itu hitung otomatis
      // (mengecualikan aset ini sendiri dari kumpulan existing).
      const otherAssets = existingAssets.filter((a) => a.id !== id);
      const registerValue =
        nomorRegister.trim() || getNextNomorRegister(finalKodeAset || asset?.kode_aset || "", otherAssets);
      customDataJson["Nomor Register"] = registerValue;

      const { error } = await supabase
        .from("assets")
        .update({
          nama_aset: namaAset.trim(),
          kategori: kibItem ? kibItem.label : asset?.kategori || "Lainnya",
          lokasi_ruangan: getSmartLocation(customDataJson as Record<string, unknown>, kodeDivisiLabel),
          custom_data: customDataJson,
          image_url: imageUrl,
          kode_divisi: kodeDivisiLabel,
          kib: kibLabelFull,
          kode_aset: finalKodeAset,
        })
        .eq("id", id!);

      if (error) throw error;

      await queryClient.invalidateQueries({ queryKey: ["assets"] });
      await queryClient.invalidateQueries({ queryKey: ["asset", id] });
      toast.success("Aset berhasil diperbarui!");
      navigate("/dashboard/assets");
    } catch (err: any) {
      toast.error(err.message || "Gagal memperbarui aset.");
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="space-y-6 max-w-3xl">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!asset) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-muted-foreground">
        <p className="text-sm font-medium">Aset tidak ditemukan.</p>
        <Button variant="link" onClick={() => navigate("/dashboard/assets")}>Kembali</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-3xl">
      <div className="flex items-center gap-3">
        <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground hover:text-foreground shrink-0" onClick={() => navigate("/dashboard/assets")}>
          <ArrowLeft className="h-4 w-4" />
        </Button>
        <div>
          <h1 className="text-xl font-semibold text-gray-900">Edit Aset</h1>
          <p className="text-xs text-gray-500 mt-0.5">Perbarui informasi aset.</p>
        </div>
      </div>

      {/* Kode Aset (read-only) */}
      <div className="rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 flex items-center gap-3">
        <span className="text-xs text-muted-foreground font-medium">Kode Aset:</span>
        <span className="font-mono text-sm font-bold text-primary">{asset.kode_aset}</span>
      </div>

      {/* Klasifikasi Aset */}
      {(masterDivisi.length > 0 || masterKib.length > 0) && (
        <section className="rounded-2xl border border-slate-100 bg-white shadow-sm">
          <div className="flex items-center gap-2 px-5 py-4 border-b border-border">
            <Building2 className="h-4 w-4 text-primary" />
            <h2 className="text-sm font-semibold text-foreground">Klasifikasi Aset</h2>
          </div>
          <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {masterDivisi.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-muted-foreground">Divisi / Satuan Kerja <span className="text-destructive">*</span></Label>
                <Select value={selectedDivisi} onValueChange={setSelectedDivisi}>
                  <SelectTrigger><SelectValue placeholder="Pilih Divisi" /></SelectTrigger>
                  <SelectContent>
                    {masterDivisi.filter(d => !!d.code).map((d) => (
                      <SelectItem key={d.id} value={d.code}>
                        <span className="font-mono text-muted-foreground mr-2">{d.code}</span>{d.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {masterKib.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs font-medium text-muted-foreground">KIB <span className="text-destructive">*</span></Label>
                <Select value={selectedKib} onValueChange={(v) => { setSelectedKib(v); setCustomData((prev) => {
                  // Keep base fields, clear KIB-specific custom
                  const kept: Record<string, string> = {};
                  if (prev["Kondisi"]) kept["Kondisi"] = prev["Kondisi"];
                  if (prev["Tanggal Perolehan"]) kept["Tanggal Perolehan"] = prev["Tanggal Perolehan"];
                  if (prev["Nilai Aset"]) kept["Nilai Aset"] = prev["Nilai Aset"];
                  return kept;
                }); }}>
                  <SelectTrigger><SelectValue placeholder="Pilih KIB" /></SelectTrigger>
                  <SelectContent>
                    {masterKib.filter(k => !!k.code).map((k) => (
                      <SelectItem key={k.id} value={k.code}>
                        <span className="font-mono text-muted-foreground mr-2">{k.code}</span>{k.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
        </section>
      )}

      {/* Informasi Dasar */}
      <section className="rounded-2xl border border-slate-100 bg-white shadow-sm">
        <div className="flex items-center gap-2 px-5 py-4 border-b border-border">
          <Package className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">Informasi Dasar</h2>
        </div>
        <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5 sm:col-span-2">
            <Label className="text-xs font-medium text-muted-foreground">Nama Aset <span className="text-destructive">*</span></Label>
            <Input value={namaAset} onChange={(e) => setNamaAset(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
              Kondisi Tercatat (Data Master Sistem)
              <span className="relative group">
                <Info className="h-3.5 w-3.5 text-muted-foreground/60 cursor-help" />
                <span className="absolute left-1/2 -translate-x-1/2 bottom-full mb-2 w-56 px-3 py-2 text-[11px] leading-relaxed text-popover-foreground bg-popover border border-border rounded-md opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50">
                  Kondisi master hanya dapat diubah oleh Super Admin setelah proses rekonsiliasi disetujui Staf Sub Bidang Inventarisasi dan Pelaporan.
                </span>
              </span>
            </Label>
            <div className="flex items-center gap-2 rounded-md border border-border bg-muted/50 px-3 py-2 h-10">
              <span className={`text-sm font-medium ${kondisi === 'Baik' ? 'text-chart-1' : kondisi === 'Rusak Ringan' ? 'text-warning' : kondisi === 'Rusak Berat' ? 'text-destructive' : 'text-foreground'}`}>
                {kondisi || '—'}
              </span>
            </div>
            <p className="text-[11px] text-muted-foreground/70 leading-relaxed">
              Kondisi master hanya dapat diubah oleh Super Admin setelah proses rekonsiliasi disetujui Staf Sub Bidang Inventarisasi dan Pelaporan.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">Tanggal Perolehan</Label>
            <Input type="date" value={tanggalPerolehan} onChange={(e) => setTanggalPerolehan(e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">Nilai Aset / Harga</Label>
            <Input type="number" placeholder="0" value={nilaiAset} onChange={(e) => setNilaiAset(e.target.value)} onWheel={(e) => (e.target as HTMLInputElement).blur()} />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">Masa Manfaat (Tahun)</Label>
            <Input
              type="number"
              min={0}
              placeholder="Opsional, cth: 4"
              value={masaManfaat}
              onChange={(e) => setMasaManfaat(e.target.value)}
              onWheel={(e) => (e.target as HTMLInputElement).blur()}
            />
            <p className="text-[11px] text-muted-foreground">Kosongkan untuk menghapus data masa manfaat.</p>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-muted-foreground">Nomor Register</Label>
            <Input
              placeholder="Otomatis, cth: 0001"
              value={nomorRegister}
              onChange={(e) => setNomorRegister(e.target.value)}
            />
            <p className="text-[11px] text-muted-foreground">Nomor urut register aset. Dapat diubah manual.</p>
          </div>
        </div>
      </section>

      {/* Dynamic Custom Columns based on KIB */}
      {selectedKib && customColumns.length > 0 && (
        <section className="rounded-2xl border border-slate-100 bg-white shadow-sm">
          <div className="flex items-center gap-2 px-5 py-4 border-b border-border">
            <h2 className="text-sm font-semibold text-foreground">Kolom Custom — {kibLabel}</h2>
          </div>
          <div className="p-5 grid grid-cols-1 sm:grid-cols-2 gap-4">
            {customColumns.map((col) => (
              <div key={col.id} className={`space-y-1.5 ${col.options_tree ? 'sm:col-span-2' : ''}`}>
                <Label className="text-xs font-medium text-muted-foreground">{col.name}</Label>
                {col.type === "coded_dropdown" && col.options_tree ? (
                  <CascadingDropdown
                    column={col}
                    value={customData[col.name] || ""}
                    onChange={(v) => setCustomData((p) => ({ ...p, [col.name]: v }))}
                  />
                ) : col.type === "coded_dropdown" && col.options ? (
                  <Select
                    value={customData[col.name] || ""}
                    onValueChange={(v) => setCustomData((p) => ({ ...p, [col.name]: v }))}
                  >
                    <SelectTrigger><SelectValue placeholder={`Pilih ${col.name.toLowerCase()}`} /></SelectTrigger>
                    <SelectContent>
                      {col.options.filter(o => !!o.code).map((o) => (
                        <SelectItem key={o.code} value={o.code}>
                          <span className="font-mono text-muted-foreground mr-2">{o.code}</span>
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : col.type === "dropdown" && col.simple_options ? (
                  <Select
                    value={customData[col.name] || ""}
                    onValueChange={(v) => setCustomData((p) => ({ ...p, [col.name]: v }))}
                  >
                    <SelectTrigger><SelectValue placeholder={`Pilih ${col.name.toLowerCase()}`} /></SelectTrigger>
                    <SelectContent>
                      {col.simple_options.filter(Boolean).map((opt) => (
                        <SelectItem key={opt} value={opt}>{opt}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : col.type === "creatable_text" ? (
                  <CreatableCombobox
                    columnName={col.name}
                    value={customData[col.name] || ""}
                    onChange={(v) => setCustomData((p) => ({ ...p, [col.name]: v }))}
                  />
                ) : (
                  <Input
                    type={col.type === "number" ? "number" : col.type === "date" ? "date" : "text"}
                    value={customData[col.name] || ""}
                    onChange={(e) => setCustomData((p) => ({ ...p, [col.name]: e.target.value }))}
                    onWheel={(e) => col.type === "number" && (e.target as HTMLInputElement).blur()}
                  />
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Media */}
      <section className="rounded-2xl border border-slate-100 bg-white shadow-sm">
        <div className="flex items-center gap-2 px-5 py-4 border-b border-border">
          <Upload className="h-4 w-4 text-primary" />
          <h2 className="text-sm font-semibold text-foreground">Foto Aset</h2>
        </div>
        <div className="p-5">
          {previewUrl ? (
            <div className="relative rounded-lg border border-border bg-muted/30 p-3 flex items-center gap-4">
              <img src={previewUrl} alt="Preview" className="h-24 w-24 rounded-md object-cover border border-border" />
              <div className="flex-1 min-w-0">
                <p className="text-xs font-medium text-foreground truncate">Foto aset</p>
              </div>
              <Button type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive" onClick={removePhoto} disabled={isUploading}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          ) : (
            <div className="relative rounded-lg border-2 border-dashed border-border hover:border-primary/40 transition-colors bg-muted/30 cursor-pointer group">
              <input ref={fileInputRef} type="file" accept="image/*" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" onChange={handleFileUpload} disabled={isUploading} />
              <div className="flex flex-col items-center justify-center py-10 gap-2 text-muted-foreground group-hover:text-foreground/60 transition-colors">
                {isUploading ? (
                  <>
                    <Loader2 className="h-8 w-8 animate-spin text-primary" />
                    <p className="text-xs font-medium">Mengunggah...</p>
                  </>
                ) : (
                  <>
                    <div className="h-10 w-10 rounded-full bg-muted flex items-center justify-center"><ImagePlus className="h-5 w-5" /></div>
                    <p className="text-xs font-medium">Pilih foto baru</p>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="flex items-center justify-end gap-3 pb-4">
        <Button variant="outline" onClick={() => navigate("/dashboard/assets")} disabled={isSubmitting}>Batal</Button>
        <Button className="gap-1.5" onClick={handleSubmit} disabled={isSubmitting}>
          <Save className="h-4 w-4" />
          {isSubmitting ? "Menyimpan..." : "Simpan Perubahan"}
        </Button>
      </div>
    </div>
  );
}
