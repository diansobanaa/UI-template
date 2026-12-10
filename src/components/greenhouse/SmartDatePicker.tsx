"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { formatLocalYmd } from "@/lib/telemetry-presentation";
import type { RangeId } from "@/app/greenhouse/[ghId]/range-types";

const MONTHS_ID = [
  "Januari", "Februari", "Maret", "April", "Mei", "Juni",
  "Juli", "Agustus", "September", "Oktober", "November", "Desember",
];
const DAYS_ID = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];

function shiftYmd(ymd: string, deltaDays: number): string {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + deltaDays);
  return formatLocalYmd(d);
}

function formatReadableId(ymd: string, todayYmd: string, yesterdayYmd: string): string {
  if (ymd === todayYmd) {
    const d = new Date(`${ymd}T12:00:00`);
    return `Hari Ini · ${d.getDate()} ${MONTHS_ID[d.getMonth()].slice(0, 3)}`;
  }
  if (ymd === yesterdayYmd) {
    const d = new Date(`${ymd}T12:00:00`);
    return `Kemarin · ${d.getDate()} ${MONTHS_ID[d.getMonth()].slice(0, 3)}`;
  }
  const d = new Date(`${ymd}T12:00:00`);
  return `${d.getDate()} ${MONTHS_ID[d.getMonth()].slice(0, 3)} ${d.getFullYear()}`;
}

export interface SmartDatePickerProps {
  selectedDate: string; // "" means Today (Live)
  range: RangeId;
  availableDates?: string[]; // YYYY-MM-DD dates recorded on MicroSD
  onSelectDate: (ymd: string) => void; // "" returns to Today Live 24H
  onSelectRange: (range: RangeId) => void;
}

