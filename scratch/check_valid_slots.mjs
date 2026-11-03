import fs from 'node:fs';

async function checkValidSlots() {
  const res = await fetch('http://192.168.0.105/api/v1/telemetry/history?range=24H');
  const json = await res.json();
  const dh = json.data.dailyHistory || [];

  const validSlots = dh.filter(s => s.valid === true);
  console.log(`Total valid slots: ${validSlots.length} out of ${dh.length}`);

  let ranges = [];
  let currentRange = null;

  for (const s of dh) {
    if (s.valid) {
      if (!currentRange) {
        currentRange = { start: s.slot, startTime: s.time, end: s.slot, endTime: s.time, count: 1 };
      } else {
        currentRange.end = s.slot;
        currentRange.endTime = s.time;
        currentRange.count++;
      }
    } else {
      if (currentRange) {
        ranges.push(currentRange);
        currentRange = null;
      }
    }
  }
  if (currentRange) ranges.push(currentRange);

  console.log('Continuous valid ranges in ESP32:');
  for (const r of ranges) {
    console.log(`  Range: Slot ${r.start} (${r.startTime}) -> Slot ${r.end} (${r.endTime}), count=${r.count}`);
  }

  // Also check events log or reset reason!
  console.log('\nChecking last 5 chunk logs from events.log to see if ESP32 rebooted recently...');
  try {
    const jobRes = await fetch('http://192.168.0.105/api/v1/export/jobs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'EVENTS', format: 'JSON', chunkSize: 100 })
    });
    const jobJson = await jobRes.json();
    console.log('Export job created:', jobJson);
    if (jobJson.data?.jobId) {
      const jobId = jobJson.data.jobId;
      const totalChunks = jobJson.data.totalChunks || 1;
      const lastChunkRes = await fetch(`http://192.168.0.105/api/v1/export/jobs/${jobId}/chunks/${totalChunks - 1}`);
      const lastChunkJson = await lastChunkRes.json();
      console.log(`Last chunk has ${lastChunkJson.data?.records?.length} records`);
      const recs = lastChunkJson.data?.records || [];
      const boots = recs.filter(r => r.event === 'SYSTEM_BOOT' || r.event === 'BOOT' || (r.details && r.details.includes('BOOT')));
      console.log('Recent boot events in last chunk:');
      for (const b of boots) {
        console.log(' ', b.timestamp, b.event, b.details);
      }
      console.log('Last 5 records in events.log:');
      for (const r of recs.slice(-5)) {
        console.log(' ', r.timestamp, r.event, r.details);
      }
    }
  } catch (e) {
    console.log('Error checking export jobs:', e.message);
  }
}

checkValidSlots().catch(e => console.error(e));

