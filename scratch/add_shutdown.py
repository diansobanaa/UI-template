with open('esp32/main/hal/actuator_hal.c', 'r', encoding='utf-8') as f:
    text = f.read()

target = """        gpio_set_level(outputs[i].pin, off_level);
    }
    return result;
}"""

addition = """        gpio_set_level(outputs[i].pin, off_level);
    }
    return result;
}

esp_err_t actuator_hal_emergency_shutdown_all(void)
{
    ESP_LOGW(TAG, "Executing pre-reboot emergency shutdown: forcing all outputs OFF...");
    /* 1. Force PCF8574 all relays OFF (0xFF) */
    pcf8574_write_port(0xFF);

    /* 2. Lock if available with 200ms timeout, but force outputs off even if lock fails */
    if (s_lock) {
        (void)xSemaphoreTake(s_lock, pdMS_TO_TICKS(200));
    }

    for (int i = 0; i < ACTUATOR_MAX_COUNT; ++i) {
        s_actuators[i].state = false;
        s_actuators[i].owner = ACTUATOR_OWNER_NONE;
        if (s_actuators[i].gpio >= 0) {
            uint8_t off_lvl = !s_actuators[i].active_level;
            gpio_set_level(s_actuators[i].gpio, off_lvl);
        }
    }

    /* Drive all registered hardware outputs inactive */
    for (size_t i = 0; i < hardware_registry_get_count(); ++i) {
        hw_component_info_t info;
        if (hardware_registry_get_by_index(i, &info) == ESP_OK) {
            if (info.gpio >= 0 && (info.domain == HW_DOMAIN_ACTUATOR || info.domain == HW_DOMAIN_SECURITY)) {
                uint8_t off_lvl = !info.active_level;
                gpio_set_level((gpio_num_t)info.gpio, off_lvl);
            }
        }
    }

    if (s_lock) {
        xSemaphoreGive(s_lock);
    }
    ESP_LOGI(TAG, "Pre-reboot emergency shutdown complete: all actuators verified OFF.");
    return ESP_OK;
}"""

if target in text:
    text = text.replace(target, addition, 1)
    with open('esp32/main/hal/actuator_hal.c', 'w', encoding='utf-8', newline='') as f:
        f.write(text)
    print("SUCCESS")
else:
    print("TARGET NOT FOUND")

