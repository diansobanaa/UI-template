import serial
import time

s = serial.Serial('COM3', 115200, timeout=0.5)
t0 = time.time()
while time.time() - t0 < 5:
    line = s.readline()
    if line:
        print(line.decode('utf-8', errors='ignore'), end='')
s.close()
