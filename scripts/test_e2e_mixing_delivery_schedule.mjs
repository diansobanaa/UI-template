// scripts/test_e2e_mixing_delivery_schedule.mjs
// Automated E2E verification of paired Mixing -> Delivery schedule execution on ESP32

const BASE_URL = 'http://192.168.0.147';
const AUTH_HEADER = { Authorization: 'Bearer agrotech-secret-key', 'Content-Type': 'application/json' };

async function get(path) {
  const r = await fetch(`${BASE_URL}${path}`, { headers: AUTH_HEADER });
  if (!r.ok) throw new Error(`GET ${path} failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function post(path, body) {
  const r = await fetch(`${BASE_URL}${path}`, {
    method: 'POST',
    headers: AUTH_HEADER,
    body: JSON.stringify(body)
  });
  if (!r.ok) throw new Error(`POST ${path} failed: ${r.status} ${await r.text()}`);
  return r.json();
}

async function del(path) {
  try {
    await fetch(`${BASE_URL}${path}`, { method: 'DELETE', headers: AUTH_HEADER });
  } catch {}
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

async function main() {
  console.log('=== E2E MIXING -> DELIVERY SCHEDULE EXECUTION TEST ===');

  // 1. Delete prior test intents and acknowledge any reboot-interrupted delivery
  console.log('[1/4] Cleaning previous test intents & unblocking greenhouse...');
  await del('/api/v1/schedule-intents/mix-test-01');
  await del('/api/v1/schedule-intents/fert-test-01');
  try {
    await post('/api/v1/fertigation/delivery/ack', { ghId: 'gh-muii7dtg' });
  } catch {}

  // 2. Read authoritative RTC clock
  const clockRes = await get('/api/v1/clock');
  const localTimeStr = clockRes.data.currentLocal; // e.g. "2026-10-15T13:19:15"
  console.log(`[2/4] Current ESP32 local clock: ${localTimeStr}`);

  const [datePart, timePart] = localTimeStr.split('T');
  const [curH, curM, curS] = timePart.split(':').map(Number);

  // Buffer: if seconds > 35, start in 2 minutes, else 1 minute
  let leadM = (curS > 35) ? 2 : 1;
  let mixM = curM + leadM;
  let mixH = curH;
  if (mixM >= 60) {
    mixM %= 60;
    mixH = (mixH + 1) % 24;
  }

  let fertM = mixM + 2;
  let fertH = mixH;
  if (fertM >= 60) {
    fertM %= 60;
    fertH = (fertH + 1) % 24;
  }

  const mixTimeStr = `${String(mixH).padStart(2, '0')}:${String(mixM).padStart(2, '0')}`;
  const fertTimeStr = `${String(fertH).padStart(2, '0')}:${String(fertM).padStart(2, '0')}`;
  console.log(`[3/4] Calculated schedule targets:`);
  console.log(`      Mixing start:   ${mixTimeStr} (in ~${leadM * 60 - curS}s)`);
  console.log(`      Delivery start: ${fertTimeStr}`);

  const executionPlan = {
    planVersion: 1,
    complexId: 'complex-01',
    ghId: 'gh-muii7dtg',
    configurationVersion: 39,
    configurationHash: null,
    targetWaterMl: 1000,
    rawWaterStartThresholdPercent: 20,
    mixing: {
      rawWaterStartThresholdPercent: 20,
      targetWaterMl: 1000
    },
    components: {
      mixingTank: 'pump_mixing',
      rawWater: 'pump_submersible',
      fillPump: 'pump_submersible',
      rawFlow: 'flow_raw_zjb1',
      level: 'float_lower',
      mixingPump: 'pump_mixing',
      deliveryPump: 'pump_dist',
      deliveryFlow: 'flow_fert_fs400a',
      pressure: null
    },
    resources: [
      { resourceId: 'res-pump_mixing', componentId: 'pump_mixing', shared: false, available: true },
      { resourceId: 'res-pump_submersible', componentId: 'pump_submersible', shared: false, available: true },
      { resourceId: 'res-flow_raw_zjb1', componentId: 'flow_raw_zjb1', shared: true, available: true },
      { resourceId: 'res-float_lower', componentId: 'float_lower', shared: false, available: true },
      { resourceId: 'res-pump_dist', componentId: 'pump_dist', shared: false, available: true },
      { resourceId: 'res-flow_fert_fs400a', componentId: 'flow_fert_fs400a', shared: false, available: true },
      { resourceId: 'res-pump_dosing_a', componentId: 'pump_dosing_a', shared: true, available: true },
      { resourceId: 'res-pump_dosing_b', componentId: 'pump_dosing_b', shared: true, available: true }
    ],
    routingPaths: [],
    routingValves: [],
    dosingChannels: [
      {
        componentId: 'pump_dosing_a',
        requestedMl: 20,
        rateMlPerSec: 1.8,
        runtimeSec: 11,
        calibrationId: 'CAL-PUMP_DOSING_A-V1',
        calibrationVersion: 1
      },
      {
        componentId: 'pump_dosing_b',
        requestedMl: 10,
        rateMlPerSec: 1.8,
        runtimeSec: 6,
        calibrationId: 'CAL-PUMP_DOSING_B-V1',
        calibrationVersion: 1
      }
    ],
    recipe: null,
    mixingDurationSec: 10,
    delivery: {
      mode: 'DURATION',
      targetDeliveredMl: 1000,
      targetFlowLpm: 0,
      targetPressureKpa: 0,
      durationSec: 10,
      toleranceMl: 100,
      allowDurationFallback: true
    },
    timeouts: {
      maxRuntimeSec: 600,
      minDosingRuntimeSec: 0,
      maxDosingRuntimeSec: 300,
      fillTimeoutSec: 60,
      deliveryTimeoutSec: 60
    },
    safety: {
      safetyAcknowledged: true,
      emergencyStopRequired: true
    }
  };

  const mixIntent = {
    id: 'mix-test-01',
    name: '[Mixing] Test Auto',
    action: 'MIXING',
    kind: 'mixing',
    complexId: 'complex-01',
    ghId: 'gh-muii7dtg',
    enabled: true,
    time: mixTimeStr,
    targetFertigationTime: fertTimeStr,
    linkedScheduleId: 'fert-test-01',
    trigger: {
      type: 'DAILY',
      hour: mixH,
      minute: mixM,
      daysOfWeek: 127
    },
    repeat: 'Every Day',
    targetMode: 'volume',
    targetWaterL: 1,
    rawWaterStartThresholdPercent: 20,
    mixingLeadTimeMinutes: 2,
    dosingAml: 20,
    dosingBml: 10,
    dosingChannels: [
      { componentId: 'pump_dosing_a', requestedMl: 20 },
      { componentId: 'pump_dosing_b', requestedMl: 10 }
    ],
    executionPlan
  };

  const fertIntent = {
    id: 'fert-test-01',
    name: '[Fertigasi] Test Auto',
    action: 'FERTIGATION',
    kind: 'fertigation',
    complexId: 'complex-01',
    ghId: 'gh-muii7dtg',
    enabled: true,
    time: fertTimeStr,
    targetFertigationTime: fertTimeStr,
    linkedScheduleId: 'mix-test-01',
    trigger: {
      type: 'DAILY',
      hour: fertH,
      minute: fertM,
      daysOfWeek: 127
    },
    repeat: 'Every Day',
    targetMode: 'volume',
    targetWaterL: 1,
    rawWaterStartThresholdPercent: 20,
    mixingLeadTimeMinutes: 2,
    dosingAml: 20,
    dosingBml: 10,
    dosingChannels: [
      { componentId: 'pump_dosing_a', requestedMl: 20 },
      { componentId: 'pump_dosing_b', requestedMl: 10 }
    ],
    executionPlan
  };

  console.log('[3/4] Persisting mixing intent...');
  await post('/api/v1/schedule-intents', mixIntent);
  console.log('[3/4] Persisting fertigation intent...');
  await post('/api/v1/schedule-intents', fertIntent);

  console.log('\n[4/4] Monitoring execution pipeline...');
  console.log('---------------------------------------------------------------------------------------------------------');
  console.log('Time     | Fert State  | Tank State        | Mix Occ State      | Fert Occ State     | Slot State');
  console.log('---------------------------------------------------------------------------------------------------------');

  let mixingStarted = false;
  let mixingCompleted = false;
  let deliveryStarted = false;
  let deliveryCompleted = false;
  let lastStateStr = '';

  const maxWaitMs = 6 * 60 * 1000; // 6 minutes timeout
  const startWait = Date.now();

  while (Date.now() - startWait < maxWaitMs) {
    await sleep(2000);

    let status;
    try {
      const res = await get('/api/v1/fertigation/status');
      status = res.data;
    } catch (e) {
      console.log(`[POLL ERROR]: ${e.message}`);
      continue;
    }

    const devTime = status.deviceTimestamp ? status.deviceTimestamp.split('T')[1].replace('Z','') : '';
    const occs = status.todaySchedule || [];
    const mixOcc = occs.find(o => o.scheduleId === 'mix-test-01') || {};
    const fertOcc = occs.find(o => o.scheduleId === 'fert-test-01') || {};
    const slots = status.activeDeliveries || [];
    const slot0 = slots[0] || {};

    const stateStr = `${devTime.padEnd(8)} | ${String(status.state).padEnd(11)} | ${String(status.mixingTankState).padEnd(17)} | ${String(mixOcc.status || 'NONE').padEnd(18)} | ${String(fertOcc.status || 'NONE').padEnd(18)} | ${String(slot0.state || 'NONE')}`;

    if (stateStr !== lastStateStr) {
      console.log(stateStr);
      lastStateStr = stateStr;
    }

    // Check milestones:
    // 1. Mixing started
    if (!mixingStarted) {
      if (status.state === 'MIXING' || mixOcc.status === 'PREPARING' || mixOcc.status === 'RUNNING') {
        mixingStarted = true;
        console.log(`>>> [EVENT] MIXING STARTED AT ${devTime}!`);
      }
    }

    // 2. Mixing completed
    if (mixingStarted && !mixingCompleted) {
      if (mixOcc.status === 'COMPLETED' || status.mixingTankState === 'READY_TO_FERTIGATE' || fertOcc.status === 'READY_TO_SEND') {
        mixingCompleted = true;
        console.log(`>>> [EVENT] MIXING COMPLETED AT ${devTime}! Batch ready in tank.`);
      }
    }

    // 3. Delivery started
    if (mixingCompleted && !deliveryStarted) {
      if (fertOcc.status === 'DISTRIBUTING' || slot0.state === 'DELIVERY_SLOT_DISTRIBUTING' || status.phase === 'DELIVERY') {
        deliveryStarted = true;
        console.log(`>>> [EVENT] DELIVERY (PENYALURAN) STARTED AT ${devTime}!`);
      }
    }

    // 4. Delivery completed
    if (deliveryStarted && !deliveryCompleted) {
      if (fertOcc.status === 'COMPLETED' || slot0.state === 'DELIVERY_SLOT_COMPLETE' || (status.dailyStats && status.dailyStats.runCountToday > 0)) {
        deliveryCompleted = true;
        console.log(`>>> [EVENT] DELIVERY COMPLETED AT ${devTime}! Both stages finished.`);
        break;
      }
    }

    // Check for failure
    if (mixOcc.status === 'FAILED') {
      console.error(`!!! [ERROR] Mixing occurrence failed: ${mixOcc.errorCode}`);
      process.exit(1);
    }
    if (fertOcc.status === 'FAILED') {
      console.error(`!!! [ERROR] Fertigation occurrence failed: ${fertOcc.errorCode}`);
      process.exit(1);
    }
    if (status.state === 'FAULTED') {
      console.error(`!!! [ERROR] Fertigation manager faulted: ${status.lastTerminalFault}`);
      process.exit(1);
    }
  }

  console.log('---------------------------------------------------------------------------------------------------------');
  if (mixingCompleted && deliveryCompleted) {
    console.log('SUCCESS: Full E2E cycle verified! Mixing executed and finished -> Delivery executed and finished.');
    process.exit(0);
  } else {
    console.error(`TIMEOUT: mixingStarted=${mixingStarted}, mixingCompleted=${mixingCompleted}, deliveryStarted=${deliveryStarted}, deliveryCompleted=${deliveryCompleted}`);
    process.exit(1);
  }
}

main().catch(e => {
  console.error('FATAL:', e);
  process.exit(1);
});
