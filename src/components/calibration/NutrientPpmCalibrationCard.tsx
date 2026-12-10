"use client";

import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Beaker,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Droplets,
  Gauge,
  RefreshCcw,
  Save,
  Sparkles,
} from "lucide-react";
import { Button, Input, Label } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { calibrationService } from "@/lib/services";
import { errorMessage } from "@/lib/errors";
import type { NutrientPpmCalibration } from "@/lib/types";
import {
  calculateAutoTunedYieldFactor,
  calculateDosingFromPpm,
  calculatePpmYieldFactor,
  NUTRIENT_PPM_MAX_TARGET,
} from "@/lib/calibration-math";

interface NutrientPpmCalibrationCardProps {
  isOnline: boolean;
  liveWaterTempC?: number | null;
  onSaved?: (cal: NutrientPpmCalibration) => void;
}

export function NutrientPpmCalibrationCard({
  isOnline,
  liveWaterTempC,
  onSaved,
}: NutrientPpmCalibrationCardProps) {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [current, setCurrent] = useState<NutrientPpmCalibration | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mode, setMode] = useState<"dilution" | "autotune">("dilution");

  // Dilution test inputs
  const [rawWaterPpm, setRawWaterPpm] = useState("100");
  const [sampleWaterL, setSampleWaterL] = useState("10");
  const [sampleDosingMl, setSampleDosingMl] = useState("50");
  const [sampleMeasuredPpm, setSampleMeasuredPpm] = useState("1200");
  const [ppmScale, setPpmScale] = useState<500 | 700>(500);

  // Post-mixing auto-tune inputs
  const [tuneTargetPpm, setTuneTargetPpm] = useState("1200");
  const [tuneActualPpm, setTuneActualPpm] = useState("");

  const loadFromEsp32 = async () => {
    setLoading(true);
    try {
      const cal = await calibrationService.getNutrientPpm();
      setCurrent(cal);
      if (cal?.calibrated) {
        setRawWaterPpm(String(Math.round(cal.rawWaterPpm)));
        if (cal.sampleWaterL && cal.sampleWaterL > 0) setSampleWaterL(String(cal.sampleWaterL));
        if (cal.sampleDosingMl && cal.sampleDosingMl > 0) setSampleDosingMl(String(cal.sampleDosingMl));
        if (cal.sampleMeasuredPpm && cal.sampleMeasuredPpm > 0) setSampleMeasuredPpm(String(Math.round(cal.sampleMeasuredPpm)));
        setPpmScale(cal.ppmScale === 700 ? 700 : 500);
      } else {
        setExpanded(true);
      }
    } catch {
      setExpanded(true);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadFromEsp32();
  }, []);

  const dilutionCalc = useMemo(
    () =>
      calculatePpmYieldFactor(
        Number(rawWaterPpm),
        Number(sampleMeasuredPpm),
        Number(sampleWaterL),
        Number(sampleDosingMl)
      ),
    [rawWaterPpm, sampleMeasuredPpm, sampleWaterL, sampleDosingMl]
  );

  const previewCalibration: NutrientPpmCalibration | null = useMemo(() => {
    if (!dilutionCalc.valid) return null;
    return {
      calibrated: true,
      rawWaterPpm: Number(rawWaterPpm),
      ppmYieldFactor: dilutionCalc.ppmYieldFactor,
      ppmScale,
    };
  }, [dilutionCalc, rawWaterPpm, ppmScale]);

  const autoTuneCalc = useMemo(() => {
    if (!current?.calibrated) return null;
    if (!tuneActualPpm.trim()) return null;
    return calculateAutoTunedYieldFactor(
      current.ppmYieldFactor,
      current.rawWaterPpm,
      Number(tuneTargetPpm),
      Number(tuneActualPpm)
    );
  }, [current, tuneTargetPpm, tuneActualPpm]);

  const handleSaveDilution = async () => {
    if (!dilutionCalc.valid) {
      toast(dilutionCalc.error || "Data uji encer tidak valid.", "error");
      return;
    }
    setSaving(true);
    try {
      const saved = await calibrationService.saveNutrientPpm({
        rawWaterPpm: Number(rawWaterPpm),
        ppmYieldFactor: dilutionCalc.ppmYieldFactor,
        sampleWaterL: Number(sampleWaterL),
        sampleDosingMl: Number(sampleDosingMl),
        sampleMeasuredPpm: Number(sampleMeasuredPpm),
        waterTempC: liveWaterTempC != null && Number.isFinite(liveWaterTempC) ? liveWaterTempC : undefined,
        ppmScale,
        operator: "operator",
      });
      setCurrent(saved);
      onSaved?.(saved);
      toast(
        `Kalibrasi PPM disimpan ke ESP32 (k = ${saved.ppmYieldFactor.toFixed(1)}, Air Baku = ${Math.round(saved.rawWaterPpm)} PPM). Jadwal PPM aktif otomatis memakai nilai ini.`,
        "success"
      );
    } catch (err) {
      toast(`Gagal menyimpan kalibrasi PPM: ${errorMessage(err)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const handleApplyAutoTune = async () => {
    if (!current?.calibrated || !autoTuneCalc?.valid) return;
    setSaving(true);
    try {
      const saved = await calibrationService.saveNutrientPpm({
        rawWaterPpm: current.rawWaterPpm,
        ppmYieldFactor: autoTuneCalc.recommendedK,
        sampleWaterL: current.sampleWaterL,
        sampleDosingMl: current.sampleDosingMl,
        sampleMeasuredPpm: current.sampleMeasuredPpm,
        waterTempC: liveWaterTempC != null && Number.isFinite(liveWaterTempC) ? liveWaterTempC : current.waterTempC,
        ppmScale: current.ppmScale ?? ppmScale,
        operator: "operator-autotune",
      });
      setCurrent(saved);
      setTuneActualPpm("");
      onSaved?.(saved);
      toast(
        `Auto-Tune diterapkan ke ESP32! Koefisien k baru = ${saved.ppmYieldFactor.toFixed(2)} PPM/(mL/L).`,
        "success"
      );
    } catch (err) {
      toast(`Gagal menerapkan Auto-Tune: ${errorMessage(err)}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const applySamplePreset = (liters: number, mlPerChannel: number) => {
    setSampleWaterL(String(liters));
    setSampleDosingMl(String(mlPerChannel));
  };

  const isCalibrated = Boolean(current?.calibrated && current.ppmYieldFactor > 0);
  const calibratedAtLabel =
    current?.calibratedAtMs && current.calibratedAtMs > 1704067200000
      ? new Date(current.calibratedAtMs).toLocaleString("id-ID", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : null;

  return (
    <div className="mb-6 rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4 bg-slate-50/70 border-b border-slate-100">
        <div className="flex items-center gap-3">
          <div className={`flex h-10 w-10 items-center justify-center rounded-xl ${isCalibrated ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
            <Beaker className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-bold text-slate-900">
                Kalibrasi Nutrisi PPM (TDS Pen Meter • AB Mix 1:1)
              </h2>
              {loading ? (
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-500">
                  Memuat dari ESP32...
                </span>
              ) : isCalibrated ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  <CheckCircle2 className="h-3 w-3" />
                  Terkalibrasi • k = {current!.ppmYieldFactor.toFixed(1)} • Air Baku {Math.round(current!.rawWaterPpm)} PPM
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                  <AlertTriangle className="h-3 w-3" />
                  Belum Dikalibrasi (PPM Mode Diblokir)
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Otoritas ESP32 (NVS + MicroSD) • Plafon aman maks {NUTRIENT_PPM_MAX_TARGET} PPM • Kalibrasi ulang otomatis berlaku untuk semua jadwal PPM aktif.
              {calibratedAtLabel ? ` • Diperbarui: ${calibratedAtLabel}` : ""}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void loadFromEsp32()} disabled={loading}>
            <RefreshCcw className={`h-3.5 w-3.5 mr-1.5 ${loading ? "animate-spin" : ""}`} />
            Muat Ulang
          </Button>
          <Button variant="outline" size="sm" onClick={() => setExpanded((v) => !v)}>
            {expanded ? (
              <>Tutup <ChevronUp className="h-4 w-4 ml-1" /></>
            ) : (
              <>Atur / Kalibrasi <ChevronDown className="h-4 w-4 ml-1" /></>
            )}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="p-5 space-y-5">
          {/* Sub-tabs */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setMode("dilution")}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  mode === "dilution"
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                1. Kalibrasi Uji Encer (Benchtop)
              </button>
              <button
                type="button"
                disabled={!isCalibrated}
                onClick={() => setMode("autotune")}
                className={`cursor-pointer rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  mode === "autotune"
                    ? "bg-emerald-700 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                <Sparkles className="h-3.5 w-3.5 inline mr-1" />
                2. Verifikasi & Auto-Tune Tangki
              </button>
            </div>
            {liveWaterTempC != null && Number.isFinite(liveWaterTempC) && (
              <div className="text-xs text-slate-600 bg-blue-50 border border-blue-100 px-2.5 py-1 rounded-lg">
                Suhu Air Tangki (DS18B20): <strong className="text-blue-700">{liveWaterTempC.toFixed(1)} °C</strong>
              </div>
            )}
          </div>

          {mode === "dilution" ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 space-y-4">
                <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3 text-xs text-amber-900 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong>Jangan celupkan TDS pen ke pekatan murni A/B!</strong> Ambil sampel air baku (disarankan 10 L agar lebih presisi), ukur <strong>PPM Air Baku</strong>, tambahkan pekatan A &amp; B dengan volume sama (rasio 1:1), aduk rata, lalu ukur <strong>PPM Campuran</strong>. Gunakan pen meter yang sama saat pengecekan rutin.
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label required>1. PPM Air Baku (Pen Meter)</Label>
                    <Input
                      type="number"
                      min={0}
                      max={1000}
                      value={rawWaterPpm}
                      onChange={(e) => setRawWaterPpm(e.target.value)}
                      unit="ppm"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <Label required>2. Volume Air Sampel Uji</Label>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          onClick={() => applySamplePreset(1, 5)}
                          className="cursor-pointer rounded bg-slate-100 hover:bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700"
                        >
                          1 L (5 mL)
                        </button>
                        <button
                          type="button"
                          onClick={() => applySamplePreset(10, 50)}
                          className="cursor-pointer rounded bg-slate-100 hover:bg-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700"
                        >
                          10 L (50 mL)
                        </button>
                      </div>
                    </div>
                    <Input
                      type="number"
                      min={0.5}
                      step="0.5"
                      value={sampleWaterL}
                      onChange={(e) => setSampleWaterL(e.target.value)}
                      unit="L"
                    />
                  </div>
                  <div>
                    <Label required>3. Pekatan Uji per Saluran (A &amp; B)</Label>
                    <Input
                      type="number"
                      min={0.5}
                      step="0.5"
                      value={sampleDosingMl}
                      onChange={(e) => setSampleDosingMl(e.target.value)}
                      unit="mL"
                    />
                    <p className="text-[11px] text-slate-500 mt-1">
                      Masukkan {sampleDosingMl || "0"} mL A + {sampleDosingMl || "0"} mL B (rasio 1:1).
                    </p>
                  </div>
                  <div>
                    <Label required>4. PPM Campuran Terukur</Label>
                    <Input
                      type="number"
                      min={1}
                      max={9999}
                      value={sampleMeasuredPpm}
                      onChange={(e) => setSampleMeasuredPpm(e.target.value)}
                      unit="ppm"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                  <div className="flex items-center gap-2 text-xs text-slate-600">
                    <span className="font-medium">Skala Pen TDS (Referensi EC):</span>
                    <button
                      type="button"
                      onClick={() => setPpmScale(500)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold border ${
                        ppmScale === 500
                          ? "border-blue-500 bg-blue-50 text-blue-700"
                          : "border-slate-200 bg-white text-slate-600"
                      }`}
                    >
                      500 (NaCl / Umum)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPpmScale(700)}
                      className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-semibold border ${
                        ppmScale === 700
                          ? "border-blue-500 bg-blue-50 text-blue-700"
                          : "border-slate-200 bg-white text-slate-600"
                      }`}
                    >
                      700 (442 / Truncheon)
                    </button>
                  </div>

                  <Button
                    variant="primary"
                    disabled={!isOnline || !dilutionCalc.valid || saving}
                    onClick={() => void handleSaveDilution()}
                  >
                    <Save className="h-4 w-4 mr-1.5" />
                    {saving ? "Menyimpan ke ESP32..." : "Simpan Kalibrasi PPM ke ESP32"}
                  </Button>
                </div>
              </div>

              {/* Right preview column */}
              <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  <Gauge className="h-4 w-4 text-emerald-600" />
                  Hasil Kalkulasi Koefisien Nutrisi (k)
                </div>

                {dilutionCalc.valid ? (
                  <>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-center">
                        <div className="text-[11px] text-slate-500">ΔPPM Uji</div>
                        <div className="text-sm font-bold text-slate-900">+{dilutionCalc.deltaPpm}</div>
                      </div>
                      <div className="rounded-lg bg-white border border-slate-200 p-2.5 text-center">
                        <div className="text-[11px] text-slate-500">Konsentrasi</div>
                        <div className="text-sm font-bold text-slate-900">{dilutionCalc.concentrationMlPerL} mL/L</div>
                      </div>
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-center">
                        <div className="text-[11px] text-emerald-700 font-medium">Faktor k</div>
                        <div className="text-base font-extrabold text-emerald-700">{dilutionCalc.ppmYieldFactor}</div>
                      </div>
                    </div>

                    {dilutionCalc.warning && (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-[11px] text-amber-800">
                        {dilutionCalc.warning}
                      </div>
                    )}

                    <div>
                      <div className="text-[11px] font-semibold text-slate-600 mb-1.5 flex items-center gap-1">
                        <Droplets className="h-3.5 w-3.5 text-blue-600" />
                        Simulasi Tangki 100 L (Rasio 1:1):
                      </div>
                      <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100 text-xs">
                        {[800, 1000, 1200, 1500].map((target) => {
                          const sim = calculateDosingFromPpm(target, 100, previewCalibration);
                          return (
                            <div key={target} className="flex items-center justify-between px-3 py-1.5">
                              <span className="font-semibold text-slate-700">
                                {target} PPM <span className="text-[10px] font-normal text-slate-400">(~{(target / ppmScale).toFixed(2)} EC)</span>
                              </span>
                              {sim.valid ? (
                                <span className="font-mono font-semibold text-emerald-700">
                                  {sim.dosingAml} mL A + {sim.dosingBml} mL B
                                </span>
                              ) : (
                                <span className="text-slate-400">–</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                    {dilutionCalc.error}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-7 space-y-4">
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 text-xs text-blue-900">
                  Setelah menjalankan <strong>Test Mixing</strong> atau batch fertigasi pertama di tangki besar, aduk homogen lalu celupkan TDS pen ke tangki mixing. Jika selisih melebihi <strong>±5%</strong>, gunakan 1-klik Auto-Tune untuk menyempurnakan faktor <strong>k</strong> di ESP32.
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <Label required>Target PPM Batch</Label>
                    <Input
                      type="number"
                      min={1}
                      max={NUTRIENT_PPM_MAX_TARGET}
                      value={tuneTargetPpm}
                      onChange={(e) => setTuneTargetPpm(e.target.value)}
                      unit="ppm"
                    />
                  </div>
                  <div>
                    <Label required>PPM Aktual Tangki (Pen Meter)</Label>
                    <Input
                      type="number"
                      min={1}
                      max={9999}
                      value={tuneActualPpm}
                      onChange={(e) => setTuneActualPpm(e.target.value)}
                      unit="ppm"
                      placeholder="Misal: 1120"
                    />
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
                  Evaluasi Akurasi Lapangan
                </div>
                {!autoTuneCalc ? (
                  <p className="text-xs text-slate-500">
                    Masukkan hasil pengukuran PPM aktual tangki untuk menghitung deviasi dan rekomendasi koreksi faktor <strong>k</strong>.
                  </p>
                ) : !autoTuneCalc.valid ? (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700">
                    {autoTuneCalc.error}
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">Selisih Pengukuran:</span>
                      <span className={`font-bold ${autoTuneCalc.withinTolerance ? "text-emerald-700" : "text-amber-700"}`}>
                        {autoTuneCalc.signedErrorPpm >= 0 ? "+" : ""}
                        {autoTuneCalc.signedErrorPpm} PPM ({autoTuneCalc.errorPct}%)
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-600">Koefisien k Saat Ini → Rekomendasi:</span>
                      <span className="font-mono font-bold text-slate-900">
                        {current!.ppmYieldFactor.toFixed(1)} → <span className="text-emerald-700">{autoTuneCalc.recommendedK}</span>
                      </span>
                    </div>
                    {autoTuneCalc.withinTolerance ? (
                      <div className="rounded-lg bg-emerald-50 border border-emerald-200 p-2.5 text-xs text-emerald-800">
                        Hasil sudah sangat akurat (deviasi ≤ ±5%). Koreksi opsional jika ingin lebih presisi.
                      </div>
                    ) : (
                      <div className="rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-800">
                        Deviasi &gt; ±5%. Disarankan menerapkan koreksi faktor <strong>k</strong> baru ke ESP32.
                      </div>
                    )}
                    <Button
                      variant="primary"
                      size="sm"
                      className="w-full"
                      disabled={!isOnline || saving}
                      onClick={() => void handleApplyAutoTune()}
                    >
                      <Sparkles className="h-3.5 w-3.5 mr-1.5" />
                      {saving ? "Menerapkan..." : `Terapkan k = ${autoTuneCalc.recommendedK} ke ESP32`}
                    </Button>
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
