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

print("Initial status:")
st0 = get_status()
print(f"  on={st0['on']}, manualActive={st0['manualActive']}, source={st0['source']}, maxRuntime={st0['maxRuntimeSec']}")

print("\nStarting manual run (15 minutes = 900s) via {'on': True, 'durationSeconds': 900}...")
st1 = post_well_pump({"on": True, "durationSeconds": 900})
print(f"  on={st1['on']}, manualActive={st1['manualActive']}, source={st1['source']}, remaining={st1['remainingSec']}, maxRuntime={st1['maxRuntimeSec']}")
assert st1['on'] == True
assert st1['manualActive'] == True
assert st1['source'] == "WEB_UI"
assert st1['remainingSec'] > 895

time.sleep(2)
st2 = get_status()
print(f"Status after 2s: on={st2['on']}, elapsed={st2['elapsedSec']}, remaining={st2['remainingSec']}, source={st2['source']}")
assert st2['on'] == True
assert st2['manualActive'] == True
assert st2['elapsedSec'] >= 1
assert st2['source'] == "WEB_UI"

print("\nStopping manual run via {'on': False}...")
st3 = post_well_pump({"on": False})
print(f"  on={st3['on']}, manualActive={st3['manualActive']}, source={st3['source']}, stopReason={st3['stopReason']}")
assert st3['on'] == False
assert st3['manualActive'] == False
assert st3['source'] == "NONE"

print("\nLIVE HARDWARE TEST PASSED!")
