import urllib.request, json, time

url = 'http://192.168.0.105/api/v1/calibration/test-mixing'
payload = {
    'rawWaterTargetMl': 20000,
    'thresholdPercent': 20,
    'postMixDurationSec': 0,
    'channels': [{'componentId': 'pump_dosing_a', 'targetVolumeMl': 50}]
}
req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'}, method='POST')
try:
    with urllib.request.urlopen(req) as resp:
        print('START HTTP', resp.status)
except Exception as e:
    print('START ERR', e)

for i in range(8):
    time.sleep(0.5)
    try:
        with urllib.request.urlopen(url) as resp:
            d = json.loads(resp.read().decode()).get('data', {})
            st = d.get('status')
            ph = d.get('phase')
            ml = d.get('rawWaterActualMl')
            print(f"[{i}] st={st} ph={ph} ml={ml}")
    except Exception as e:
        print(f"[{i}] read err: {e}")

req_stop = urllib.request.Request(url + '/stop', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
try:
    with urllib.request.urlopen(req_stop) as resp:
        print('STOP HTTP', resp.status)
except Exception as e:
    print('STOP ERR', e)

req_disc = urllib.request.Request(url + '/discard', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
try:
    with urllib.request.urlopen(req_disc) as resp:
        print('DISCARD HTTP', resp.status)
except Exception as e:
    print('DISCARD ERR', e)
