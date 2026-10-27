import assert from "node:assert";
import {
  buildFertigationPairedRows,
  calculateScheduleNextRun,
} from "../src/lib/fertigationPairedRows.ts";

console.log("=== VERIFIKASI SELESAI: PENGUJIAN AKAR MASALAH '2 RUNNING NOW' ===");

const dummyGreenhouses = [
  { id: "gh-01", code: "GH-01", name: "Greenhouse 1" },
];

const scheduleA = {
  id: "fert-ugjhg",
  name: "ugjhg",
  ghId: "gh-01",
  time: "02:13",
  repeat: "Every Day",
  targetWaterL: 100,
  dosingAml: 200,
  dosingBml: 200,
  mixingLeadTimeMinutes: 15,
  enabled: true,
  status: "scheduled",
  kind: "fertigation",
};

const scheduleB = {
  id: "fert-dddd",
  name: "dddd",
  ghId: "gh-01",
  time: "13:20",
  repeat: "Every Day",
  targetWaterL: 120,
  dosingAml: 250,
  dosingBml: 250,
  mixingLeadTimeMinutes: 15,
  enabled: true,
  status: "scheduled",
  kind: "fertigation",
};

// Test Skenario 1A: Pada jam 12:30 siang (sebelum 13:20, setelah 02:13)
// Controller memiliki delivery slot aktif untuk Jadwal B (13:20), tapi waktu fisik belum tiba (masih jam 12:30)
{
  console.log("\n[SKENARIO 1A] Pada jam 12:30 (sebelum window 13:20):");
  const activeDeliveries = [
    {
      ghId: "gh-01",
      scheduleId: "fert-dddd",
      occurrenceId: "occ-dddd-1320",
      state: "DELIVERING",
      transferActive: true,
    },
  ];

  const currentMinutes = 12 * 60 + 30; // 12:30 siang
  const testDate = new Date(2026, 9, 27, 12, 30, 0);

  const rows = buildFertigationPairedRows(
    [scheduleA, scheduleB],
    dummyGreenhouses,
    currentMinutes,
    testDate,
    [],
    null,
    activeDeliveries
  );

  const rowA = rows.find((r) => r.id === "fert-ugjhg");
  const rowB = rows.find((r) => r.id === "fert-dddd");

  console.log(`- Row A (ugjhg 02:13): nextRun="${rowA.nextRun}", status="${rowA.status}"`);
  console.log(`- Row B (dddd 13:20):  nextRun="${rowB.nextRun}", status="${rowB.status}"`);

  // Pada 12:30, kedua jadwal TIDAK BOLEH 'Running now'
  assert.notStrictEqual(rowA.nextRun, "Running now", "Jadwal A (02:13) TIDAK BOLEH 'Running now'!");
  assert.notStrictEqual(rowB.nextRun, "Running now", "Jadwal B (13:20) pada 12:30 belum masuk window, TIDAK 'Running now'!");
  assert.strictEqual(rowB.nextRun, "Today 13:20", "Jadwal B (13:20) harus 'Today 13:20'");
  assert.strictEqual(rowB.status, "scheduled", "Jadwal B (13:20) harus 'scheduled'");
  console.log("-> PASS: Pada 12:30, zero false 'Running now'. Jadwal B siap di 13:20!");
}

// Test Skenario 1B: Pada jam 13:20 siang (waktu eksekusi fisik tiba)
// Controller sedang aktif mendistribusikan nutrisi untuk Jadwal B (13:20)
{
  console.log("\n[SKENARIO 1B] Pada jam 13:20 (waktu eksekusi fisik Jadwal B):");
  const activeDeliveries = [
    {
      ghId: "gh-01",
      scheduleId: "fert-dddd",
      occurrenceId: "occ-dddd-1320",
      state: "DELIVERING",
      transferActive: true,
    },
  ];

  const currentMinutes = 13 * 60 + 20; // 13:20 siang
  const testDate = new Date(2026, 9, 27, 13, 20, 0);

  const rows = buildFertigationPairedRows(
    [scheduleA, scheduleB],
    dummyGreenhouses,
    currentMinutes,
    testDate,
    [],
    null,
    activeDeliveries
  );

  const rowA = rows.find((r) => r.id === "fert-ugjhg");
  const rowB = rows.find((r) => r.id === "fert-dddd");

  console.log(`- Row A (ugjhg 02:13): nextRun="${rowA.nextRun}", status="${rowA.status}"`);
  console.log(`- Row B (dddd 13:20):  nextRun="${rowB.nextRun}", status="${rowB.status}"`);

  // Jadwal A (02:13) TETAP TIDAK BOLEH 'Running now'!
  assert.notStrictEqual(rowA.nextRun, "Running now", "Jadwal A (02:13) TIDAK BOLEH 'Running now' saat Jadwal B berjalan!");
  assert.strictEqual(rowA.nextRun, "Tomorrow 02:13", "Jadwal A harus 'Tomorrow 02:13'");

  // HANYA Jadwal B (13:20) yang berstatus Running now!
  assert.strictEqual(rowB.nextRun, "Running now", "HANYA Jadwal B yang 'Running now'");
  assert.strictEqual(rowB.status, "running", "HANYA Jadwal B yang berstatus 'running'");
  console.log("-> PASS: Tepat di 13:20, HANYA Jadwal B yang 'Running now'. Jadwal A tetap tertib!");
}

