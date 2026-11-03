import urllib.request
import json
import time

base = "http://192.168.0.105"

def get_status():
    r = urllib.request.urlopen(f"{base}/api/v1/well-pump", timeout=3)
    return json.loads(r.read())["data"]

print("Observing regular automated schedule at 15:55:00...")
for i in range(10):
    st = get_status()
    print(f"[{st.get('deviceTimestamp')}] on={st['on']}, source={st['source']}, activeSched={st.get('activeScheduleId')}, stopReason={st.get('stopReason')}")
    time.sleep(5)

