const res = await fetch("http://192.168.0.105/api/v1/telemetry/history?range=24H");
const json = await res.json();
const dh = json.data?.dailyHistory || [];
console.log("Checking slots 135 to 165:");
for (let i = 135; i <= 165; i++) {
  const s = dh[i];
  if (s) {
    console.log(`Slot ${i} (${s.time}): valid=${s.valid}, tempAir=${s.temperatureAirC}`);
  }
}

