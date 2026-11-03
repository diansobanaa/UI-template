import serial
import time
import requests
import threading

def read_serial(lines, stop_event):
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
                print(decoded, end='')
        except Exception as e:
            print(f"Serial err: {e}")
            break
    s.close()

lines = []
stop_event = threading.Event()
t = threading.Thread(target=read_serial, args=(lines, stop_event))
t.start()

time.sleep(1.0) # Let serial listener settle

url = "http://192.168.0.105/api/v1/calibration/test-mixing"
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

print(f"\n--- Sending POST {url} ---")
try:
    resp = requests.post(url, json=payload, timeout=5)
    print(f"HTTP {resp.status_code}: {resp.text}")
except Exception as e:
    print(f"HTTP err: {e}")

time.sleep(12.0)
stop_event.set()
t.join()
print("\n--- Done capturing ---")