// Test Skenario 2: Delivery slot aktif tanpa scheduleId tetapi dengan timestamp 02:13 (bukan 13:20)
{
  console.log("\n[SKENARIO 2] Delivery slot aktif pada jam 02:13 (slot lama atau manual 02:13):");
  const activeDeliveries = [
    {
      ghId: "gh-01",
      scheduledFertigationTs: Math.floor(new Date(2026, 9, 27, 2, 13, 0).getTime() / 1000),
      state: "DELIVERING",
      transferActive: true,
    },
  ];

  const currentMinutes = 11 * 60 + 45; // 11:45
  const testDate = new Date(2026, 9, 27, 11, 45, 0);

  const rows = buildFertigationPairedRows(
    [scheduleA, scheduleB],
    dummyGreenhouses,
    currentMinutes,
    testDate,
    [],
    null,
    activeDeliveries
  );

  const rowA = rows.find((r) => r.id === "fert-ugjhg");
  const rowB = rows.find((r) => r.id === "fert-dddd");

  console.log(`- Row A (ugjhg 02:13): nextRun="${rowA.nextRun}", status="${rowA.status}"`);
  console.log(`- Row B (dddd 13:20):  nextRun="${rowB.nextRun}", status="${rowB.status}"`);

  // Jadwal B (13:20) TIDAK BOLEH terbajak oleh delivery slot jam 02:13!
  assert.notStrictEqual(rowB.nextRun, "Running now", "Jadwal B (13:20) TIDAK BOLEH 'Running now' dari slot jam 02:13!");
  assert.strictEqual(rowB.nextRun, "Today 13:20", "Jadwal B harus menampilkan 'Today 13:20'");
  assert.strictEqual(rowB.status, "scheduled", "Jadwal B harus 'scheduled'");

  console.log("-> PASS: Jadwal B (13:20) tetap 'Today 13:20' dan 'scheduled'!");
}

// Test Skenario 3: Kondisi normal tanpa delivery slot aktif pada jam 11:50
{
  console.log("\n[SKENARIO 3] Jam 11:50 kondisi normal (Jadwal A 02:13 selesai tadi pagi, Jadwal B 13:20 menunggu siang):");
  const todaySchedule = [
    {
      occurrenceId: "occ-ugjhg-0213",
      scheduleId: "fert-ugjhg",
      ghId: "gh-01",
      scheduledTimestamp: Math.floor(new Date(2026, 9, 27, 2, 13, 0).getTime() / 1000),
      status: "COMPLETED",
    },
    {
      occurrenceId: "occ-dddd-1320",
      scheduleId: "fert-dddd",
      ghId: "gh-01",
      scheduledTimestamp: Math.floor(new Date(2026, 9, 27, 13, 20, 0).getTime() / 1000),
      status: "PENDING",
    },
  ];

  const currentMinutes = 11 * 60 + 50;
  const testDate = new Date(2026, 9, 27, 11, 50, 0);

  const rows = buildFertigationPairedRows(
    [scheduleA, scheduleB],
    dummyGreenhouses,
    currentMinutes,
    testDate,
    todaySchedule,
    null,
    []
  );

  const rowA = rows.find((r) => r.id === "fert-ugjhg");
  const rowB = rows.find((r) => r.id === "fert-dddd");

  console.log(`- Row A (ugjhg 02:13): nextRun="${rowA.nextRun}", lastRun="${rowA.lastRun}", status="${rowA.status}"`);
  console.log(`- Row B (dddd 13:20):  nextRun="${rowB.nextRun}", status="${rowB.status}"`);

  assert.strictEqual(rowA.status, "completed", "Jadwal A harus berstatus 'completed'");
  assert.strictEqual(rowA.nextRun, "Tomorrow 02:13", "Jadwal A nextRun harus 'Tomorrow 02:13'");
  assert.strictEqual(rowB.status, "scheduled", "Jadwal B harus berstatus 'scheduled'");
  assert.strictEqual(rowB.nextRun, "Today 13:20", "Jadwal B nextRun harus 'Today 13:20'");

  console.log("-> PASS: Jadwal A Completed (Tomorrow 02:13) dan Jadwal B Scheduled (Today 13:20). Zero Cross-Contamination!");
}

console.log("\n=== SELURUH SKENARIO UJI VALIDASI BERHASIL (100% PASS) ===");
