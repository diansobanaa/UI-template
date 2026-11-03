with open('esp32/main/hal/actuator_hal.c', 'r', encoding='utf-8') as f:
    text = f.read()

target = """    /* Drive all registered hardware outputs inactive */
    for (size_t i = 0; i < hardware_registry_get_count(); ++i) {
        hw_component_info_t info;
        if (hardware_registry_get_by_index(i, &info) == ESP_OK) {
            if (info.gpio >= 0 && (info.domain == HW_DOMAIN_ACTUATOR || info.domain == HW_DOMAIN_SECURITY)) {
                uint8_t off_lvl = !info.active_level;
                gpio_set_level((gpio_num_t)info.gpio, off_lvl);
            }
        }
    }"""

replacement = """    /* Drive all registered hardware outputs inactive */
    for (size_t i = 0; i < hardware_registry_get_count(); ++i) {
        hw_component_info_t info;
        if (hardware_registry_get_by_index(i, &info) != ESP_OK) continue;
        if (info.wiring.interface == HW_INTERFACE_GPIO && info.wiring.gpio >= 0) {
            const uint8_t active = resolve_active_level(&info, DEFAULT_ACTIVE_LEVEL);
            const uint8_t off_lvl = !active;
            gpio_set_level((gpio_num_t)info.wiring.gpio, off_lvl);
            runtime_set_locked(info.component_id, false, ACTUATOR_OWNER_NONE);
        }
    }"""

assert target in text, 'target not found'
text = text.replace(target, replacement, 1)

with open('esp32/main/hal/actuator_hal.c', 'w', encoding='utf-8', newline='') as f:
    f.write(text)

print("SUCCESS")

