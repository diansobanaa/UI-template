import urllib.request
import json
import time

print("Monitoring live ESP32 DHT22 telemetry over LAN...")
for i in range(1, 6):
    time.sleep(3)
    try:
        req = urllib.request.urlopen("http://192.168.0.105/api/v1/telemetry/current", timeout=4)
        body = json.loads(req.read().decode())
        vals = body["data"]["values"]
        print(f"Cycle {i}: Temp={vals['temperatureAirC']} C | Hum={vals['humidityPct']} % | State={vals['dht22RetryState']} | Retries={vals['dht22RetryCount']}")
    except Exception as ex:
        print(f"Cycle {i}: ERROR {ex}")

