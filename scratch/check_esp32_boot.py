import urllib.request
import json

try:
    req = urllib.request.urlopen("http://192.168.0.105/api/v1/telemetry", timeout=5)
    data = json.loads(req.read().decode("utf-8"))
    sys = data.get("system", {})
    fert = data.get("fertigation", {})
    print("ESP32 ONLINE!")
    print(f"Uptime: {sys.get('uptime_seconds')} seconds")
    print(f"IP: {sys.get('ip_address')}")
    print(f"Free Heap: {sys.get('free_heap')}")
    print(f"Reset Reason: {sys.get('reset_reason')}")
    print(f"Fertigation State: {fert.get('state')}")
    print(f"Delivered Today: {fert.get('delivered_liters_today')} L")
    print(f"Run Count Today: {fert.get('run_count_today')}")
except Exception as e:
    print(f"Error connecting to ESP32: {e}")
