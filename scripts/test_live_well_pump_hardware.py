import urllib.request
import json
import time
import sys

BASE_URL = "http://192.168.0.141"

def api_get(path):
    req = urllib.request.Request(f"{BASE_URL}{path}")
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())

def api_post(path, data):
    body = json.dumps(data).encode()
    req = urllib.request.Request(f"{BASE_URL}{path}", data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=5) as resp:
        return json.loads(resp.read().decode())

print("=== STARTING LIVE HARDWARE WELL PUMP TEST (192.168.0.141) ===")

# Test 1: Initial state after boot
st1 = api_get("/api/v1/well-pump")["data"]
print(f"1. Initial status: on={st1['on']}, maxRuntimeSec={st1['maxRuntimeSec']}, source={st1.get('source')}")
assert st1["on"] == False, "Expected pump to be initially OFF"
assert st1["maxRuntimeSec"] == 900, f"Expected default 900s (15 min), got {st1['maxRuntimeSec']}"
print("   -> PASS: Initial state is clean Safe OFF with default 15-minute (900s) duration.")

# Test 2: Start manual ON with configured 10-minute duration (600s)
resp2 = api_post("/api/v1/well-pump", {"on": True, "durationSeconds": 600})["data"]
print(f"2. Turned ON (600s): on={resp2['on']}, maxRuntimeSec={resp2['maxRuntimeSec']}, remainingSec={resp2['remainingSec']}, source={resp2.get('source')}")
assert resp2["on"] == True, "Expected pump to be ON"
assert resp2["maxRuntimeSec"] == 600, f"Expected maxRuntimeSec=600, got {resp2['maxRuntimeSec']}"
assert resp2["source"] == "WEB_UI", f"Expected source=WEB_UI, got {resp2.get('source')}"
assert resp2["remainingSec"] <= 600 and resp2["remainingSec"] >= 595, "Expected remainingSec ~600"
print("   -> PASS: Manual ON with custom duration accepted and authoritative deadline bound to 600s.")

# Test 3: Idempotent duplicate ON command must NOT reset or extend deadline
time.sleep(2)
resp3 = api_post("/api/v1/well-pump", {"on": True, "durationSeconds": 1800})["data"]
print(f"3. Duplicate ON sent: on={resp3['on']}, maxRuntimeSec={resp3['maxRuntimeSec']}, remainingSec={resp3['remainingSec']}")
assert resp3["on"] == True, "Expected pump to remain ON"
assert resp3["maxRuntimeSec"] == 600, f"Deadline hijacked! Expected 600s, got {resp3['maxRuntimeSec']}"
assert resp3["remainingSec"] < 600, "Remaining seconds was incorrectly reset!"
print("   -> PASS: Duplicate ON ignored; active session deadline and ownership preserved.")

# Test 4: Manual OFF stops immediately and resets to 15m default
resp4 = api_post("/api/v1/well-pump", {"on": False})["data"]
print(f"4. Turned OFF: on={resp4['on']}, stopReason={resp4['stopReason']}, maxRuntimeSec={resp4['maxRuntimeSec']}")
assert resp4["on"] == False, "Expected pump to be OFF"
assert resp4["stopReason"] == "OPERATOR_OFF", f"Expected OPERATOR_OFF, got {resp4['stopReason']}"
assert resp4["maxRuntimeSec"] == 900, f"Expected reset to default 900s, got {resp4['maxRuntimeSec']}"
print("   -> PASS: Manual OFF de-energized relay immediately and reset maxRuntimeSec to 15-min default.")

# Test 5: Default ON without durationSeconds parameter
resp5 = api_post("/api/v1/well-pump", {"on": True})["data"]
print(f"5. Default ON (no duration param): on={resp5['on']}, maxRuntimeSec={resp5['maxRuntimeSec']}, source={resp5.get('source')}")
assert resp5["on"] == True, "Expected pump to be ON"
assert resp5["maxRuntimeSec"] == 900, f"Expected default 900s, got {resp5['maxRuntimeSec']}"
assert resp5["source"] == "WEB_UI", f"Expected source=WEB_UI, got {resp5.get('source')}"
print("   -> PASS: Default ON correctly initialized to 15 minutes (900s).")

# Turn off again
api_post("/api/v1/well-pump", {"on": False})

# Test 6: Automatic Timeout Shutoff Test (run for 4 seconds)
print("6. Testing automatic timeout shutoff (4-second bounded run)...")
resp6_start = api_post("/api/v1/well-pump", {"on": True, "durationSeconds": 4})["data"]
assert resp6_start["on"] == True
assert resp6_start["maxRuntimeSec"] == 4
print(f"   Started with 4-second limit. Waiting 5.5 seconds for ESP32 hardware timeout task...")
time.sleep(5.5)

st6_timeout = api_get("/api/v1/well-pump")["data"]
print(f"   Status after timeout: on={st6_timeout['on']}, stopReason={st6_timeout['stopReason']}, maxRuntimeSec={st6_timeout['maxRuntimeSec']}")
assert st6_timeout["on"] == False, "Expected pump to be automatically shut OFF by ESP32"
assert st6_timeout["stopReason"] == "MANUAL_RUNTIME_LIMIT_REACHED", f"Expected MANUAL_RUNTIME_LIMIT_REACHED, got {st6_timeout['stopReason']}"
assert st6_timeout["maxRuntimeSec"] == 900, f"Expected reset to default 900s for next run, got {st6_timeout['maxRuntimeSec']}"
print("   -> PASS: Automatic hardware timeout shutoff confirmed! Relay safe OFF, reason latched, duration reset to 15m.")

# Test 7: Clamp protection above 30 minutes
print("7. Testing maximum ceiling clamp above 30 minutes (e.g. 7200s)...")
resp7 = api_post("/api/v1/well-pump", {"on": True, "durationSeconds": 7200})["data"]
print(f"   Requested 7200s -> Resulting maxRuntimeSec={resp7['maxRuntimeSec']}")
assert resp7["maxRuntimeSec"] == 1800, f"Expected clamped to 1800s, got {resp7['maxRuntimeSec']}"
print("   -> PASS: Global 30-minute safety ceiling strictly enforced.")

# Clean up: Turn pump OFF
api_post("/api/v1/well-pump", {"on": False})
final_st = api_get("/api/v1/well-pump")["data"]
assert final_st["on"] == False
assert final_st["maxRuntimeSec"] == 900
print("   Final state clean: OFF, 900s default.")

print("\n=== ALL 7 LIVE HARDWARE REST SCENARIOS PASSED 100%! ===")
