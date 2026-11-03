import fs from 'node:fs';

async function dumpHistory() {
  const res = await fetch('http://192.168.0.105/api/v1/telemetry/history?range=24H');
  const json = await res.json();
  const dh = json.data.dailyHistory;
  console.log('Is dailyHistory array?', Array.isArray(dh));
  console.log('Sample slot 0:', dh[0]);
  console.log('Sample slot 10:', dh[10]);
  console.log('dailySlots:', json.data.dailySlots);
  console.log('date:', json.data.date);

  const slots = Array.isArray(dh) ? dh : Object.values(dh);
  console.log('Total slots extracted:', slots.length);

  const populated = [];
  slots.forEach((s, idx) => {
    // Check if slot has count or valid values
    if (s && (s.count > 0 || (s.avg !== null && s.avg !== undefined) || s.temperatureAirC !== undefined || s.temperatureC !== undefined)) {
      populated.push({ idx, s });
    }
  });

  console.log('Populated slots count:', populated.length);
  for (const { idx, s } of populated) {
    const minOfDay = (s.slot ?? idx) * 5;
    const hUtc = Math.floor(minOfDay / 60);
    const mUtc = minOfDay % 60;
    // Local WIB is UTC + 7
    const minWib = (minOfDay + 7 * 60) % 1440;
    const hWib = Math.floor(minWib / 60);
    const mWib = minWib % 60;
    const timeStrUtc = `${String(hUtc).padStart(2, '0')}:${String(mUtc).padStart(2, '0')}`;
    const timeStrWib = `${String(hWib).padStart(2, '0')}:${String(mWib).padStart(2, '0')}`;
    console.log(`Slot ${idx} | UTC ${timeStrUtc} | WIB ${timeStrWib} | ` + JSON.stringify(s));
  }
}

dumpHistory().catch(e => console.error(e));
