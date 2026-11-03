with open('esp32/main/services/scheduler.c', 'r', encoding='utf-8') as f:
    for idx, line in enumerate(f, 1):
        if 'mixing_pump' in line.lower():
            print(f"{idx}: {line.strip()}")
