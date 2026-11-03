import urllib.request
import json
import time

base = "http://192.168.0.105"

def get_status():
    r = urllib.request.urlopen(f"{base}/api/v1/well-pump", timeout=3)
    return json.loads(r.read())["data"]

def post_well_pump(body):
    req = urllib.request.Request(
        f"{base}/api/v1/well-pump",
        data=json.dumps(body).encode("utf-8"),
        headers={"Content-Type": "application/json"}
    )
    r = urllib.request.urlopen(req, timeout=3)
    return json.loads(r.read())["data"]

print("=== LIVE ESP32 HARDWARE VERIFICATION: WELL PUMP MANUAL PRIORITY OVER INTERVAL ===")
st = get_status()
print(f"Current Status: on={st['on']}, source={st['source']}, nextSchedule={st.get('nextSchedule')}")

# Turn ON manual for 15 minutes (900s)
print("\n[ACTION] Turning ON Well Pump manually for 900s (15 min)...")
post_well_pump({"on": True, "durationSeconds": 900})

st = get_status()
print(f"Status after ON: on={st['on']}, source={st['source']}, remaining={st['remainingSec']}s, manualActive={st['manualActive']}")
assert st['on'] == True
assert st['source'] == "WEB_UI"
assert st['manualActive'] == True

print("\nMonitoring across 15:55:00 (when schedule interval triggers)...")
for i in range(12):
    time.sleep(5)
    st = get_status()
    print(f"[{i*5 + 5}s] on={st['on']}, source={st['source']}, remaining={st['remainingSec']}s, manualActive={st['manualActive']}")
    assert st['on'] == True, "PUMP WAS INCORRECTLY SHUT OFF!"
    assert st['source'] == "WEB_UI", f"PUMP SOURCE WAS OVERWRITTEN TO {st['source']}!"
    assert st['manualActive'] == True, "MANUAL SESSION WAS DESTROYED!"

print("\n[VERIFICATION PASS] Pump stayed ON under WEB_UI manual priority across schedule arrival!")

# Turn OFF to safely return to idle
print("\n[CLEANUP] Turning OFF manual pump...")
post_well_pump({"on": False})
st_final = get_status()
print(f"Final Status: on={st_final['on']}, source={st_final['source']}, stopReason={st_final['stopReason']}")
assert st_final['on'] == False
assert st_final['manualActive'] == False
print("\nALL LIVE HARDWARE VERIFICATIONS COMPLETED SUCCESSFULLY!")

