import urllib.request, json

req = urllib.request.Request('http://192.168.0.105/api/v1/events?afterSequence=2697233&limit=100')
with urllib.request.urlopen(req, timeout=5) as resp:
    raw = resp.read().decode('utf-8', errors='replace')
    data = json.loads(raw)
    events = data.get('data', {}).get('events', [])
    print(f"Total events returned after 2697233: {len(events)}")
    for ev in events:
        print(f"[{ev.get('deviceTimestamp')}] seq={ev.get('sequence')} {ev.get('eventType')}: {ev.get('message', '')}")
