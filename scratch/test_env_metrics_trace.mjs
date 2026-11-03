import fs from 'node:fs';

async function testEnvironmentMetrics() {
  const [histRes, currRes] = await Promise.all([
    fetch('http://192.168.0.105/api/v1/telemetry/history?range=24H'),
    fetch('http://192.168.0.105/api/v1/telemetry/current')
  ]);
  const historyJson = await histRes.json();
  const currentJson = await currRes.json();

  const history = historyJson.data;
  const current = currentJson.data;

  console.log('History data keys:', Object.keys(history));
  console.log('Current data keys:', Object.keys(current));

  // Let's check dailyHistory in history
  const dailyHistory = history.dailyHistory;
  console.log('Is dailyHistory array?', Array.isArray(dailyHistory));
  console.log('dailyHistory.length:', dailyHistory?.length);

  // Now let's trace daily24hPoints logic from telemetry-presentation.ts
  const now = new Date(); // local time (WIB on Windows machine)
  console.log('Local now:', now.toString());
  console.log('now.getHours():', now.getHours(), 'now.getMinutes():', now.getMinutes());
  const currentSlot = Math.min(287, Math.max(0, Math.floor((now.getHours() * 60 + now.getMinutes()) / 5)));
  console.log('currentSlot calculated by JS:', currentSlot);

  // Check what daily24hPoints does:
  let hasBackendValues = false;
  const result = new Array(288);
  for (let i = 0; i < 288; i++) {
    const hSlot = dailyHistory[i];
    let val = null;
    if (hSlot && hSlot.valid) {
      val = hSlot.temperatureAirC ?? hSlot.temperatureC ?? null;
    }
    if (val !== null) hasBackendValues = true;
    const timeStr = hSlot?.time || `${String(Math.floor((i * 5) / 60)).padStart(2, '0')}:${String((i * 5) % 60).padStart(2, '0')}`;
    result[i] = {
      slot: i,
      time: timeStr,
      val: i <= currentSlot ? val : null,
      rawVal: val,
      valid: hSlot?.valid
    };
  }

  console.log('hasBackendValues:', hasBackendValues);
  
  // Print slots 130 to 166
  console.log('\n--- Slots 130 to 166 in processed result ---');
  for (let i = 130; i <= 166; i++) {
    console.log(`Slot ${i} (${result[i].time}) | valid=${result[i].valid} | rawVal=${result[i].rawVal} | val (i <= currentSlot ? val : null)=${result[i].val}`);
  }
}

testEnvironmentMetrics().catch(e => console.error(e));

