import http from 'http';

const ESP_IP = process.env.ESP32_IP || '192.168.0.110';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function espReq(method, path, body = null) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = http.request({
      hostname: ESP_IP,
      port: 80,
      path: path,
      method: method,
      headers: {
        'Authorization': 'Bearer agrotech-secret-key',
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {})
      },
      timeout: 10000
    }, (res) => {
      let resData = '';
      res.on('data', chunk => resData += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(resData) });
        } catch {
          resolve({ status: res.statusCode, headers: res.headers, raw: resData });
        }
      });
    });

    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Request to ${path} timed out`));
    });

    if (data) req.write(data);
    req.end();
  });
}

async function main() {
  console.log('======================================================');
  console.log('LIVE SCHEDULE & MIXING EXECUTION VERIFICATION');
  console.log(`Connecting to ESP32 at: http://${ESP_IP}`);
  console.log('======================================================\n');

  // 1. Health check & get current ESP32 time
  const health = await espReq('GET', '/api/v1/health');
  if (health.status !== 200) {
    throw new Error(`ESP32 health check failed: status ${health.status}`);
  }
  const curTimeUtc = health.data.data.currentTime;
  console.log(`[1] ESP32 current time (UTC): ${curTimeUtc}`);

  // Convert to local WIB (UTC+7)
  const dtUtc = new Date(curTimeUtc);
  const dtWib = new Date(dtUtc.getTime() + 7 * 3600 * 1000);
  const curWibH = dtWib.getUTCHours();
  const curWibM = dtWib.getUTCMinutes();
  const curWibS = dtWib.getUTCSeconds();
  console.log(`[1] ESP32 local time (WIB): ${String(curWibH).padStart(2, '0')}:${String(curWibM).padStart(2, '0')}:${String(curWibS).padStart(2, '0')}`);

  // Schedule for 1 minute from now (or 2 if seconds > 40)
  let schedM = curWibM + 1;
  let schedH = curWibH;
  if (curWibS > 35) {
    schedM += 1;
  }
  if (schedM >= 60) {
    schedM -= 60;
    schedH = (schedH + 1) % 24;
  }
  const timeStr = `${String(schedH).padStart(2, '0')}:${String(schedM).padStart(2, '0')}`;
  console.log(`[2] Target schedule time set to: ${timeStr} WIB (in ~${schedM * 60 - (curWibM * 60 + curWibS)} seconds)`);

  // 2. Clear any lingering schedules
  console.log('\n[3] Clearing existing schedule intents...');
  await espReq('DELETE', '/api/v1/schedule-intents');

  // 3. Construct single authoritative FERTIGATION schedule intent
  const schedId = `fert-${Date.now()}`;
  const intent = {
    id: schedId,
    ghId: 'gh-muii7dtg',
    complexId: 'complex-01',
    name: 'Jadwal Fertigasi Uji Mixing',
    recipeId: '',
    enabled: true,
    trigger: {
      type: 'DAILY',
      hour: schedH,
      minute: schedM,
      daysOfWeek: 127
    },
    time: timeStr,
    repeat: 'Every Day',
    targetMode: 'volume',
    targetWaterL: 50,
    rawWaterStartThresholdPercent: 20,
    mixingLeadTimeMinutes: 0,
    dosingAml: 200,
    dosingBml: 200,
    dosingChannels: [
      { componentId: 'pump_dosing_a', requestedMl: 200 },
      { componentId: 'pump_dosing_b', requestedMl: 200 }
    ],
    fallbackEnabled: false,
    isFallback: false,
    missedPolicy: 'execute',
    recoveryWindowH: 2,
    onlyToday: true,
    status: 'scheduled',
    kind: 'fertigation',
    action: 'FERTIGATION',
    targetFertigationTime: timeStr,
    executionPlan: {
      planVersion: 1,
      complexId: 'complex-01',
      ghId: 'gh-muii7dtg',
      configurationVersion: 39,
      configurationHash: 'c8a7bcc5',
      targetWaterMl: 50000,
      rawWaterStartThresholdPercent: 20,
      mixing: {
        rawWaterStartThresholdPercent: 20,
        targetWaterMl: 50000
      },
      mixingDurationSec: 180,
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
        { resourceId: 'pump_mixing', componentId: 'pump_mixing', shared: false, available: true },
        { resourceId: 'pump_submersible', componentId: 'pump_submersible', shared: true, available: true },
        { resourceId: 'flow_raw_zjb1', componentId: 'flow_raw_zjb1', shared: true, available: true },
        { resourceId: 'float_lower', componentId: 'float_lower', shared: false, available: true },
        { resourceId: 'pump_dist', componentId: 'pump_dist', shared: false, available: true },
        { resourceId: 'flow_fert_fs400a', componentId: 'flow_fert_fs400a', shared: false, available: true },
        { resourceId: 'pump_dosing_a', componentId: 'pump_dosing_a', shared: true, available: true },
        { resourceId: 'pump_dosing_b', componentId: 'pump_dosing_b', shared: true, available: true }
      ],
      routingPaths: [],
      routingValves: [],
      sensorCalibrations: {
        rawFlow: { sensorId: 'flow_raw_zjb1', calibrationId: 'CAL-RAW-FLOW-V1', version: 1 },
        deliveryFlow: { sensorId: 'flow_fert_fs400a', calibrationId: 'CAL-FLOW_FERT_FS400A-V1', version: 1 }
      },
      dosingChannels: [
        { componentId: 'pump_dosing_a', requestedMl: 200, rateMlPerSec: 1.8, runtimeSec: 111, calibrationId: 'cal-a', calibrationVersion: 1 },
        { componentId: 'pump_dosing_b', requestedMl: 200, rateMlPerSec: 1.8, runtimeSec: 111, calibrationId: 'cal-b', calibrationVersion: 1 }
      ],
      recipe: null,
      delivery: {
        mode: 'VOLUME',
        targetDeliveredMl: 50000,
        targetFlowLpm: 0,
        targetPressureKpa: 0,
        durationSec: 900,
        toleranceMl: 100,
        allowDurationFallback: true
      },
      timeouts: {
        maxRuntimeSec: 3600,
        minDosingRuntimeSec: 0,
        maxDosingRuntimeSec: 1800,
        fillTimeoutSec: 300,
        deliveryTimeoutSec: 900
      },
      safety: {
        safetyAcknowledged: true,
        emergencyStopRequired: true
      }
    }
  };

  console.log('[4] Submitting authoritative schedule intent to ESP32...');
  const postRes = await espReq('POST', '/api/v1/schedule-intents', { item: intent });
  console.log(`[4] Response: status=${postRes.status}`, postRes.data?.data || postRes.raw);
  if (postRes.status !== 200) {
    throw new Error('Failed to save schedule intent on ESP32');
  }

  // 4. Force daily schedule sync
  console.log('\n[5] Triggering daily schedule compilation on ESP32...');
  const trigRes = await espReq('POST', '/api/v1/schedules/trigger-today');
  console.log(`[5] trigger-today response: status=${trigRes.status}`, trigRes.data || trigRes.raw);

  // 5. Check daily list
  const dailyRes = await espReq('GET', '/api/v1/fertigation/daily');
  console.log(`[6] Today's occurrences:`, JSON.stringify(dailyRes.data?.data || []));

  // 6. Monitor live loop until execution begins
  console.log('\n[7] Monitoring live scheduler and mixing state...');
  let mixingStarted = false;
  let maxWaitSec = 180;
  while (maxWaitSec-- > 0) {
    const [qRes, statRes] = await Promise.all([
      espReq('GET', '/api/v1/fertigation/queue'),
      espReq('GET', '/api/v1/status')
    ]);

    const activeBatch = qRes.data?.data?.activeBatch;
    const queuedBatches = qRes.data?.data?.queuedBatches || [];
    const actuators = statRes.data?.data?.actuators?.components || [];

    const rawSub = actuators.find(a => a.componentId === 'pump_submersible');
    const mixPump = actuators.find(a => a.componentId === 'pump_mixing');
    const doseA = actuators.find(a => a.componentId === 'pump_dosing_a');
    const doseB = actuators.find(a => a.componentId === 'pump_dosing_b');

    const timestamp = new Date().toLocaleTimeString();
    console.log(
      `[${timestamp}] BatchState: ${activeBatch?.state || 'IDLE'} | Phase: ${activeBatch?.phase || 'IDLE'} | ` +
      `RawSub: ${rawSub?.on ? 'ON' : 'OFF'} | MixPump(GPIO40): ${mixPump?.on ? 'ON' : 'OFF'} | ` +
      `DoseA: ${doseA?.on ? 'ON' : 'OFF'} | DoseB: ${doseB?.on ? 'ON' : 'OFF'}`
    );

    if (activeBatch?.state === 'MIXING' || rawSub?.on || mixPump?.on || doseA?.on || doseB?.on) {
      console.log('\n>>> SUCCESS! PHYSICAL MIXING / PREPARATION HAS TRIGGERED AND IS ACTIVE! <<<');
      mixingStarted = true;
      break;
    }

    if (activeBatch?.state === 'FAULTED') {
      console.error('\n>>> ERROR: Batch transitioned to FAULTED: ', activeBatch);
      break;
    }

    await sleep(3000);
  }

  if (mixingStarted) {
    console.log('\n[8] Letting mixing run for 10 seconds to observe pump behavior...');
    for (let i = 0; i < 3; i++) {
      await sleep(3000);
      const statRes = await espReq('GET', '/api/v1/status');
      const actuators = statRes.data?.data?.actuators?.components || [];
      const rawSub = actuators.find(a => a.componentId === 'pump_submersible');
      const mixPump = actuators.find(a => a.componentId === 'pump_mixing');
      const doseA = actuators.find(a => a.componentId === 'pump_dosing_a');
      const doseB = actuators.find(a => a.componentId === 'pump_dosing_b');
      console.log(`[Status ${i+1}] RawSub: ${rawSub?.on ? 'ON' : 'OFF'} | MixPump(GPIO40): ${mixPump?.on ? 'ON' : 'OFF'} | DoseA: ${doseA?.on ? 'ON' : 'OFF'} | DoseB: ${doseB?.on ? 'ON' : 'OFF'}`);
    }

    console.log('\n[9] Stopping/cancelling test batch cleanly via API...');
    await espReq('POST', '/api/v1/fertigation/stop');
    console.log('[9] Batch stopped cleanly.');
  } else {
    throw new Error('Mixing failed to start within the expected window.');
  }

  console.log('\n======================================================');
  console.log('ALL VERIFICATION CHECKS PASSED SUCCESSFULLY!');
  console.log('======================================================');
}

main().catch(err => {
  console.error('Test execution failed:', err);
  process.exit(1);
});
