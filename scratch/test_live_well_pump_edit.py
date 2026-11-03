import urllib.request
import json
import time

# 1. Fetch current compiled schedules
req = urllib.request.urlopen("http://192.168.0.105/api/v1/schedules/compiled")
res = json.loads(req.read().decode("utf-8"))
compiled_data = res["data"]
print(f"Current configVersion: {compiled_data.get('configurationVersion')}")
print(f"Current compiled count: {len(compiled_data.get('compiled', []))}")

# 2. Modify well pump schedule (simulate editing interval duration to 35s)
new_version = compiled_data.get("configurationVersion", 1) + 1
payload = {
    "configurationVersion": new_version,
    "compiled": compiled_data.get("compiled", [])
}
for s in payload["compiled"]:
    if s.get("scheduleId") == "wellPump-1793239337798":
        s["parameters"]["durationSec"] = 35

data_bytes = json.dumps(payload).encode("utf-8")
post_req = urllib.request.Request(
    "http://192.168.0.105/api/v1/schedules/compiled",
    data=data_bytes,
    headers={"Content-Type": "application/json"},
    method="POST"
)

print(f"Deploying updated compiled schedules with configVersion {new_version}...")
post_res = urllib.request.urlopen(post_req, timeout=10)
print(f"Deploy response: {post_res.status} {post_res.read().decode('utf-8')}")

time.sleep(2)

# 3. Check fertigation status after deploy
f_req = urllib.request.urlopen("http://192.168.0.105/api/v1/fertigation/status")
f_res = json.loads(f_req.read().decode("utf-8"))["data"]

print("\n--- FERTIGATION STATUS POST-DEPLOY ---")
print(f"State: {f_res.get('state')}")
print(f"Phase: {f_res.get('phase')}")
print(f"Queued Batches: {len(f_res.get('queuedBatches', []))}")
print(f"Active Deliveries: {len(f_res.get('activeDeliveries', []))}")

today_sched = f_res.get("todaySchedule", [])
for item in today_sched:
    occ_id = item.get("occurrenceId")
    status = item.get("status")
    print(f"  {occ_id}: status={status}, batchId={item.get('batchId')}, completedTs={item.get('completedTimestamp')}")

# Assertions
assert f_res.get("state") == "IDLE", f"Fertigation state must be IDLE, got {f_res.get('state')}"
assert len(f_res.get("queuedBatches", [])) == 0, "No batches should be queued!"
assert len(f_res.get("activeDeliveries", [])) == 0, "No active deliveries!"

mix_1212 = next((s for s in today_sched if "1793250483978-1793250720" in s.get("occurrenceId", "")), None)
fert_1215 = next((s for s in today_sched if "1793250483978-1793250900" in s.get("occurrenceId", "")), None)

assert mix_1212 is not None and mix_1212.get("status") == "COMPLETED", "mix-1212 must remain COMPLETED!"
assert fert_1215 is not None and fert_1215.get("status") == "COMPLETED", "fert-1215 must remain COMPLETED!"

print("\n>>> LIVE VERIFICATION TEST PASSED! ZERO REPLAY! <<<")
