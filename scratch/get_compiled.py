import urllib.request, json

req = urllib.request.Request('http://192.168.0.105/api/v1/schedules/compiled')
with urllib.request.urlopen(req, timeout=5) as resp:
    raw = resp.read().decode('utf-8', errors='replace')
    data = json.loads(raw)
    print("Configuration Version:", data.get('data', {}).get('configurationVersion'))
    items = data.get('data', {}).get('compiled', [])
    print(f"Total compiled items: {len(items)}")
    for item in items:
        print(f"ID: {item.get('compiledId')} | schedId: {item.get('scheduleId')} | action: {item.get('action')} | trigger: {item.get('trigger')} | startTs: {item.get('startTimestamp')}")
