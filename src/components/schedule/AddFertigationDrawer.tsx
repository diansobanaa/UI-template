"use client";

import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { getSystemDate, toIsoDateString } from "@/lib/cropCycleProcessor";
import { AlertCircle, ArrowRight, BookmarkPlus, CalendarClock, CheckCircle2, Clock, Droplets, FlaskConical, ShieldCheck, Zap } from "lucide-react";
import { Button, Checkbox, FieldError, InfoNote, Input, Label, RadioCard, Select, Textarea, Toggle } from "@/components/ui/primitives";
import { ConfirmDialog, Drawer } from "@/components/ui/overlay";
import { number, required, time as timeValid, assertValid, type FieldErrors } from "@/lib/validation";
import type { FertigationSchedule, NutrientPpmCalibration, Recipe, RepeatMode, TriggerType } from "@/lib/types";
import { calibrationService, recipeService } from "@/lib/services";
import { calculateDosingFromPpm, NUTRIENT_PPM_MAX_TARGET } from "@/lib/calibration-math";
import { resolveFertigationTrigger } from "@/lib/scheduleTriggers";
import { stripPrefixes, calculateScheduleNextRun, parseTimeToMinutes } from "@/lib/fertigationPairedRows";
import { useDrawerForm } from "./useDrawerForm";

function calculateIntervalRuns(startTime: string, endTime: string, intervalMin: number): number {
  if (!startTime || !endTime || !intervalMin || intervalMin <= 0) return 0;
  const start = parseTimeToMinutes(startTime);
  const end = parseTimeToMinutes(endTime);
  if (end <= start) return 0;
  return Math.floor((end - start) / intervalMin) + 1;
}

