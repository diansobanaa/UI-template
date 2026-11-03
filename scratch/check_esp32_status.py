import urllib.request
import json
import time

url = "http://192.168.0.105/api/v1/status"
with urllib.request.urlopen(url, timeout=5) as resp:
    data = json.loads(resp.read().decode('utf-8'))

d = data['data']
print("=== AGROTECH ESP32 LIVE STABILITY STATUS ===")
print(f"Device Model:       {d['device']['hardwareModel']}")
print(f"Firmware Version:   {d['device']['firmwareVersion']}")
print(f"Boot ID:            {d['device']['bootId']}")
print(f"Uptime:             {d['runtime']['uptimeSec']} seconds")
print(f"Runtime State:      {d['runtime']['state']}")
print(f"IP Address:         {d['network']['ip']} ({d['network']['ssid']})")
print(f"Free Heap (RAM):    {d['storage']['freeHeap']} bytes (~{d['storage']['freeHeap'] / (1024*1024):.2f} MB)")
print(f"Water Temp DS18B20: {d['sensors']['temperatureWaterC']} C")
print(f"Tamper Loop:        {d['safety']['tamperState']}")

active_acts = [c['componentId'] for c in d['actuators']['components'] if c['on']]
print(f"Active Actuators:   {'None (All safely OFF)' if not active_acts else active_acts}")

# Also check health endpoint
h_url = "http://192.168.0.105/api/v1/health"
with urllib.request.urlopen(h_url, timeout=5) as resp:
    h_data = json.loads(resp.read().decode('utf-8'))
print(f"Overall Health:     {h_data['data']['health']}")
print("============================================")

