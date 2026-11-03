import serial
import time
import json
import urllib.request
import threading

def read_serial(lines, stop_event):
    try:
        s = serial.Serial()
        s.port = 'COM3'
        s.baudrate = 115200
        s.dtr = False
        s.rts = False
        s.timeout = 0.2
        s.open()
        while not stop_event.is_set():
            try:
                line = s.readline()
                if line:
                    decoded = line.decode('utf-8', errors='ignore')
                    lines.append(decoded)
                    print("[SERIAL] " + decoded, end='')
            except Exception as e:
                print(f"Serial err: {e}")
                break
        s.close()
    except Exception as e:
        print(f"Serial open err: {e}")

lines = []
stop_event = threading.Event()
t = threading.Thread(target=read_serial, args=(lines, stop_event))
t.start()

time.sleep(1.0) # Settle serial port

url_test = "http://192.168.0.105/api/v1/calibration/test-mixing"
payload = {
    "payload": {
        "rawWaterTargetMl": 500,
        "thresholdPercent": 20,
        "postMixDurationSec": 5,
        "channels": [
            {
                "componentId": "pump_dosing_a",
                "targetVolumeMl": 5
            }
        ]
    }
}

print("\n--- [STEP 1] Starting Test Mixing via REST API ---")
req = urllib.request.Request(url_test, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'}, method='POST')
with urllib.request.urlopen(req) as resp:
    print(f"Start Response: HTTP {resp.status}")

print("\n--- [STEP 2] Polling Status for mixingPump and PCF8574 shadow during mixing ---")
for i in range(15):
    time.sleep(0.8)
    try:
        with urllib.request.urlopen("http://192.168.0.105/api/v1/status", timeout=2) as resp:
            d = json.loads(resp.read().decode()).get('data', {})
            act = d.get('actuators', {})
            pcf = act.get('pcf8574', {})
            mix_on = act.get('mixingPump')
            shadow = pcf.get('shadow')
            p3 = pcf.get('pins', {}).get('p3_mixingPump')
            print(f"[POLL {i:02d}] mixingPump={mix_on} | pcf8574.shadow={shadow} (0x{shadow:02X}) | p3_mixingPump={p3}")
    except Exception as e:
        print(f"[POLL {i:02d}] err: {e}")

time.sleep(3.0)
stop_event.set()
t.join()
print("\n--- [STEP 3] Verification Complete ---")
