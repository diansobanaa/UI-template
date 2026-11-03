with open('esp32/main/main.c', 'r', encoding='utf-8') as f:
    text = f.read()

target1 = '#include "services/well_pump_mgr.h"'
replacement1 = '#include "services/well_pump_mgr.h"\n#include "services/ota_mgr.h"'

target2 = '  /* Trigger deferred power-loss recovery (lazy_start) for Well Pump &'
replacement2 = '  /* Initialize application health check for OTA verification & rollback */\n  ota_mgr_init_health_check();\n\n  /* Trigger deferred power-loss recovery (lazy_start) for Well Pump &'

assert target1 in text, 'target1 not found'
assert target2 in text, 'target2 not found'

text = text.replace(target1, replacement1, 1)
text = text.replace(target2, replacement2, 1)

with open('esp32/main/main.c', 'w', encoding='utf-8', newline='') as f:
    f.write(text)

print("SUCCESS")

