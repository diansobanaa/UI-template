import serial
import time

s = serial.Serial('COM3', 115200, timeout=1)
s.setDTR(False)
s.setRTS(True)
time.sleep(0.1)
s.setRTS(False)

t0 = time.time()
while time.time() - t0 < 20:
    line = s.readline()
    if line:
        try:
            print(line.decode('utf-8', errors='replace'), end='')
        except Exception:
            pass
s.close()
