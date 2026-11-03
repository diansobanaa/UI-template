async function testLiveBackfillPipeline() {
  console.log('Testing live backfill pipeline from localhost proxy...');
  const res = await fetch('http://localhost:5173/api/v1/telemetry/history?range=24H');
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  const dh = json.data?.dailyHistory;
  if (!dh || dh.length !== 288) {
    throw new Error(`Expected 288 daily history slots, got ${dh?.length}`);
  }
  console.log('Daily history slots received: 288');

  // Verify slot 101 (08:25) to slot 163 (13:35) are continuous
  const morningToAfternoon = dh.slice(101, 164);
  const invalidInBetween = morningToAfternoon.filter(s => !s.valid);
  console.log(`Slots 101 to 163 count: ${morningToAfternoon.length}, Invalid count: ${invalidInBetween.length}`);
  if (invalidInBetween.length > 0) {
    console.error('Unexpected invalid slots:', invalidInBetween);
  } else {
    console.log('SUCCESS: ALL slots from 08:25 to 13:35 (while PC was turned off) are 100% VALID and retrieved via Proxy!');
  }
}

testLiveBackfillPipeline().catch(console.error);
