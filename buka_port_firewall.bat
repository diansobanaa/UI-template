@echo off
echo ==============================================
echo   Membuka Port Firewall untuk AgroTech UI
echo ==============================================
netsh advfirewall firewall add rule name="AgroTech UI 4173" dir=in action=allow protocol=TCP localport=4173 profile=any
netsh advfirewall firewall add rule name="AgroTech UI 5173" dir=in action=allow protocol=TCP localport=5173 profile=any
netsh advfirewall firewall add rule name="AgroTech Backend 8090" dir=in action=allow protocol=TCP localport=8090 profile=any
echo.
echo Selesai! Port 4173, 5173, dan 8090 berhasil dibuka.
echo Tekan tombol apa saja untuk menutup...
pause >nul
