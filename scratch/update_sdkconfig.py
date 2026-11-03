with open('esp32/sdkconfig', 'r', encoding='utf-8') as f:
    text = f.read()

target = '# CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE is not set'
replacement = 'CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y'

assert target in text, 'target not found'
text = text.replace(target, replacement, 1)

with open('esp32/sdkconfig', 'w', encoding='utf-8', newline='') as f:
    f.write(text)

print("SUCCESS")

