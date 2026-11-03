import fs from 'node:fs';

async function testPresentation() {
  const res = await fetch('http://192.168.0.105/api/v1/telemetry/history?range=24H');
  const json = await res.json();
  const historyData = json.data;

  console.log('historyData keys:', Object.keys(historyData));
  console.log('dailyHistory length:', historyData.dailyHistory?.length);
  console.log('items length:', historyData.items?.length);

  // Let's inspect the slots around 11:00 to 14:00 (slots 130 to 170)
  console.log('\n--- SLOTS 130 to 170 in ESP32 response ---');
  for (let i = 130; i <= 170; i++) {
    const s = historyData.dailyHistory[i];
    const minOfDay = i * 5;
    const h = String(Math.floor(minOfDay / 60)).padStart(2, '0');
    const m = String(minOfDay % 60).padStart(2, '0');
    console.log(`Slot ${i} (${h}:${m}) | valid=${s.valid} | tempAir=${s.temperatureAirC} | temp=${s.temperatureC}`);
  }
}

testPresentation().catch(e => console.error(e));

