"use client";

import { useEffect, useState, useRef, useCallback } from "react";
import {
  History,
  Clock,
  Calendar,
  CheckCircle2,
  RefreshCw,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cpu,
  Globe,
  Radio,
} from "lucide-react";
import { fertigationService } from "@/lib/services";
import type { WellPumpLogItem } from "@/lib/api/contracts";

interface WellPumpHistoryLogProps {
  dark?: boolean;
  className?: string;
}

const BATCH_LIMIT = 30;

export function WellPumpHistoryLog({
  dark = false,
  className = "",
}: WellPumpHistoryLogProps) {
  const [isOpen, setIsOpen] = useState(true);
  const [logs, setLogs] = useState<WellPumpLogItem[]>([]);
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [totalCount, setTotalCount] = useState<number>(0);
  const hasLoadedOnceRef = useRef(false);
  const inFlightRef = useRef(false);

  const fetchInitialLogs = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoadingInitial(true);
    setError(null);
    try {
      const res = await fertigationService.getWellPumpLogs(0, BATCH_LIMIT);
      setLogs(res.items || []);
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
      setTotalCount(res.total || (res.items ? res.items.length : 0));
      hasLoadedOnceRef.current = true;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Gagal memuat riwayat Well Pump.";
      setError(msg);
    } finally {
      inFlightRef.current = false;
      setLoadingInitial(false);
    }
  }, []);

  const handleLoadMore = async () => {
    if (inFlightRef.current || !hasMore || nextCursor === null) return;
    inFlightRef.current = true;
    setLoadingMore(true);
    setError(null);
    try {
      const res = await fertigationService.getWellPumpLogs(nextCursor, BATCH_LIMIT);
      const newItems = res.items || [];
      setLogs((prev) => {
        const existingRaws = new Set(prev.map((item) => item.raw));
        const deduplicated = newItems.filter((item) => !existingRaws.has(item.raw));
        return [...prev, ...deduplicated];
      });
      setHasMore(res.hasMore);
      setNextCursor(res.nextCursor);
      setTotalCount(res.total || 0);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Gagal memuat log berikutnya.";
      setError(msg);
    } finally {
      inFlightRef.current = false;
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (isOpen && !hasLoadedOnceRef.current) {
      void fetchInitialLogs();
    }
  }, [isOpen, fetchInitialLogs]);

  const renderSourceBadge = (source: string) => {
    const s = source.toLowerCase();
    if (s.includes("schedule")) {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
            dark
              ? "border-sky-500/30 bg-sky-500/10 text-sky-300"
              : "border-sky-200 bg-sky-50 text-sky-700"
          }`}
          title="Diaktifkan oleh Jadwal Otomatis"
        >
          <Clock className="h-3 w-3" />
          <span>schedule</span>
        </span>
      );
    }
    if (s.includes("fisik") || s.includes("btn") || s.includes("panel")) {
      return (
        <span
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
            dark
              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
              : "border-amber-200 bg-amber-50 text-amber-700"
          }`}
          title="Diaktifkan oleh Tombol Fisik Panel Box"
        >
          <Radio className="h-3 w-3" />
          <span>manual tombol fisik</span>
        </span>
      );
    }
    return (
      <span
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-medium ${
          dark
            ? "border-indigo-500/30 bg-indigo-500/10 text-indigo-300"
            : "border-indigo-200 bg-indigo-50 text-indigo-700"
        }`}
        title="Diaktifkan manual melalui Web UI"
      >
        <Globe className="h-3 w-3" />
        <span>manual web ui</span>
      </span>
    );
  };

  return (
    <div
      className={`mt-4 rounded-xl border transition-all ${
        dark
          ? "border-slate-800 bg-slate-900/40 text-slate-200"
          : "border-slate-200 bg-slate-50/50 text-slate-800"
      } ${className}`}
    >
      {/* Header / Toggle Button */}
      <div className="flex items-center justify-between p-3.5">
        <button
          type="button"
          onClick={() => setIsOpen((prev) => !prev)}
          className="flex flex-1 items-center gap-2 text-left cursor-pointer group"
        >
          <div
            className={`flex h-7 w-7 items-center justify-center rounded-lg border ${
              dark
                ? "border-slate-700 bg-slate-800 text-sky-400 group-hover:border-sky-500"
                : "border-slate-200 bg-white text-sky-600 group-hover:border-sky-400"
            }`}
          >
            <History className="h-4 w-4" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold tracking-tight">Riwayat Operasi Well Pump</span>
              {totalCount > 0 && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                    dark ? "bg-slate-800 text-slate-300" : "bg-slate-200 text-slate-700"
                  }`}
                >
                  {totalCount} log
                </span>
              )}
            </div>
            <p className="text-[10px] text-slate-400">Pencatatan siklus selesai, durasi & sumber aktivasi</p>
          </div>
        </button>

        <div className="flex items-center gap-1.5">
          {isOpen && (
            <button
              type="button"
              onClick={() => void fetchInitialLogs()}
              disabled={loadingInitial || loadingMore}
              className={`rounded-lg p-1.5 transition-colors border ${
                dark
                  ? "border-slate-700/60 bg-slate-800/80 hover:bg-slate-700 text-slate-300"
                  : "border-slate-200 bg-white hover:bg-slate-100 text-slate-600"
              } disabled:opacity-40 cursor-pointer`}
              title="Segarkan riwayat log"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingInitial ? "animate-spin text-sky-400" : ""}`} />
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsOpen((prev) => !prev)}
            className={`rounded-lg p-1.5 transition-colors border ${
              dark
                ? "border-slate-700/60 bg-slate-800/80 hover:bg-slate-700 text-slate-300"
                : "border-slate-200 bg-white hover:bg-slate-100 text-slate-600"
            } cursor-pointer`}
            title={isOpen ? "Tutup riwayat" : "Buka riwayat"}
          >
            {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Expanded Content */}
      {isOpen && (
        <div className="border-t border-slate-700/20 p-3.5 pt-3 space-y-3">
          {/* Error Message */}
          {error && (
            <div className="flex items-center justify-between rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 text-xs text-rose-400">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
              <button
                type="button"
                onClick={() => void fetchInitialLogs()}
                className="rounded border border-rose-400/40 px-2 py-0.5 text-[11px] font-bold text-rose-300 hover:bg-rose-500/20"
              >
                Coba Lagi
              </button>
            </div>
          )}

          {/* Initial Loading Skeleton */}
          {loadingInitial && logs.length === 0 && (
            <div className="space-y-2 py-2">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className={`h-14 animate-pulse rounded-lg border ${
                    dark ? "border-slate-800 bg-slate-800/40" : "border-slate-200 bg-slate-100/70"
                  }`}
                />
              ))}
            </div>
          )}

          {/* Empty State */}
          {!loadingInitial && logs.length === 0 && !error && (
            <div className="py-6 text-center text-xs text-slate-400">
              <Cpu className="mx-auto mb-1.5 h-6 w-6 opacity-40 text-sky-400" />
              <p className="font-medium">Belum ada riwayat operasi Well Pump tercatat.</p>
              <p className="text-[10px] opacity-75 mt-0.5">
                Setiap siklus pompa yang berhasil diselesaikan akan tercatat otomatis di sini.
              </p>
            </div>
          )}

          {/* Log Entries List */}
          {logs.length > 0 && (
            <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
              {logs.map((item, idx) => (
                <div
                  key={`${item.timestamp}-${item.source}-${idx}`}
                  className={`rounded-lg border p-2.5 transition-all text-xs ${
                    dark
                      ? "border-slate-800/90 bg-slate-800/30 hover:border-slate-700 hover:bg-slate-800/50"
                      : "border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    {/* Timestamp */}
                    <div className="flex items-center gap-1.5 font-mono text-slate-300 text-[11px]">
                      <Calendar className="h-3 w-3 text-slate-400 shrink-0" />
                      <span className="font-semibold text-slate-200">{item.timestamp || "Waktu Selesai"}</span>
                    </div>

                    {/* Status Pill */}
                    <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-400">
                      <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                      <span>{item.status || "sukses"}</span>
                    </span>
                  </div>

                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/10 pt-2 text-[11px]">
                    {/* Duration */}
                    <div className="flex items-center gap-1.5 text-slate-400">
                      <Clock className="h-3 w-3 text-amber-400 shrink-0" />
                      <span>Durasi:</span>
                      <span className="font-mono font-semibold text-slate-200">
                        {item.duration || "00 jam 00 menit 00 detik"}
                      </span>
                    </div>

                    {/* Source */}
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] text-slate-400">Sumber:</span>
                      {renderSourceBadge(item.source)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Lazy Load Button ("Muat 30 log lebih lama") */}
          {hasMore && (
            <div className="pt-1 text-center">
              <button
                type="button"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer ${
                  dark
                    ? "border-sky-500/30 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 active:scale-95"
                    : "border-sky-300 bg-sky-50 text-sky-700 hover:bg-sky-100 active:scale-95"
                } disabled:opacity-50`}
              >
                {loadingMore ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Memuat...</span>
                  </>
                ) : (
                  <>
                    <span>↓ Muat 30 log lebih lama</span>
                  </>
                )}
              </button>
            </div>
          )}

          {/* Loaded All Notice */}
          {!hasMore && logs.length > 0 && (
            <p className="pt-1 text-center text-[10px] text-slate-400">
              Semua riwayat telah dimuat ({logs.length} entri).
            </p>
          )}
        </div>
      )}
    </div>
  );
}