export function SmartDatePicker({
  selectedDate,
  range,
  availableDates = [],
  onSelectDate,
  onSelectRange,
}: SmartDatePickerProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const todayYmd = formatLocalYmd(new Date());
  const yesterdayYmd = shiftYmd(todayYmd, -1);
  const twoDaysAgoYmd = shiftYmd(todayYmd, -2);
  const threeDaysAgoYmd = shiftYmd(todayYmd, -3);
  const activeYmd = selectedDate || todayYmd;
  const isToday = !selectedDate || selectedDate === todayYmd;

  const [viewYear, setViewYear] = useState(() => Number(activeYmd.slice(0, 4)));
  const [viewMonth, setViewMonth] = useState(() => Number(activeYmd.slice(5, 7)) - 1);

  useEffect(() => {
    const dY = Number(activeYmd.slice(0, 4));
    const dM = Number(activeYmd.slice(5, 7)) - 1;
    if (Number.isFinite(dY) && Number.isFinite(dM)) {
      setViewYear(dY);
      setViewMonth(dM);
    }
  }, [activeYmd, open]);

  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDocDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const availSet = useMemo(() => {
    const s = new Set<string>(availableDates);
    s.add(todayYmd);
    return s;
  }, [availableDates, todayYmd]);

  const calendarCells = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const prevMonthDays = new Date(viewYear, viewMonth, 0).getDate();
    const cells: Array<{ ymd: string; day: number; inMonth: boolean }> = [];

    for (let i = firstDay - 1; i >= 0; i--) {
      const d = new Date(viewYear, viewMonth - 1, prevMonthDays - i);
      cells.push({ ymd: formatLocalYmd(d), day: d.getDate(), inMonth: false });
    }
    for (let day = 1; day <= daysInMonth; day++) {
      const d = new Date(viewYear, viewMonth, day);
      cells.push({ ymd: formatLocalYmd(d), day, inMonth: true });
    }
    while (cells.length < 42) {
      const nextIdx = cells.length - (firstDay + daysInMonth) + 1;
      const d = new Date(viewYear, viewMonth + 1, nextIdx);
      cells.push({ ymd: formatLocalYmd(d), day: d.getDate(), inMonth: false });
    }
    return cells;
  }, [viewYear, viewMonth]);

  const stepMonth = (delta: number) => {
    const d = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
  };

  const handleStepDay = (delta: number) => {
    const next = shiftYmd(activeYmd, delta);
    if (next > todayYmd) return;
    if (next === todayYmd) {
      onSelectDate("");
    } else {
      onSelectDate(next);
    }
  };

  const pickDate = (ymd: string) => {
    if (ymd > todayYmd) return;
    onSelectDate(ymd === todayYmd ? "" : ymd);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative flex items-center">
      {/* Inline 1-Click Day Stepper + Trigger Pill */}
      <div className="flex items-center overflow-hidden rounded-xl border border-white/15 bg-black/30 shadow-sm">
        <button
          type="button"
          onClick={() => handleStepDay(-1)}
          title="Mundur 1 Hari (Kemarin)"
          className="grid h-8 w-7 cursor-pointer place-items-center text-slate-300 transition hover:bg-white/10 hover:text-white"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className={`flex h-8 cursor-pointer items-center gap-1.5 border-x border-white/10 px-2.5 text-[11px] font-semibold transition ${
            !isToday
              ? "bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
              : "text-slate-100 hover:bg-white/10"
          }`}
          title="Pilih Tanggal Arsip atau Preset Cepat"
        >
          <Calendar className={`h-3.5 w-3.5 ${!isToday ? "text-amber-300" : "text-emerald-400"}`} />
          <span className="whitespace-nowrap font-mono">
            {formatReadableId(activeYmd, todayYmd, yesterdayYmd)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => handleStepDay(1)}
          disabled={isToday}
          title={isToday ? "Sudah di Hari Ini" : "Maju 1 Hari"}
          className={`grid h-8 w-7 place-items-center transition ${
            isToday
              ? "cursor-not-allowed text-slate-600"
              : "cursor-pointer text-slate-300 hover:bg-white/10 hover:text-white"
          }`}
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Custom AgroTech Dark-Emerald Calendar Popover */}
      {open && (
        <div className="absolute right-0 top-10 z-50 w-[320px] sm:w-[360px] rounded-2xl border border-emerald-400/25 bg-[#061822]/98 p-3.5 shadow-[0_24px_64px_rgba(0,0,0,0.75)] backdrop-blur-xl">
          {/* Quick Presets Row */}
          <div className="mb-3">
            <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-400">
              <span>Pilih Cepat</span>
              {!isToday && (
                <button
                  type="button"
                  onClick={() => pickDate(todayYmd)}
                  className="inline-flex cursor-pointer items-center gap-1 text-emerald-300 hover:underline"
                >
                  <RotateCcw className="h-2.5 w-2.5" /> Live Hari Ini
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { label: "Hari Ini", ymd: todayYmd, active: isToday && range === "24H" },
                { label: "Kemarin", ymd: yesterdayYmd, active: selectedDate === yesterdayYmd },
                { label: "2 Hari Lalu", ymd: twoDaysAgoYmd, active: selectedDate === twoDaysAgoYmd },
                { label: "3 Hari Lalu", ymd: threeDaysAgoYmd, active: selectedDate === threeDaysAgoYmd },
              ].map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => pickDate(p.ymd)}
                  className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                    p.active
                      ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                      : "border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/20 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {p.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => { onSelectDate(""); onSelectRange("7D"); setOpen(false); }}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  range === "7D" && !selectedDate
                    ? "border-sky-400/60 bg-sky-500/20 text-sky-200"
                    : "border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/20 hover:bg-white/10 hover:text-white"
                }`}
              >
                7 Hari (7D)
              </button>
              <button
                type="button"
                onClick={() => { onSelectDate(""); onSelectRange("30D"); setOpen(false); }}
                className={`cursor-pointer rounded-lg border px-2 py-1.5 text-[10px] font-semibold transition ${
                  range === "30D" && !selectedDate
                    ? "border-violet-400/60 bg-violet-500/20 text-violet-200"
                    : "border-white/10 bg-white/[0.04] text-slate-300 hover:border-white/20 hover:bg-white/10 hover:text-white"
                }`}
              >
                30 Hari (30D)
              </button>
            </div>
          </div>

          {/* Month Header */}
          <div className="mb-2 flex items-center justify-between border-t border-white/10 pt-2.5">
            <button
              type="button"
              onClick={() => stepMonth(-1)}
              className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
            <div className="text-xs font-bold text-white">
              {MONTHS_ID[viewMonth]} {viewYear}
            </div>
            <button
              type="button"
              onClick={() => stepMonth(1)}
              className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg border border-white/10 bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Weekday Labels */}
          <div className="mb-1 grid grid-cols-7 text-center text-[10px] font-semibold text-slate-500">
            {DAYS_ID.map((d) => (
              <span key={d} className={d === "Min" ? "text-rose-400/80" : ""}>{d}</span>
            ))}
          </div>

          {/* Calendar Grid */}
          <div className="grid grid-cols-7 gap-1">
            {calendarCells.map((c) => {
              const isFuture = c.ymd > todayYmd;
              const isSelected = c.ymd === activeYmd;
              const isTodayCell = c.ymd === todayYmd;
              const hasSdData = availSet.has(c.ymd) && !isFuture;
              return (
                <button
                  key={c.ymd}
                  type="button"
                  disabled={isFuture}
                  onClick={() => pickDate(c.ymd)}
                  title={hasSdData ? `${c.ymd} • Data tersedia di MicroSD` : c.ymd}
                  className={`relative flex h-8 flex-col items-center justify-center rounded-lg text-[11px] font-mono transition ${
                    isSelected
                      ? "bg-emerald-500 font-bold text-white shadow-[0_0_12px_rgba(16,185,129,0.45)]"
                      : isFuture
                      ? "cursor-not-allowed text-slate-700"
                      : !c.inMonth
                      ? "cursor-pointer text-slate-600 hover:bg-white/5"
                      : isTodayCell
                      ? "cursor-pointer border border-emerald-400/40 bg-emerald-500/10 font-bold text-emerald-300 hover:bg-emerald-500/20"
                      : "cursor-pointer text-slate-200 hover:bg-white/10"
                  }`}
                >
                  <span>{c.day}</span>
                  {hasSdData && (
                    <span
                      className={`mt-0.5 h-1 w-1 rounded-full ${
                        isSelected ? "bg-white" : "bg-emerald-400"
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* MicroSD Data Legend */}
          <div className="mt-2.5 flex items-center justify-between border-t border-white/10 pt-2 text-[9px] text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
              Ada rekaman MicroSD ({availableDates.length > 0 ? `${availableDates.length} hari` : "Hari ini"})
            </span>
            <span className="font-mono text-slate-500">WIB Local</span>
          </div>
        </div>
      )}
    </div>
  );
}
