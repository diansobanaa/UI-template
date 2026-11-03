import fs from 'node:fs';

async function testFullPipeline() {
  const [histRes, currRes] = await Promise.all([
    fetch('http://192.168.0.105/api/v1/telemetry/history?range=24H'),
    fetch('http://192.168.0.105/api/v1/telemetry/current')
  ]);
  const historyJson = await histRes.json();
  const currentJson = await currRes.json();

  const history = historyJson.data;
  const current = currentJson.data;

  // Let's inspect the slots:
  const dh = history.dailyHistory;
  const validSlots = dh.filter(s => s.valid);
  console.log(`Total valid slots from ESP32: ${validSlots.length}`);
  
  // Find where valid slots are:
  let ranges = [];
  let cur = null;
  for (const s of dh) {
    if (s.valid) {
      if (!cur) cur = { start: s.slot, startTime: s.time, end: s.slot, endTime: s.time, count: 1 };
      else { cur.end = s.slot; cur.endTime = s.time; cur.count++; }
    } else {
      if (cur) { ranges.push(cur); cur = null; }
    }
  }
  if (cur) ranges.push(cur);

  console.log('Valid ranges on ESP32:');
  for (const r of ranges) {
    console.log(`  Slot ${r.start} (${r.startTime}) -> Slot ${r.end} (${r.endTime}), count=${r.count}`);
  }

  // Check last valid slot:
  const lastValid = validSlots[validSlots.length - 1];
  console.log('Last valid slot on ESP32:', lastValid);
}

testFullPipeline().catch(console.error);

