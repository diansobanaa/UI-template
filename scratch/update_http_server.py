with open('esp32/main/http/http_server.c', 'r', encoding='utf-8') as f:
    text = f.read()

target1 = 'extern void register_api_storage_handlers(httpd_handle_t server);'
replacement1 = 'extern void register_api_storage_handlers(httpd_handle_t server);\n#include "services/ota_mgr.h"'

target2 = '  register_api_storage_handlers(s_server);'
replacement2 = '  register_api_storage_handlers(s_server);\n  ota_mgr_register_routes(s_server);'

assert target1 in text, 'target1 not found'
assert target2 in text, 'target2 not found'

text = text.replace(target1, replacement1, 1)
text = text.replace(target2, replacement2, 1)

with open('esp32/main/http/http_server.c', 'w', encoding='utf-8', newline='') as f:
    f.write(text)

print("SUCCESS")

