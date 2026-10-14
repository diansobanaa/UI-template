import { useEffect, useState } from "react";
import { apiGet, apiPost, defaultConfig } from "@/lib/api/backend-client";
import { DailyFertigationList, type DailyFertigationItem } from "./DailyFertigationList";
import { MixingQueuePanel, type MixingQueueItem, type TankStatus } from "./MixingQueuePanel";

/**
 * Section tab Fertigasi: mengambil daftar fertigasi harian dan status tong
 * dari firmware (endpoint baru), lalu memberi makan DailyFertigationList
 * dan MixingQueuePanel. Refresh otomatis tiap 30 detik.
 */
export function FertigationDailySection() {
  const [items, setItems] = useState<DailyFertigationItem[]>([]);
  const [tanks, setTanks] = useState<TankStatus[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  async function load() {
    try {
      const [daily, tankData] = await Promise.all([
        apiGet<DailyFertigationItem[]>("/api/v1/fertigation/daily", defaultConfig),
        apiGet<TankStatus[]>("/api/v1/fertigation/tanks", defaultConfig),
      ]);
      setItems(Array.isArray(daily) ? daily : []);
      setTanks(Array.isArray(tankData) ? tankData : []);
    } catch {
      /* Biarkan kosong; panel menampilkan empty state. */
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Tombol manual: trigger re-fetch daily list di firmware, lalu reload UI.
   * Firmware sudah auto re-fetch saat jadwal dibuat/diubah/dihapus
   * (scheduler_trigger_daily_now di api_schedule_handlers), tapi tombol ini
   * memberi kontrol langsung bila daily list terasa basi. */
  async function handleManualRefresh() {
    setRefreshing(true);
    try {
      await apiPost("/api/v1/schedules/trigger-today", {}, defaultConfig);
    } catch {
      /* Trigger gagal — tetap coba reload, mungkin firmware sudah update. */
    }
    await load();
    setRefreshing(false);
  }

  /* Queue mixing diturunkan dari daily items yang menunggu diracik. */
  const queue: MixingQueueItem[] = items
    .filter((it) => it.status === "menunggu-mixing")
    .map((it, idx, arr) => ({
      id: it.id,
      ghId: it.ghId,
      ghCode: it.ghCode,
      recipeName: it.recipeName,
      targetWaterL: it.targetWaterL,
      position: idx + 1,
      isActive:
        idx === 0 &&
        items.some((x) => x.ghId === it.ghId && x.status === "mixing"),
    }));

  if (loading) {
    return null;
  }

  return (
    <>
      <div className="mb-2 flex justify-end">
        <button
          type="button"
          onClick={handleManualRefresh}
          disabled={refreshing}
          className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
          title="Fetch ulang jadwal hari ini dari master schedule"
        >
          {refreshing ? "Memuat…" : "↻ Fetch Ulang Jadwal"}
        </button>
      </div>
      <div className="mb-4">
        <DailyFertigationList items={items} dateLabel="Hasil fetch 00:00" />
      </div>
      <div className="mb-4">
        <MixingQueuePanel queue={queue} tanks={tanks} />
      </div>
    </>
  );
}