const DAY_OPTIONS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function AddFertigationDrawer({
  open,
  onClose,
  ghId,
  ghCode,
  recipes,
  dosingComponents,
  initial,
  tankCapacityL,
  isFallbackMode = false,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  ghId: string;
  ghCode: string;
  recipes: Array<Recipe | { id: string; name: string; waterL: number; dosingAml?: number; dosingBml?: number; dosingChannels?: Array<{ componentId: string; requestedMl: number; calibrationId?: string; calibrationVersion?: number }> }>;
  dosingComponents: Array<{ componentId: string; name: string; channel?: string; calibrationId?: string; calibrationVersion?: number }>;
  /** When provided the drawer runs in EDIT mode pre-filled with this schedule. */
  initial?: FertigationSchedule | null;
  tankCapacityL?: number;
  isFallbackMode?: boolean;
  onSubmit: (input: Omit<FertigationSchedule, "id">, initial: FertigationSchedule | null) => Promise<void>;
}) {
  const editing = Boolean(initial);
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [recipeId, setRecipeId] = useState(initial?.recipeId ?? "");
  const [recipeList, setRecipeList] = useState<Array<Recipe | { id: string; name: string; waterL: number; dosingAml?: number; dosingBml?: number; dosingChannels?: Array<{ componentId: string; requestedMl: number; calibrationId?: string; calibrationVersion?: number }> }>>(recipes);
  const [recipeName, setRecipeName] = useState("");
  const [savingRecipe, setSavingRecipe] = useState(false);
  const [recipeMessage, setRecipeMessage] = useState<{ type: "success" | "error"; text: string } | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [trigger, setTrigger] = useState<TriggerType>(() => resolveFertigationTrigger(initial));
  const [time, setTime] = useState("06:00");
  const [endTime, setEndTime] = useState("12:00");
  const [repeat, setRepeat] = useState<RepeatMode>("Every Day");
  const [days, setDays] = useState<string[]>(["Mon", "Wed", "Fri"]);
  const [intervalH, setIntervalH] = useState("4");
  const [intervalM, setIntervalM] = useState("0");
  const [date, setDate] = useState(() => toIsoDateString(getSystemDate()));
  const [targetMode, setTargetMode] = useState<"volume" | "ppm">("volume");
  const [water, setWater] = useState("80");
  const [rawWaterStartThresholdPercent, setRawWaterStartThresholdPercent] = useState("20");
  const [mixingLeadTimeMinutes, setMixingLeadTimeMinutes] = useState("15");
  const [dosingChannels, setDosingChannels] = useState<Record<string, string>>({});
  const [ppm, setPpm] = useState("");
  const [nutrientPpmCal, setNutrientPpmCal] = useState<NutrientPpmCalibration | null>(null);
  const [dosingRates, setDosingRates] = useState<{ a: number; b: number }>({ a: 0, b: 0 });
  const [ppmCalLoading, setPpmCalLoading] = useState(false);
  const [missedExecute, setMissedExecute] = useState(true);
  const [recoveryH, setRecoveryH] = useState("2");
  const [onlyToday, setOnlyToday] = useState(true);
  const [notes, setNotes] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [loadedFor, setLoadedFor] = useState<string | null>(null);

  // (Re)populate the form whenever the drawer opens for a schedule.
  useEffect(() => {
    if (!open) {
      setLoadedFor(null);
      return;
    }
    const key = initial?.id ?? "__create__";
    if (loadedFor === key) return;
    setLoadedFor(key);
    setErrors({});
    setRecipeList(recipes);
    setRecipeMessage(null);
    if (initial) {
      setName(stripPrefixes(initial.name));
      setRecipeId(initial.recipeId || "");
      const found = recipes.find((r) => r.id === initial.recipeId);
      setRecipeName(found?.name || "");
      setEnabled(initial.enabled);
      setTrigger(resolveFertigationTrigger(initial));
      const fertTime = (initial.kind === "mixing" || initial.action === "MIXING") && initial.targetFertigationTime
        ? initial.targetFertigationTime
        : initial.time;
      setTime(fertTime);
      setEndTime(initial.endTime || "12:00");
      const r = initial.repeat || "Every Day";
      setRepeat(r as any);
      setDays(r.split(", ").filter((d) => DAY_OPTIONS.includes(d)));
      const totalMin = initial.intervalMin != null
        ? initial.intervalMin
        : (initial.intervalHours != null ? Math.round(initial.intervalHours * 60) : 240);
      setIntervalH(String(Math.floor(totalMin / 60)));
      setIntervalM(String(totalMin % 60));
      setDate(initial.date ?? toIsoDateString(getSystemDate()));
      setTargetMode(initial.targetMode);
      setWater(String(initial.targetWaterL));
      setRawWaterStartThresholdPercent(String(initial.rawWaterStartThresholdPercent ?? 20));
      setMixingLeadTimeMinutes(String(initial.mixingLeadTimeMinutes ?? 15));
      setDosingChannels(Object.fromEntries((initial.dosingChannels ?? []).map((c) => [c.componentId, String(c.requestedMl)])));
      setPpm(initial.targetPpm == null ? "" : String(initial.targetPpm));
      setMissedExecute(initial.missedPolicy === "execute");
      setRecoveryH(String(initial.recoveryWindowH));
      setOnlyToday(initial.onlyToday);
      setNotes("");
    } else {
      setName(isFallbackMode ? "Emergency Water Flush" : "");
      setRecipeId("");
      setRecipeName("");
      setEnabled(true);
      setTrigger("specific-time");
      setTime("06:00");
      setEndTime("12:00");
      setRepeat("Every Day");
      setDays(["Mon", "Wed", "Fri"]);
      setIntervalH("4");
      setIntervalM("0");
      setDate(toIsoDateString(getSystemDate()));
      setTargetMode("volume");
      setWater(isFallbackMode ? "40" : "80");
      setRawWaterStartThresholdPercent("20");
      setMixingLeadTimeMinutes("15");
      setDosingChannels({});
      setPpm("");
      setMissedExecute(true);
      setRecoveryH("2");
      setOnlyToday(true);
      setNotes("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initial?.id, isFallbackMode]);

  useEffect(() => {
    const fromService = recipeService.list();
    const combined = [...recipes];
    for (const r of fromService) {
      if (!combined.some((x) => x.id === r.id)) {
        combined.push(r);
      }
    }
    setRecipeList(combined);
  }, [recipes, open]);

  const recipe = recipeList.find((r) => r.id === recipeId);

  const dirty = (() => {
    if (!initial) {
      return Boolean(name || notes || recipeId);
    }
    const initialMin = initial.intervalMin != null
      ? initial.intervalMin
      : (initial.intervalHours != null ? Math.round(initial.intervalHours * 60) : 240);
    const curMin = (Math.max(0, parseInt(intervalH, 10) || 0) * 60) + Math.max(0, parseInt(intervalM, 10) || 0);

    return (
      name !== initial.name ||
      recipeId !== (initial.recipeId || "") ||
      enabled !== initial.enabled ||
      trigger !== resolveFertigationTrigger(initial) ||
      time !== initial.time ||
      (trigger === "interval" && endTime !== (initial.endTime || "12:00")) ||
      (trigger === "interval" && curMin !== initialMin) ||
      repeat !== initial.repeat ||
      targetMode !== initial.targetMode ||
      water !== String(initial.targetWaterL) ||
      JSON.stringify(dosingChannels) !== JSON.stringify(Object.fromEntries((initial.dosingChannels ?? []).map((c) => [c.componentId, String(c.requestedMl)])))
    );
  })();

  const form = useDrawerForm({ open, onClose, dirty });

  // Helper: compute preview mixing start time based on target fertigation time & lead time
  const previewMixingStart = (() => {
    if (!time || !time.includes(":")) return "05:45";
    const [h, m] = time.split(":").map(Number);
    const fertMin = (Number.isFinite(h) ? h : 6) * 60 + (Number.isFinite(m) ? m : 0);
    const lead = Math.max(1, Number(mixingLeadTimeMinutes) || 15);
    const mixMin = (fertMin - lead + 1440) % 1440;
    const mixH = Math.floor(mixMin / 60);
    const mixM = mixMin % 60;
    return `${String(mixH).padStart(2, "0")}:${String(mixM).padStart(2, "0")}`;
  })();

  // Live trigger-aware Next Run evaluator matching modal state in real-time
  const currentIntervalMin = !isFallbackMode && trigger === "interval"
    ? Math.max(1, ((intervalH.trim() === "" ? 0 : Number(intervalH)) * 60) + (intervalM.trim() === "" ? 0 : Number(intervalM)))
    : undefined;
  const currentIntervalHours = currentIntervalMin != null ? currentIntervalMin / 60 : undefined;

  const previewNextRun = calculateScheduleNextRun(
    {
      id: initial?.id || "preview",
      ghId,
      name: name || "Draft",
      recipeId: recipeId || "",
      enabled,
      trigger: isFallbackMode ? "specific-time" : trigger,
      time,
      endTime: !isFallbackMode && trigger === "interval" ? endTime : undefined,
      repeat: isFallbackMode
        ? "Every Day"
        : trigger === "days-of-week"
        ? (days.join(", ") as RepeatMode)
        : repeat,
      intervalHours: currentIntervalHours,
      intervalMin: currentIntervalMin,
      date: !isFallbackMode && trigger === "specific-date" ? date : undefined,
      mixingLeadTimeMinutes: Number(mixingLeadTimeMinutes) || 15,
      onlyToday,
      status: enabled ? "scheduled" : "disabled",
      lastRun: initial?.lastRun ?? null,
      nextRun: null,
    } as FertigationSchedule,
    getSystemDate()
  );

  // keep targets in sync when recipe changes (volume mode, create only)
  useEffect(() => {
    if (open && !editing && targetMode === "volume" && recipe) {
      setWater(String(recipe.waterL || 80));
      const map: Record<string, string> = {};
      if (Array.isArray(recipe.dosingChannels) && recipe.dosingChannels.length > 0) {
        for (const c of recipe.dosingChannels) {
          map[c.componentId] = String(c.requestedMl);
        }
      }
      dosingComponents.forEach((comp, idx) => {
        if (!map[comp.componentId]) {
          const val = idx === 0
            ? (recipe.dosingAml ?? (recipe as any).nutrientAml ?? 150)
            : idx === 1
            ? (recipe.dosingBml ?? (recipe as any).nutrientBml ?? 150)
            : undefined;
          if (val != null) {
            map[comp.componentId] = String(val);
          }
        }
      });
      setDosingChannels(map);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipeId, open]);

  const handleSaveRecipe = async () => {
    setSavingRecipe(true);
    setRecipeMessage(null);
    try {
      const targetName = recipeName.trim() || name.trim() || `Recipe ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
      const targetW = Number(water) || 80;
      const currentChannels = dosingComponents
        .map((c) => ({
          componentId: c.componentId,
          requestedMl: Number(dosingChannels[c.componentId] || 0),
          ...(c.calibrationId ? { calibrationId: c.calibrationId } : {}),
          ...(c.calibrationVersion ? { calibrationVersion: c.calibrationVersion } : {}),
        }))
        .filter((c) => c.requestedMl > 0);

      const rId = recipeId || `rcp-${Date.now()}`;
      const toSave = {
        id: rId,
        recipeId: rId,
        name: targetName,
        waterL: targetW,
        targetWaterL: targetW,
        dosingAml: currentChannels[0]?.requestedMl || 0,
        dosingBml: currentChannels[1]?.requestedMl || 0,
        dosingChannels: currentChannels,
        targetPpm: targetMode === "ppm" ? Number(ppm) || undefined : undefined,
        targetEc: "-",
        ghId,
      };

      const saved = await recipeService.save(toSave);
      setRecipeList((prev) => [...prev.filter((r) => r.id !== saved.id), saved]);
      setRecipeId(saved.id);
      setRecipeName(saved.name);
      setRecipeMessage({
        type: "success",
        text: `Recipe "${saved.name}" berhasil disimpan ke MicroSD ESP32.`,
      });
    } catch (err: any) {
      console.warn("[AddFertigationDrawer] Save recipe error:", err);
      const isStorageUnavailable =
        err?.code === "STORAGE_UNAVAILABLE" ||
        err?.status === 503 ||
        /storage.*unavailable|microsd|sd.*unmounted/i.test(err?.message || "");
      if (isStorageUnavailable) {
        setRecipeMessage({
          type: "error",
          text: "Storage Unavailable: MicroSD card tidak terpasang di ESP32. Recipe tidak dapat disimpan ke persistent storage.",
        });
      } else {
        setRecipeMessage({
          type: "error",
          text: err?.message || "Gagal menyimpan recipe ke ESP32.",
        });
      }
    } finally {
      setSavingRecipe(false);
    }
  };

  // Fetch authoritative ESP32 PPM calibration & dosing rates when drawer opens
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPpmCalLoading(true);
    calibrationService
      .getRates()
      .then((rates) => {
        if (cancelled) return;
        setNutrientPpmCal(rates?.nutrientPpm ?? null);
        const rateA = Number(rates?.dosingRates?.pump_dosing_a || rates?.dosingRates?.dosingA || rates?.rateDosingAMlSec || 0);
        const rateB = Number(rates?.dosingRates?.pump_dosing_b || rates?.dosingRates?.dosingB || rates?.rateDosingBMlSec || 0);
        setDosingRates({ a: rateA > 0 ? rateA : 0, b: rateB > 0 ? rateB : 0 });
      })
      .catch(() => {
        if (!cancelled) setNutrientPpmCal(null);
      })
      .finally(() => {
        if (!cancelled) setPpmCalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const ppmTranslation = useMemo(() => {
    if (targetMode !== "ppm") return null;
    return calculateDosingFromPpm(Number(ppm), Number(water), nutrientPpmCal);
  }, [targetMode, ppm, water, nutrientPpmCal]);

  const maxCapacity = tankCapacityL && tankCapacityL > 0 ? tankCapacityL : 100;
  const validate = (): FieldErrors => {
    if (isFallbackMode) {
      return {
        name: required(name, "Fallback procedure name"),
        water: number(water, { label: "Target water", positive: true, max: maxCapacity }),
      };
    }
    let endTimeError: string | null = null;
    let intervalError: string | null = null;
    if (trigger === "interval") {
      if (!endTime || !endTime.trim()) {
        endTimeError = "End time harus diisi untuk mode interval.";
      } else {
        const timeErr = timeValid(endTime, "End time");
        if (timeErr) {
          endTimeError = timeErr;
        } else if (parseTimeToMinutes(endTime) <= parseTimeToMinutes(time)) {
          endTimeError = "End time harus setelah Start time.";
        }
      }

      const hStr = intervalH.trim();
      const mStr = intervalM.trim();
      if (hStr === "" && mStr === "") {
        intervalError = "Jam atau menit interval harus diisi.";
      } else {
        const h = hStr === "" ? 0 : Number(hStr);
        const m = mStr === "" ? 0 : Number(mStr);
        if (isNaN(h) || h < 0 || !Number.isInteger(h)) {
          intervalError = "Jam interval harus berupa bilangan bulat ≥ 0.";
        } else if (isNaN(m) || m < 0 || m > 59 || !Number.isInteger(m)) {
          intervalError = "Menit interval harus bernilai antara 0 sampai 59.";
        } else if (h * 60 + m < 1) {
          intervalError = "Interval total minimal 1 menit (isi jam atau menit).";
        }
      }
    }

    const errs: FieldErrors = {
      name: required(name, "Schedule name"),
      time: timeValid(time),
      endTime: endTimeError,
      intervalH: intervalError,
      date: trigger === "specific-date" ? required(date, "Date") : null,
      water: number(water, { label: "Target water", positive: true, max: maxCapacity }),
      rawWaterStartThresholdPercent: number(rawWaterStartThresholdPercent, { label: "Threshold (%)", positive: true, min: 1, max: 100 }),
      ppm: targetMode === "ppm"
        ? (!nutrientPpmCal?.calibrated
            ? "Kalibrasi Nutrisi PPM belum dilakukan di ESP32. Lakukan kalibrasi terlebih dahulu di halaman Kalibrasi."
            : number(ppm, { label: "Target PPM", positive: true, max: NUTRIENT_PPM_MAX_TARGET }) ||
              (ppmTranslation && !ppmTranslation.valid ? (ppmTranslation.error || "Target PPM tidak valid.") : null))
        : null,
      dosingChannels:
        targetMode === "volume" && dosingComponents.length > 0
          ? (Object.values(dosingChannels).some((value) => Number(value) > 0) ? null : "Add at least one dosing channel.")
          : targetMode === "volume" ? "No operational dosing channels are available from the authoritative inventory." : null,
      recoveryH: number(recoveryH, { label: "Recovery window", positive: true }),
      days: trigger === "days-of-week" && days.length === 0 ? "Select at least one day." : null,
    };
    return errs;
  };

  const submit = () => {
    const errs = validate();
    setErrors(errs);
    try {
      assertValid(errs);
    } catch {
      return;
    }
    form.submit(async () => {
      const currentChannels = targetMode === "volume"
        ? dosingComponents
            .map((c) => ({
              componentId: c.componentId,
              requestedMl: Number(dosingChannels[c.componentId] || 0),
              ...(c.calibrationId ? { calibrationId: c.calibrationId } : {}),
              ...(c.calibrationVersion ? { calibrationVersion: c.calibrationVersion } : {}),
            }))
            .filter((c) => c.requestedMl > 0)
        : [];

      const targetW = Number(water) || recipe?.waterL || 80;
      const ppmResolved = targetMode === "ppm" ? calculateDosingFromPpm(Number(ppm), targetW, nutrientPpmCal) : null;
      const chA = targetMode === "ppm" && ppmResolved?.valid
        ? ppmResolved.dosingAml
        : Number(
            currentChannels[0]?.requestedMl ||
            dosingChannels[dosingComponents[0]?.componentId] ||
            (recipe as any)?.dosingAml ||
            (recipe as any)?.nutrientAml ||
            recipe?.dosingChannels?.[0]?.requestedMl ||
            Math.round(targetW * 1.875)
          );
      const chB = targetMode === "ppm" && ppmResolved?.valid
        ? ppmResolved.dosingBml
        : Number(
            currentChannels[1]?.requestedMl ||
            dosingChannels[dosingComponents[1]?.componentId] ||
            (recipe as any)?.dosingBml ||
            (recipe as any)?.nutrientBml ||
            recipe?.dosingChannels?.[1]?.requestedMl ||
            Math.round(targetW * 1.875)
          );

      const finalChannels = targetMode === "ppm" && ppmResolved?.valid
        ? [
            {
              componentId: dosingComponents[0]?.componentId || "pump_dosing_a",
              requestedMl: ppmResolved.dosingAml,
              ...(dosingComponents[0]?.calibrationId ? { calibrationId: dosingComponents[0].calibrationId } : {}),
              ...(dosingComponents[0]?.calibrationVersion ? { calibrationVersion: dosingComponents[0].calibrationVersion } : {}),
            },
            {
              componentId: dosingComponents[1]?.componentId || "pump_dosing_b",
              requestedMl: ppmResolved.dosingBml,
              ...(dosingComponents[1]?.calibrationId ? { calibrationId: dosingComponents[1].calibrationId } : {}),
              ...(dosingComponents[1]?.calibrationVersion ? { calibrationVersion: dosingComponents[1].calibrationVersion } : {}),
            },
          ]
        : currentChannels.length > 0
        ? currentChannels
        : (recipe?.dosingChannels && recipe.dosingChannels.length > 0)
        ? recipe.dosingChannels
        : [
            { componentId: dosingComponents[0]?.componentId || "dosing_a", requestedMl: chA },
            { componentId: dosingComponents[1]?.componentId || "dosing_b", requestedMl: chB },
          ];

      const finalTrigger = isFallbackMode ? "specific-time" : trigger;
      const finalTime = isFallbackMode ? "" : time;
      const finalRepeat = isFallbackMode
        ? "Every Day"
        : trigger === "days-of-week"
        ? (days.join(", ") as RepeatMode)
        : repeat;
      const finalIntervalMin = !isFallbackMode && trigger === "interval"
        ? Math.max(1, ((intervalH.trim() === "" ? 0 : Number(intervalH)) * 60) + (intervalM.trim() === "" ? 0 : Number(intervalM)))
        : undefined;
      const finalIntervalHours = finalIntervalMin != null ? finalIntervalMin / 60 : undefined;
      const finalDate = !isFallbackMode && trigger === "specific-date" ? date : undefined;

      let computedNextRun: string | null = null;
      if (!isFallbackMode && enabled) {
        const nextRes = calculateScheduleNextRun(
          {
            id: initial?.id || "temp",
            ghId,
            name: name.trim() || `Schedule ${time}`,
            recipeId: recipeId || "",
            enabled,
            trigger: finalTrigger,
            time: finalTime,
            endTime: !isFallbackMode && finalTrigger === "interval" ? endTime : undefined,
            repeat: finalRepeat,
            intervalHours: finalIntervalHours,
            intervalMin: finalIntervalMin,
            date: finalDate,
            mixingLeadTimeMinutes: Number(mixingLeadTimeMinutes) || 15,
            onlyToday,
            status: enabled ? "scheduled" : "disabled",
            lastRun: initial?.lastRun ?? null,
            nextRun: null,
          } as FertigationSchedule,
          getSystemDate()
        );
        computedNextRun = nextRes.nextRun !== "–" ? nextRes.nextRun : null;
      }

      await onSubmit(
        {
          ghId,
          name: name.trim() || (isFallbackMode ? "Emergency Water Flush" : `Schedule ${time}`),
          recipeId: isFallbackMode ? "" : (recipeId || ""),
          enabled,
          trigger: finalTrigger,
          time: finalTime,
          endTime: !isFallbackMode && trigger === "interval" ? endTime : undefined,
          repeat: finalRepeat,
          intervalHours: finalIntervalHours,
          intervalMin: finalIntervalMin,
          date: finalDate,
          targetMode,
          targetWaterL: targetW,
          rawWaterStartThresholdPercent: Number(rawWaterStartThresholdPercent) || 20,
          mixingLeadTimeMinutes: Number(mixingLeadTimeMinutes) || 15,
          dosingAml: chA,
          dosingBml: chB,
          dosingChannels: finalChannels,
          targetPpm: targetMode === "ppm" ? Number(ppm) || undefined : undefined,
          fallbackEnabled: false,
          fallbackScheduleId: undefined,
          isFallback: Boolean(isFallbackMode),
          missedPolicy: isFallbackMode ? "execute" : (missedExecute ? "execute" : "skip"),
          recoveryWindowH: isFallbackMode ? 2 : (Number(recoveryH) || 2),
          onlyToday,
          status: enabled ? "scheduled" : "disabled",
          lastRun: initial?.lastRun ?? null,
          nextRun: computedNextRun,
        },
        initial ?? null
      );
    });
  };

  return (
    <>
      <Drawer
        open={open}
        onClose={form.requestClose}
        title={editing ? (isFallbackMode ? "Edit Fallback Procedure" : "Edit Fertigation Schedule") : (isFallbackMode ? "Configure Fallback Procedure" : "Add Fertigation Schedule")}
        subtitle={isFallbackMode ? `Emergency Standby Routine (Plan B) • Greenhouse ${ghCode}` : `Greenhouse ${ghCode}`}
        icon={
          <span className={`flex h-10 w-10 items-center justify-center rounded-xl ${isFallbackMode ? "bg-amber-500/15 text-amber-400" : "bg-blue-50 text-blue-600"}`}>
            {isFallbackMode ? <ShieldCheck className="h-5 w-5" /> : <Droplets className="h-5 w-5" />}
          </span>
        }
        footer={
          <>
            <Button variant="secondary" size="lg" onClick={form.requestClose}>Cancel</Button>
            <Button size="lg" onClick={submit} disabled={form.saving}>
              {form.saving ? (editing ? "Saving…" : "Creating…") : editing ? "Save Changes" : isFallbackMode ? "Save Fallback Procedure" : "Create Schedule"}
            </Button>
          </>
        }
      >
        <div className="space-y-6">
          {form.errorBanner}

          {/* 1. Schedule / Fallback Information */}
          <section>
            <SectionTitle
              index={1}
              title={isFallbackMode ? "Fallback Procedure Information" : "Schedule Information"}
              icon={<CalendarClock className="h-3.5 w-3.5" />}
            />
            <div className="space-y-3.5">
              <div>
                <Label required>{isFallbackMode ? "Procedure Name" : "Schedule Name"}</Label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={isFallbackMode ? "e.g. Emergency Water Flush" : "e.g. Morning Fertigation"}
                />
                <FieldError>{errors.name}</FieldError>
              </div>

              {!isFallbackMode ? (
                <>
                  <div className="grid grid-cols-2 gap-3.5">
                    <div>
                      <Label>Recipe (optional)</Label>
                      <Select
                        value={recipeId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRecipeId(val);
                          const found = recipeList.find((r) => r.id === val);
                          if (found) {
                            setRecipeName(found.name);
                          }
                        }}
                        options={[
                          { value: "", label: "-- No Recipe (None) --" },
                          ...recipeList.map((r) => ({ value: r.id, label: r.name })),
                        ]}
                      />
                      <FieldError>{errors.recipeId}</FieldError>
                    </div>
                    <div>
                      <Label>Enabled</Label>
                      <div className="flex h-9.5 items-center">
                        <Toggle checked={enabled} onChange={setEnabled} label={enabled ? "Enabled" : "Disabled"} />
                      </div>
                    </div>
                  </div>

                  {/* Recipe save tool */}
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex-1">
                        <Input
                          placeholder={recipe ? recipe.name : "Nama recipe baru (opsional)..."}
                          value={recipeName}
                          onChange={(e) => setRecipeName(e.target.value)}
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        size="md"
                        onClick={handleSaveRecipe}
                        disabled={savingRecipe}
                        className="whitespace-nowrap"
                      >
                        <BookmarkPlus className="mr-1.5 h-4 w-4 text-blue-600" />
                        {savingRecipe ? "Menyimpan…" : "Simpan Recipe"}
                      </Button>
                    </div>
                    {recipeMessage && (
                      <div
                        className={`flex items-start gap-2 rounded-lg p-2.5 text-xs font-medium leading-relaxed ${
                          recipeMessage.type === "success"
                            ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                            : "bg-amber-50 text-amber-800 border border-amber-200"
                        }`}
                      >
                        {recipeMessage.type === "success" ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 mt-0.5" />
                        ) : (
                          <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 mt-0.5" />
                        )}
                        <span>{recipeMessage.text}</span>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <div>
                  <Label>Status</Label>
                  <div className="flex h-9.5 items-center">
                    <Toggle checked={enabled} onChange={setEnabled} label={enabled ? "Armed / Active (Dipersenjatai)" : "Disarmed / Nonaktif (Off)"} />
                  </div>
                </div>
              )}

              <div>
                <Label>Notes</Label>
                <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional notes…" />
              </div>
            </div>
          </section>

          {/* 2. Trigger / Schedule Time (Primary Schedules Only) */}
          {!isFallbackMode && (
            <section>
              <SectionTitle index={2} title="Trigger / Schedule Time" icon={<CalendarClock className="h-3.5 w-3.5" />} />
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <RadioCard selected={trigger === "specific-time"} onSelect={() => setTrigger("specific-time")} title="Specific Time" subtitle="Run at a chosen time" />
                  <RadioCard selected={trigger === "days-of-week"} onSelect={() => setTrigger("days-of-week")} title="Days of Week" subtitle="Repeat on selected days" />
                  <RadioCard selected={trigger === "interval"} onSelect={() => setTrigger("interval")} title="Interval" subtitle="Setiap X jam Y menit" />
                  <RadioCard selected={trigger === "specific-date"} onSelect={() => setTrigger("specific-date")} title="Specific Date" subtitle="Run once on a date" />
                </div>
                {trigger === "interval" ? (
                  <div className="grid grid-cols-2 gap-3.5">
                    <div>
                      <Label required>Start Time</Label>
                      <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                      <FieldError>{errors.time}</FieldError>
                    </div>
                    <div>
                      <Label required>End Time</Label>
                      <Input type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
                      <FieldError>{errors.endTime}</FieldError>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3.5">
                    <div>
                      <Label required>Time</Label>
                      <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                      <FieldError>{errors.time}</FieldError>
                    </div>
                    <div>
                      <Label>Repeat</Label>
                      <Select
                        value={repeat}
                        onChange={(e) => setRepeat(e.target.value as RepeatMode)}
                        disabled={trigger === "days-of-week" || trigger === "specific-date"}
                        options={[
                          { value: "Every Day", label: "Every Day" },
                          { value: "Every Weekday", label: "Every Weekday (Mon–Fri)" },
                          { value: "Every Weekend", label: "Every Weekend (Sat–Sun)" },
                          { value: "Mon, Wed, Fri", label: "Mon, Wed, Fri" },
                          { value: "Tue, Thu", label: "Tue, Thu" },
                          { value: "Once", label: "Once" },
                        ]}
                      />
                    </div>
                  </div>
                )}

                {/* JIT Pre-Mix Engine Configuration (High-End Visual Design) */}
                <div className="relative overflow-hidden rounded-2xl border border-cyan-500/25 bg-gradient-to-b from-cyan-950/40 via-[#071624] to-[#040d16] p-1.5 shadow-[0_12px_36px_rgba(6,182,212,0.12)] ring-1 ring-white/5">
                  <div className="rounded-[calc(1rem-0.125rem)] bg-[#05111b]/95 p-4 border border-cyan-500/15 shadow-[inset_0_1px_1px_rgba(255,255,255,0.06)] space-y-3.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/15 text-cyan-300">
                          <FlaskConical className="h-4 w-4 stroke-[1.5]" />
                        </span>
                        <div>
                          <Label className="text-cyan-300 font-bold mb-0 text-xs">
                            Durasi Persiapan Mixing Nutrisi
                          </Label>
                          <span className="font-mono text-[9px] uppercase tracking-[0.2em] font-semibold text-cyan-400/80">
                            JUST-IN-TIME (JIT) ENGINE
                          </span>
                        </div>
                      </div>

                      {/* Live Calculated Timeline Preview Pill */}
                      <div className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 font-mono text-[11px] shadow-sm">
                        <span className="text-slate-400">Jadwal:</span>
                        <span className="font-bold text-amber-300">{time || "06:00"}</span>
                        <ArrowRight className="h-3 w-3 text-cyan-400" />
                        <span className="text-cyan-300/80">Mixing:</span>
                        <span className="font-bold text-cyan-300">{previewMixingStart}</span>
                        <span className="text-[10px] text-cyan-400/70">(-{mixingLeadTimeMinutes || 15}m)</span>
                      </div>
                    </div>

                    <p className="text-[11px] text-slate-400 leading-relaxed">
                      Sistem akan membuat 2 baris terpisah: <strong className="text-cyan-300 font-medium">Mixing</strong> ({previewMixingStart}) dan <strong className="text-emerald-300 font-medium">Fertigasi</strong> ({time || "06:00"}). Jika Central Dosing sedang meracik untuk greenhouse lain pada jam tersebut, slot mixing akan dimundurkan otomatis tanpa menabrak antrean.
                    </p>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-white/5">
                      {/* Quick Presets */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-mono text-slate-500 uppercase mr-1">Preset:</span>
                        {[10, 15, 20, 30].map((preset) => {
                          const isActive = String(preset) === String(mixingLeadTimeMinutes);
                          return (
                            <button
                              key={preset}
                              type="button"
                              onClick={() => setMixingLeadTimeMinutes(String(preset))}
                              className={`rounded-full px-2.5 py-1 font-mono text-[11px] font-semibold transition-all duration-200 active:scale-95 ${
                                isActive
                                  ? "border border-cyan-400/50 bg-cyan-500/25 text-cyan-200 shadow-[0_0_12px_rgba(6,182,212,0.25)] ring-1 ring-cyan-400/30"
                                  : "border border-white/10 bg-white/5 text-slate-400 hover:border-white/20 hover:text-slate-200"
                              }`}
                            >
                              {preset}m{preset === 15 ? " (Std)" : ""}
                            </button>
                          );
                        })}
                      </div>

                      {/* Precision Numeric Stepper */}
                      <div className="w-28 shrink-0">
                        <div className="relative">
                          <Input
                            type="number"
                            min="1"
                            max="120"
                            value={mixingLeadTimeMinutes}
                            onChange={(e) => setMixingLeadTimeMinutes(e.target.value)}
                            className="pr-8 text-right font-mono font-bold text-cyan-300 bg-black/40 border-cyan-500/30 focus:border-cyan-400 focus:ring-2 focus:ring-cyan-500/20"
                          />
                          <span className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 font-mono text-xs text-slate-400">
                            min
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Live Trigger & Next Run Synchronization Badge */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-cyan-500/20 bg-[#06101c] px-3.5 py-2.5 font-mono text-[11px] shadow-inner">
                      <div className="flex items-center gap-1.5 text-slate-300">
                        <Clock className="h-3.5 w-3.5 text-emerald-400 shrink-0" />
                        <span className="text-slate-400">Next Run Riil:</span>
                        <span className="font-bold text-emerald-300">
                          {enabled ? (previewNextRun.nextRun || "–") : "Nonaktif"}
                        </span>
                      </div>
                      {enabled && previewNextRun.nextRun !== "–" && (
                        <div className="flex items-center gap-1.5 text-[10px] text-cyan-300 rounded border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5">
                          <FlaskConical className="h-3 w-3 text-cyan-400 shrink-0" />
                          <span>Mulai Racik (JIT): <strong className="text-cyan-200">{previewMixingStart}</strong></span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {trigger === "days-of-week" && (
                  <div>
                    <Label>Days of Week</Label>
                    <div className="flex flex-wrap gap-1.5">
                      {DAY_OPTIONS.map((d) => {
                        const active = days.includes(d);
                        return (
                          <button
                            key={d}
                            type="button"
                            onClick={() => setDays((prev) => (active ? prev.filter((x) => x !== d) : [...prev, d]))}
                            className={`h-9 w-12 cursor-pointer rounded-lg border text-[13px] font-medium transition ${
                              active ? "border-blue-600 bg-blue-600 text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                            }`}
                          >
                            {d}
                          </button>
                        );
                      })}
                    </div>
                    <FieldError>{errors.days}</FieldError>
                  </div>
                )}
                {trigger === "interval" && (
                  <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 space-y-3">
                    <div>
                      <Label required>Interval Pengulangan</Label>
                      <p className="text-[11px] text-slate-500 mb-2">
                        Atur jeda waktu pengulangan jadwal dengan mengisi jam dan menit secara bersamaan.
                      </p>
                    </div>

                    <div className="grid grid-cols-2 gap-3.5">
                      <div>
                        <Label className="text-xs text-slate-600 font-medium">Jam</Label>
                        <Input
                          type="number"
                          min={0}
                          value={intervalH}
                          onChange={(e) => setIntervalH(e.target.value)}
                          unit="jam"
                          placeholder="0"
                        />
                      </div>
                      <div>
                        <Label className="text-xs text-slate-600 font-medium">Menit</Label>
                        <Input
                          type="number"
                          min={0}
                          max={59}
                          value={intervalM}
                          onChange={(e) => setIntervalM(e.target.value)}
                          unit="menit"
                          placeholder="0"
                        />
                      </div>
                    </div>

                    {errors.intervalH && <FieldError>{errors.intervalH}</FieldError>}

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200/60">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] font-mono text-slate-400 uppercase mr-1">Preset:</span>
                        {[
                          { label: "30m", h: "0", m: "30" },
                          { label: "1j", h: "1", m: "0" },
                          { label: "1j 30m", h: "1", m: "30" },
                          { label: "2j", h: "2", m: "0" },
                          { label: "3j", h: "3", m: "0" },
                          { label: "4j", h: "4", m: "0" },
                        ].map((p) => {
                          const isActive = intervalH === p.h && intervalM === p.m;
                          return (
                            <button
                              key={p.label}
                              type="button"
                              onClick={() => {
                                setIntervalH(p.h);
                                setIntervalM(p.m);
                              }}
                              className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-medium transition ${
                                isActive
                                  ? "border border-blue-600 bg-blue-50 text-blue-700 font-semibold"
                                  : "border border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                              }`}
                            >
                              {p.label}
                            </button>
                          );
                        })}
                      </div>

                      <div className="inline-flex items-center gap-1.5 rounded-lg border border-blue-500/20 bg-blue-50/60 px-2.5 py-1 text-xs">
                        <span className="text-slate-500">Frekuensi:</span>
                        <span className="font-mono font-bold text-blue-700">
                          {(() => {
                            const h = intervalH.trim() === "" ? 0 : Number(intervalH);
                            const m = intervalM.trim() === "" ? 0 : Number(intervalM);
                            if (isNaN(h) || isNaN(m) || (h <= 0 && m <= 0)) {
                              return "Belum diatur";
                            }
                            const parts = [];
                            if (h > 0) parts.push(`${h} jam`);
                            if (m > 0) parts.push(`${m} menit`);
                            return `Tiap ${parts.join(" ")} (${h * 60 + m}m)`;
                          })()}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-slate-200/60">
                      {parseTimeToMinutes(endTime) > parseTimeToMinutes(time) && (currentIntervalMin || 0) > 0 ? (
                        <div className="rounded-lg border border-sky-300/60 bg-sky-50 px-3 py-2 text-xs font-medium text-sky-800">
                          <span className="font-bold text-sky-900">
                            {calculateIntervalRuns(time, endTime, currentIntervalMin || 0)}x siklus putaran
                          </span>{" "}
                          antara {time} s/d {endTime}
                        </div>
                      ) : (
                        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-500">
                          Tentukan Start &amp; End time untuk menghitung siklus putaran
                        </div>
                      )}
                    </div>
                  </div>
                )}
                {trigger === "specific-date" && (
                  <div>
                    <Label required>Date</Label>
                    <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                    <FieldError>{errors.date}</FieldError>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Fertigation Target / Emergency Water Flush Target */}
          <section>
            <SectionTitle
              index={isFallbackMode ? 2 : 3}
              title={isFallbackMode ? "Emergency Water Flush Target" : "Fertigation Target"}
              icon={<Droplets className="h-3.5 w-3.5" />}
            />
            {isFallbackMode ? (
              <div className="space-y-3.5">
                <div className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">
                  <strong>Standby Flush Routine (Plan B):</strong> Prosedur darurat ini otomatis mengeksekusi penyiraman air baku murni untuk mengamankan tanaman ketika jadwal fertigasi utama mengalami kegagalan (misalnya pompa dosing macet atau sensor error).
                </div>
                <div>
                  <Label required>Emergency Flush Water Volume</Label>
                  <Input
                    type="number"
                    min={1}
                    value={water}
                    onChange={(e) => setWater(e.target.value)}
                    unit="L"
                  />
                  <FieldError>{errors.water}</FieldError>
                </div>
              </div>
            ) : (
              <>
                <div className="mb-3.5 grid grid-cols-2 gap-3">
                  <RadioCard
                    selected={targetMode === "volume"}
                    onSelect={() => setTargetMode("volume")}
                    title="Volume Mode"
                    subtitle="Fixed water + dosing volume"
                  />
                  <RadioCard
                    selected={targetMode === "ppm"}
                    onSelect={() => setTargetMode("ppm")}
                    title="PPM Mode"
                    subtitle="Backend computes dosing from target PPM"
                  />
                </div>
                <div className="space-y-3.5">
                  <div className="grid grid-cols-2 gap-3.5">
                    <div>
                      <Label required>Target Water</Label>
                      <Input type="number" min={0} value={water} onChange={(e) => setWater(e.target.value)} unit="L" />
                      <FieldError>{errors.water}</FieldError>
                    </div>
                    <div>
                      <Label required>Raw Water Start Threshold (%)</Label>
                      <Input
                        type="number"
                        min={1}
                        max={100}
                        value={rawWaterStartThresholdPercent}
                        onChange={(e) => setRawWaterStartThresholdPercent(e.target.value)}
                        unit="%"
                        placeholder="20"
                      />
                      <FieldError>{errors.rawWaterStartThresholdPercent}</FieldError>
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-400">
                    Injeksi pupuk serial dimulai setelah volume air baku mencapai {rawWaterStartThresholdPercent || 20}% dari target.
                  </div>
                  {targetMode === "volume" ? (
                    <div className="space-y-3.5">
                      <div>
                        <Label required>Dosing Channels (up to 7)</Label>
                        {dosingComponents.length === 0 ? (
                          <InfoNote>No operational dosing channels are available from the authoritative inventory. Commission/configure a dosing pump before creating a volume fertigation schedule.</InfoNote>
                        ) : (
                          <div className="grid grid-cols-2 gap-3">
                            {dosingComponents.map((component) => (
                              <div key={component.componentId}>
                                <Label>{component.name}{component.channel ? ` · CH ${component.channel}` : ""}</Label>
                                <Input
                                  type="number"
                                  min={0}
                                  value={dosingChannels[component.componentId] ?? ""}
                                  onChange={(e) => setDosingChannels((prev) => ({ ...prev, [component.componentId]: e.target.value }))}
                                  unit="ml"
                                />
                              </div>
                            ))}
                          </div>
                        )}
                        <FieldError>{errors.dosingChannels}</FieldError>
                      </div>
                    </div>
                  ) : (
                    <>
                      {ppmCalLoading ? (
                        <InfoNote>Memuat profil kalibrasi Nutrisi PPM dari ESP32...</InfoNote>
                      ) : !nutrientPpmCal?.calibrated ? (
                        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3.5 text-xs space-y-2.5">
                          <div className="flex items-start gap-2 text-amber-200">
                            <AlertCircle className="h-4 w-4 text-amber-400 shrink-0 mt-0.5" />
                            <div>
                              <strong className="block text-amber-100">Kalibrasi Nutrisi PPM Belum Dilakukan</strong>
                              Mode PPM diblokir hingga Anda memasukkan hasil uji encer TDS pen meter (PPM air baku &amp; koefisien nutrisi <em>k</em>) di halaman Kalibrasi.
                            </div>
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => {
                              onClose();
                              navigate("/calibration");
                            }}
                          >
                            Buka Halaman Kalibrasi PPM <ArrowRight className="h-3.5 w-3.5 ml-1.5" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <div>
                            <Label required>Target PPM (Maks {NUTRIENT_PPM_MAX_TARGET} PPM)</Label>
                            <Input
                              type="number"
                              min={Math.round(nutrientPpmCal.rawWaterPpm) + 1}
                              max={NUTRIENT_PPM_MAX_TARGET}
                              value={ppm}
                              onChange={(e) => setPpm(e.target.value)}
                              unit="ppm"
                              placeholder="Misal: 1200"
                            />
                            <FieldError>{errors.ppm}</FieldError>
                          </div>

                          {ppmTranslation?.valid ? (
                            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs space-y-2">
                              <div className="flex items-center justify-between text-emerald-200">
                                <span className="font-semibold flex items-center gap-1.5">
                                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                                  Proyeksi Dosis PPM (AB Mix 1:1)
                                </span>
                                <span className="text-[11px] text-emerald-300/90">
                                  ~{ppmTranslation.estimatedEcMsCm} mS/cm
                                </span>
                              </div>
                              <div className="grid grid-cols-3 gap-2 pt-1">
                                <div className="rounded-lg bg-slate-900/50 px-2.5 py-1.5 border border-white/10">
                                  <div className="text-[10px] text-slate-400">Air Baku / ΔPPM</div>
                                  <div className="font-semibold text-slate-100">
                                    {Math.round(nutrientPpmCal.rawWaterPpm)} / +{ppmTranslation.deltaPpm}
                                  </div>
                                </div>
                                <div className="rounded-lg bg-slate-900/50 px-2.5 py-1.5 border border-white/10">
                                  <div className="text-[10px] text-slate-400">Dosis A &amp; B</div>
                                  <div className="font-bold text-emerald-300">
                                    {ppmTranslation.dosingAml} mL / {ppmTranslation.dosingBml} mL
                                  </div>
                                </div>
                                <div className="rounded-lg bg-slate-900/50 px-2.5 py-1.5 border border-white/10">
                                  <div className="text-[10px] text-slate-400">Est. Pompa</div>
                                  <div className="font-semibold text-slate-100">
                                    {dosingRates.a > 0 && dosingRates.b > 0
                                      ? `~${Math.ceil(ppmTranslation.dosingAml / dosingRates.a)}s / ~${Math.ceil(ppmTranslation.dosingBml / dosingRates.b)}s`
                                      : `${ppmTranslation.mlPerLiter} mL/L`}
                                  </div>
                                </div>
                              </div>
                              <div className="text-[11px] text-slate-300/85">
                                Kalibrasi aktif ESP32: <strong>k = {nutrientPpmCal.ppmYieldFactor.toFixed(1)}</strong> PPM/(mL/L). Saat eksekusi, ESP32 selalu menghitung ulang mL menggunakan kalibrasi terbaru.
                              </div>
                            </div>
                          ) : ppm.trim() !== "" && ppmTranslation?.error ? (
                            <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-200">
                              {ppmTranslation.error}
                            </div>
                          ) : (
                            <InfoNote>
                              Kalibrasi aktif ESP32: Air Baku <strong>{Math.round(nutrientPpmCal.rawWaterPpm)} PPM</strong>, Faktor <strong>k = {nutrientPpmCal.ppmYieldFactor.toFixed(1)}</strong>. Masukkan Target PPM untuk melihat proyeksi dosis A &amp; B.
                            </InfoNote>
                          )}
                        </>
                      )}
                    </>
                  )}
                </div>
              </>
            )}
          </section>

          {/* 4. Missed Schedule / Power Recovery (Primary Schedules Only) */}
          {!isFallbackMode && (
            <section>
              <SectionTitle index={4} title="Missed Schedule / Power Recovery" icon={<Zap className="h-3.5 w-3.5" />} />
              <div className="space-y-3.5">
                <div className="grid grid-cols-2 gap-3">
                  <RadioCard selected={missedExecute} onSelect={() => setMissedExecute(true)} title="Execute missed schedule" subtitle="Run as soon as possible" />
                  <RadioCard selected={!missedExecute} onSelect={() => setMissedExecute(false)} title="Skip missed schedule" subtitle="Wait for next occurrence" />
                </div>
                <div>
                  <Label>Recovery Window</Label>
                  <Input type="number" min={1} value={recoveryH} onChange={(e) => setRecoveryH(e.target.value)} unit="hour" />
                  <FieldError>{errors.recoveryH}</FieldError>
                </div>
                <Checkbox checked={onlyToday} onChange={setOnlyToday} label="Recover only today's missed schedule" />
              </div>
            </section>
          )}
        </div>
      </Drawer>

      {/* unsaved changes guard */}
      <ConfirmDialog
        open={form.confirmDiscard}
        onClose={form.dismissDiscard}
        onConfirm={() => {
          form.dismissDiscard();
          onClose();
        }}
        title="Unsaved changes"
        message="You have unsaved changes. Discard them and close?"
        confirmLabel="Discard Changes"
        danger
      />
    </>
  );
}

function SectionTitle({ index, title, icon }: { index: number; title: string; icon: React.ReactNode }) {
  return (
    <div className="mb-3.5 flex items-center gap-2.5 border-b border-slate-100 pb-2.5">
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-[11px] font-bold text-white">
        {index}
      </span>
      <span className="flex items-center gap-1.5 text-sm font-bold text-slate-800">
        {icon}
        {title}
      </span>
    </div>
  );
}
