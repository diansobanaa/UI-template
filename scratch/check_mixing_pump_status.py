import urllib.request, json, time

url_test = 'http://192.168.0.105/api/v1/calibration/test-mixing'
url_status = 'http://192.168.0.105/api/v1/status'

payload = {
    'rawWaterTargetMl': 20000,
    'thresholdPercent': 20,
    'postMixDurationSec': 0,
    'channels': [{'componentId': 'pump_dosing_a', 'targetVolumeMl': 50}]
}

# 1. Start test mixing
req = urllib.request.Request(url_test, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'}, method='POST')
with urllib.request.urlopen(req) as resp:
    print('Started test mixing:', resp.status)

time.sleep(1.0)

# 2. Query /api/v1/status
with urllib.request.urlopen(url_status) as resp:
    d = json.loads(resp.read().decode()).get('data', {})
    act = d.get('actuators', {})
    print('actuators.mixingPump:', act.get('mixingPump'))
    print('actuators.distPump:', act.get('distPump'))
    print('actuators.rawSubmersible:', act.get('rawSubmersible'))
    print('actuators.pcf8574.shadow:', act.get('pcf8574', {}).get('shadow'))
    print('actuators.pcf8574.pins.p3_mixingPump:', act.get('pcf8574', {}).get('pins', {}).get('p3_mixingPump'))
    for c in act.get('components', []):
        if c.get('componentId') == 'pump_mixing':
            print('components[pump_mixing]:', json.dumps(c))

# 3. Stop and discard
req_stop = urllib.request.Request(url_test + '/stop', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
with urllib.request.urlopen(req_stop) as resp:
    print('Stopped test mixing:', resp.status)

req_disc = urllib.request.Request(url_test + '/discard', data=b'{}', headers={'Content-Type': 'application/json'}, method='POST')
with urllib.request.urlopen(req_disc) as resp:
    print('Discarded test mixing:', resp.status)
