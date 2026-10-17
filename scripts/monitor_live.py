import serial
import time
import sys

sys.stdout.reconfigure(encoding='utf-8')

s = serial.Serial()
s.port = 'COM3'
s.baudrate = 115200
s.timeout = 1
s.dtr = False
s.rts = False
try:
    s.open()
    t0 = time.time()
    while time.time() - t0 < 10:
        data = s.read(1024)
        if data:
            print(data.decode('utf-8', errors='replace'), end='', flush=True)
finally:
    if s.is_open:
        s.close()
