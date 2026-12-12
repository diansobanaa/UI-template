#include "services/panel_button_mgr.h"
#include "services/well_pump_mgr.h"
#include "services/alarm_mgr.h"
#include "services/event_mgr.h"
#include "services/safety_monitor.h"
#include "services/telemetry_mgr.h"
#include "hal/button_hal.h"
#include "hal/actuator_hal.h"
#include "hal/tft_hal.h"
#include "network/network_mgr.h"
#include "config/pin_config.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/timers.h"
#include "freertos/queue.h"
#include "freertos/task.h"
#include "esp_heap_caps.h"
#include "driver/gpio.h"
#include "esp_timer.h"
#include <string.h>

static const char *TAG = "PANEL_BTN_MGR";

#define PANEL_BTN_QUEUE_LEN           16
#define BUTTON4_QUICK_PRESS_MAX_MS    800
#define BUTTON4_PRESS_WINDOW_MS       3000
#define BUTTON4_REQUIRED_PRESSES      3
#define BUTTON4_FORCE_CONNECT_PRESSES  2

/* SOFTAP-BTN: GPIO 0 (BOOT/MODE) long-press detection for SoftAP toggle.
 * Since ALL 49 GPIOs (0-48) on ESP32-S3-WROOM-1-N16R8 are in use or reserved,
 * there is NO free GPIO for a dedicated SoftAP button. Instead, we reuse
 * GPIO 0 (BOOT/MODE button) with press-duration discrimination:
 *   - Short press (< 500ms): cycle TFT screen (existing behavior, unchanged)
 *   - Long press (>= 3000ms): toggle SoftAP / Direct Local Mode
 *   - Medium press (500-3000ms): ignored (dead zone, prevents accidental trigger)
 *
 * Implementation: FreeRTOS one-shot timer started on press-down. If timer
 * fires (button still held after 3s), SoftAP is toggled immediately — operator
 * gets instant feedback without waiting for release. On release, if long-press
 * was already triggered, TFT switch is suppressed.
 *
 * Safety: toggle_direct_local_mode() does NOT reboot, does NOT erase config,
 * does NOT reset schedules/recipes/crop data. It only enables/disables SoftAP
 * WiFi interface. All local operations and safety interlocks remain active.
 */
#define MODE_BTN_SOFTAP_HOLD_MS           3000  /* 3 second hold to toggle SoftAP */
#define MODE_BTN_SHORT_PRESS_MAX          500   /* < 500ms = short press (TFT switch) */
#define ACTUATOR_BTN_COOLDOWN_MS          2000  /* Minimum 2s lockout between normal physical toggles (anti-bounce / anti-EMI) */
#define ACTUATOR_BTN_PANIC_LOCKOUT_MS     5000  /* Sliding 5s re-energize lockout after panic multi-press */
#define ACTUATOR_BTN_PANIC_ON_PRESSES     2     /* 2 extra presses during 2s post-ON guard = panic force-OFF override */

typedef struct {
    button_id_t btn;
    bool pressed;
    bool long_press;
    uint32_t duration_ms;
} panel_btn_event_t;

typedef struct {
    int64_t last_on_toggle_us;      /* Timestamp of last physical OFF->ON (0 if turned OFF or started remotely) */
    int64_t lockout_until_us;       /* Re-energize (OFF->ON) blocked until this timestamp */
    uint8_t suppressed_on_presses;  /* Extra presses seen while ON during 2s post-ON bounce guard */
    bool panic_active;              /* True while sliding 5s panic OFF lockout is active */
} actuator_btn_guard_t;

static QueueHandle_t s_panel_btn_queue = NULL;
static TaskHandle_t s_panel_worker_handle = NULL;
static uint8_t s_button4_press_count = 0;
static int64_t s_button4_window_start_us = 0;
static actuator_btn_guard_t s_well_pump_guard = {0};
static actuator_btn_guard_t s_lighting_guard = {0};
static TimerHandle_t s_button4_action_timer = NULL;
static TimerHandle_t s_softap_btn_timer = NULL;
static volatile bool s_mode_long_fired = false;

static void reset_button4_sequence(void)
{
    s_button4_press_count = 0;
    s_button4_window_start_us = 0;
}

static void button4_action_timer_callback(TimerHandle_t xTimer)
{
    (void)xTimer;
    if (s_button4_press_count == BUTTON4_FORCE_CONNECT_PRESSES && s_button4_window_start_us != 0) {
        reset_button4_sequence();
        esp_err_t err = network_mgr_force_router_connect();
        if (err == ESP_OK) ESP_LOGI(TAG, "Button 4 double-press: forced immediate router connection attempt.");
        else ESP_LOGW(TAG, "Button 4 double-press: router connection attempt unavailable (0x%x).", err);
        return;
    }
    reset_button4_sequence();
}

static void toggle_direct_local_mode(void)
{
    if (network_mgr_is_direct_local_mode()) {
        esp_err_t err = network_mgr_exit_direct_local_mode();
        if (err == ESP_OK) ESP_LOGI(TAG, "Direct Local Mode / SoftAP OFF.");
        else ESP_LOGW(TAG, "Direct Local Mode / SoftAP could not exit (0x%x).", err);
    } else {
        esp_err_t err = network_mgr_enter_direct_local_mode();
        if (err == ESP_OK) ESP_LOGI(TAG, "Direct Local Mode / SoftAP ON. Connect to AGROTECH-SETUP-XXXX and open 192.168.4.1/setup");
        else ESP_LOGW(TAG, "Direct Local Mode / SoftAP could not start (0x%x).", err);
    }
}

/* MODE-BTN (GPIO 0) 3s long-press timer callback.
 * STACK-SAFETY: NEVER run Wi-Fi SoftAP toggle or safety recovery inside Tmr Svc
 * (small daemon stack). Instead, enqueue a long_press event onto
 * s_panel_btn_queue so panel_btn_worker_task (5120 B internal RAM stack)
 * executes it safely without stack overflow or NVS/SPIFFS cache crashes. */
static void softap_btn_timer_callback(TimerHandle_t xTimer)
{
    (void)xTimer;
    if (button_hal_is_pressed(BUTTON_MODE)) {
        s_mode_long_fired = true;
        panel_btn_event_t evt = {
            .btn = BUTTON_MODE,
            .pressed = true,
            .long_press = true,
            .duration_ms = MODE_BTN_SOFTAP_HOLD_MS,
        };
        if (s_panel_btn_queue) {
            (void)xQueueSend(s_panel_btn_queue, &evt, 0);
        }
    }
}

static void handle_mode_long_press(void)
{
    bool safety_blocked = actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands();
    if (safety_blocked) {
        char reason_code[48] = {0};
        char reason_msg[128] = {0};
        ESP_LOGI(TAG, "MODE button 3s long-press while E-STOP/SAFETY_FAULT active -> requesting physical recovery...");
        esp_err_t err = safety_monitor_request_recovery(reason_code, sizeof(reason_code),
                                                        reason_msg, sizeof(reason_msg));
        if (err == ESP_OK) {
            ESP_LOGI(TAG, "Physical E-STOP release SUCCEEDED (all actuators remain OFF).");
            telemetry_mgr_trigger_transition("SAFETY_RECOVERY");
            alarm_mgr_trigger_feedback_beep(2, 120, 100);
            tft_show_status_banner("E-STOP OFF", "SYSTEM SAFE", "ACTUATORS OFF", false, 2500);
        } else {
            const char *sub = reason_code[0] ? reason_code : "HAZARD ACTIVE";
            if (strcmp(reason_code, "WATER_TEMP_HIGH") == 0) {
                sub = "WATER TEMP > 45C";
            } else if (strcmp(reason_code, "SAFETY_SENSOR_STALE") == 0) {
                sub = "SENSOR STALE";
            } else if (strcmp(reason_code, "MAINTENANCE_REQUIRED") == 0) {
                sub = "MAINT REQUIRED";
            }
            ESP_LOGW(TAG, "Physical E-STOP release BLOCKED: %s (%s)",
                     reason_code[0] ? reason_code : "UNKNOWN",
                     reason_msg[0] ? reason_msg : "Hazard still active");
            alarm_mgr_trigger_feedback_beep(3, 100, 80);
            tft_show_status_banner("RESUME DENY", sub, "CHECK HAZARD", true, 3000);
        }
        return;
    }

    /* Normal operating mode: toggle SoftAP / Direct Local Mode cleanly in worker task */
    ESP_LOGI(TAG, "MODE button 3s long-press in NORMAL mode -> toggling SoftAP / Direct Local Mode");
    toggle_direct_local_mode();
    bool ap_on = network_mgr_is_direct_local_mode();
    alarm_mgr_trigger_feedback_beep(1, 100, 0);
    tft_show_status_banner(ap_on ? "SOFTAP ON" : "SOFTAP OFF",
                           ap_on ? "DIRECT LOCAL" : "ROUTER MODE",
                           ap_on ? "192.168.4.1" : "NORMAL MODE",
                           false, 2000);
}

static bool well_pump_is_on_cb(void)
{
    return actuator_hal_get_state(ACTUATOR_WELL_PUMP);
}

static void well_pump_force_off_cb(void)
{
    (void)well_pump_manual_stop("PANIC_BUTTON_STOP");
}

static bool lighting_is_on_cb(void)
{
    return actuator_hal_get_state(ACTUATOR_GH_LIGHT);
}

static void lighting_toggle_raw_cb(void)
{
    /* Official single actuator command entry point for physical lighting button toggle */
    bool current_on = actuator_hal_get_state(ACTUATOR_GH_LIGHT);
    bool desired_on = !current_on;
    esp_err_t err = actuator_hal_request(ACTUATOR_GH_LIGHT, desired_on,
                                         ACTUATOR_SOURCE_MANUAL,
                                         "physical_button_toggle");
    ESP_LOGI(TAG, "Physical lighting button toggle: %s -> %s (result: %s)",
             current_on ? "ON" : "OFF", desired_on ? "ON" : "OFF",
             esp_err_to_name(err));
}

static void lighting_force_off_cb(void)
{
    esp_err_t err = actuator_hal_request(ACTUATOR_GH_LIGHT, false,
                                         ACTUATOR_SOURCE_SAFETY,
                                         "physical_panic_stop");
    ESP_LOGW(TAG, "Physical lighting PANIC FORCE-OFF executed (result: %s)",
             esp_err_to_name(err));
}

/* Fail-safe operator button controller (shared by Well Pump & Lighting):
 * 1. Normal OFF->ON / ON->OFF: instant (~60ms debounce) with 2s anti-bounce/EMI guard.
 * 2. Panic override while ON (<2s after ON): 1st extra edge ignored (bounce/EMI);
 *    2nd+ rapid press bypasses guard, forces OFF immediately, and latches 5s lockout.
 * 3. Panic mash while OFF (during lockout): never re-energizes; re-asserts physical OFF
 *    and slides the 5s re-energize lockout forward from the latest press.
 * 4. Stopping a remote (Web UI / Schedule) ON session always works on 1st press (0 delay). */
static void handle_actuator_button_press(actuator_btn_guard_t *guard,
                                         const char *label,
                                         const char *component_id,
                                         bool (*get_state_fn)(void),
                                         void (*toggle_fn)(void),
                                         void (*force_off_fn)(void))
{
    int64_t now_us = esp_timer_get_time();
    bool currently_on = get_state_fn();

    if (currently_on) {
        int64_t since_on_ms = (guard->last_on_toggle_us != 0)
                                  ? ((now_us - guard->last_on_toggle_us) / 1000LL)
                                  : ACTUATOR_BTN_COOLDOWN_MS;

        if (since_on_ms < ACTUATOR_BTN_COOLDOWN_MS) {
            guard->suppressed_on_presses++;
            if (guard->suppressed_on_presses < ACTUATOR_BTN_PANIC_ON_PRESSES) {
                ESP_LOGI(TAG, "%s button ignored: post-ON bounce guard (%lld/%d ms, count=%u).",
                         label, (long long)since_on_ms, ACTUATOR_BTN_COOLDOWN_MS,
                         (unsigned)guard->suppressed_on_presses);
                return;
            }

            ESP_LOGW(TAG, "PANIC STOP [%s]: rapid multi-press while ON (%lld ms after ON) — forcing OFF + %ds lockout!",
                     label, (long long)since_on_ms, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
            force_off_fn();
            int64_t done_us = esp_timer_get_time();
            guard->last_on_toggle_us = 0;
            guard->lockout_until_us = done_us + ((int64_t)ACTUATOR_BTN_PANIC_LOCKOUT_MS * 1000LL);
            guard->suppressed_on_presses = 0;
            guard->panic_active = true;
            (void)alarm_mgr_trigger_feedback_beep(3, 100, 100);
            tft_show_panic_banner(label, ACTUATOR_BTN_PANIC_LOCKOUT_MS);
            (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "PANIC_STOP_TRIGGERED",
                                "Operator multi-press panic stop forced physical actuator OFF (5s re-energize lockout).",
                                component_id);
            return;
        }

        /* Normal ON -> OFF (after >= 2s or remote-started): stop immediately */
        toggle_fn();
        int64_t done_us = esp_timer_get_time();
        guard->last_on_toggle_us = 0;
        guard->lockout_until_us = done_us + ((int64_t)ACTUATOR_BTN_COOLDOWN_MS * 1000LL);
        guard->suppressed_on_presses = 0;
        guard->panic_active = false;
        (void)alarm_mgr_trigger_feedback_beep(1, 100, 50);
        tft_request_refresh();
        return;
    }

    /* Currently OFF */
    if (now_us < guard->lockout_until_us) {
        /* Repeated press while OFF inside lockout window -> PANIC SAFETY PROTOCOL:
         * Never turn back ON; force-assert OFF and slide lockout to 5s from this press. */
        bool first_panic = !guard->panic_active;
        guard->panic_active = true;
        guard->suppressed_on_presses = 0;
        force_off_fn();
        int64_t done_us = esp_timer_get_time();
        guard->lockout_until_us = done_us + ((int64_t)ACTUATOR_BTN_PANIC_LOCKOUT_MS * 1000LL);
        tft_show_panic_banner(label, ACTUATOR_BTN_PANIC_LOCKOUT_MS);
        if (first_panic) {
            (void)alarm_mgr_trigger_feedback_beep(3, 100, 100);
            ESP_LOGW(TAG, "PANIC STOP [%s]: repeated press during OFF lockout — ensuring OFF + %ds sliding lockout.",
                     label, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
            (void)event_mgr_log(LOG_LEVEL_WARNING, "SAFETY", "PANIC_STOP_TRIGGERED",
                                "Repeated physical button presses kept actuator forced OFF (5s sliding lockout).",
                                component_id);
        } else {
            (void)alarm_mgr_trigger_feedback_beep(1, 100, 50);
            ESP_LOGW(TAG, "PANIC STOP [%s]: additional mash — keeping OFF, lockout extended %ds.",
                     label, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
        }
        return;
    }

    /* Normal OFF -> ON (lockout expired) */
    guard->panic_active = false;
    guard->suppressed_on_presses = 0;
    toggle_fn();
    if (get_state_fn()) {
        guard->last_on_toggle_us = esp_timer_get_time();
        (void)alarm_mgr_trigger_feedback_beep(1, 100, 50);
        tft_request_refresh();
    } else {
        /* Blocked by safety interlock / E-Stop: double short warning beep */
        (void)alarm_mgr_trigger_feedback_beep(2, 100, 100);
    }
}

static void toggle_well_pump_manual(void)
{
    handle_actuator_button_press(&s_well_pump_guard, "WELL PUMP", "pump_well",
                                 well_pump_is_on_cb, well_pump_toggle_physical,
                                 well_pump_force_off_cb);
}

static void toggle_lighting_manual(void)
{
    handle_actuator_button_press(&s_lighting_guard, "LIGHTING", "gh_lighting",
                                 lighting_is_on_cb, lighting_toggle_raw_cb,
                                 lighting_force_off_cb);
}

static void process_panel_button_event(const panel_btn_event_t *evt)
{
    button_id_t btn = evt->btn;
    bool pressed = evt->pressed;
    uint32_t duration_ms = evt->duration_ms;

    /* SOFTAP-BTN: BUTTON_RESERVED (Button 4) handler — disabled when PIN_BTN_RESERVED < 0.
     * Kept for backward compat; the code is unreachable when PIN=-1 because
     * button_hal skips GPIO config for negative pins and never generates events. */
    if (btn == BUTTON_RESERVED) {
        if (PIN_BTN_RESERVED < 0) return;  /* Button 4 disabled — GPIO 41 damaged silicon; DHT22 on clean native GPIO 1 */
        if (!pressed) {
            int64_t now_us = esp_timer_get_time();
            if (duration_ms > BUTTON4_QUICK_PRESS_MAX_MS) {
                if (s_button4_action_timer) xTimerStop(s_button4_action_timer, 0);
                reset_button4_sequence();
                ESP_LOGI(TAG, "Button 4 ignored: press was %lu ms, not a quick press.", (unsigned long)duration_ms);
                return;
            }
            if (s_button4_window_start_us == 0 || now_us - s_button4_window_start_us > ((int64_t)BUTTON4_PRESS_WINDOW_MS * 1000LL)) {
                s_button4_window_start_us = now_us;
                s_button4_press_count = 1;
            } else {
                s_button4_press_count++;
            }
            ESP_LOGI(TAG, "Button 4 quick press %u/%u.", s_button4_press_count, BUTTON4_REQUIRED_PRESSES);
            if (s_button4_press_count >= BUTTON4_REQUIRED_PRESSES) {
                if (s_button4_action_timer) xTimerStop(s_button4_action_timer, 0);
                reset_button4_sequence();
                toggle_direct_local_mode();
            } else if (s_button4_action_timer) {
                xTimerStop(s_button4_action_timer, 0);
                xTimerStart(s_button4_action_timer, 0);
            }
        }
        return;
    }

    /* SOFTAP-BTN: BUTTON_MODE (GPIO 0) — dual-function via press duration.
     * Short press (< 500ms): TFT screen switch (existing behavior)
     * Long press (>= 3000ms): toggle SoftAP / Direct Local Mode
     * Medium press (500-3000ms): ignored (dead zone)
     *
     * This replaces the old Button 4 (GPIO 41) Network Change Mode trigger
     * which was disabled when GPIO 41 was reclaimed by DHT22.
     */
    if (btn == BUTTON_MODE) {
        if (evt->long_press) {
            handle_mode_long_press();
            return;
        }
        if (pressed) {
            /* Press leading edge: start long-press timer */
            s_mode_long_fired = false;
            if (s_softap_btn_timer) {
                xTimerStop(s_softap_btn_timer, 0);  /* cancel any pending */
                xTimerStart(s_softap_btn_timer, 0);
            }
        } else {
            /* Release trailing edge: stop timer, decide action */
            if (s_softap_btn_timer) xTimerStop(s_softap_btn_timer, 0);
            if (s_mode_long_fired) {
                /* Long-press already handled (E-Stop release or SoftAP toggle) — suppress TFT switch */
                s_mode_long_fired = false;
                ESP_LOGI(TAG, "MODE button released after 3s long-press.");
            } else {
                if (duration_ms < MODE_BTN_SHORT_PRESS_MAX) {
                    /* Short press: TFT screen switch (existing behavior) */
                    ESP_LOGI(TAG, "Button 1 short press (%lu ms): Switching TFT display screen...", (unsigned long)duration_ms);
                    tft_show_next_screen();
                } else {
                    /* Medium press: dead zone — prevents accidental long-press from medium-length TFT presses */
                    ESP_LOGI(TAG, "Button 1 medium press (%lu ms): Ignored (dead zone 500-3000ms).", (unsigned long)duration_ms);
                }
            }
        }
        return;
    }

    /* Other buttons: only trigger on press leading edge. */
    if (!pressed) return;

    switch (btn) {
        case BUTTON_MANUAL_A: /* Button 2: GPIO 39 */
            ESP_LOGI(TAG, "Button 2 pressed: Well Pump manual toggle (30-min limit, %dms cooldown, %ds panic lockout)...",
                     ACTUATOR_BTN_COOLDOWN_MS, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
            toggle_well_pump_manual();
            break;

        case BUTTON_LIGHTING: /* Lighting Button: GPIO 46 */
            ESP_LOGI(TAG, "Button Lighting pressed: GH Lighting manual toggle (%dms cooldown, %ds panic lockout)...",
                     ACTUATOR_BTN_COOLDOWN_MS, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
            toggle_lighting_manual();
            break;

        case BUTTON_MODE:
            /* Already handled above — this case is unreachable but kept for compiler completeness */
            break;

        case BUTTON_RESERVED:
            break;

        default:
            break;
    }
}

static void panel_btn_worker_task(void *pvParameters)
{
    (void)pvParameters;
    ESP_LOGI(TAG, "Panel button worker task started (Core 1, internal RAM stack).");
    panel_btn_event_t evt;
    while (1) {
        if (xQueueReceive(s_panel_btn_queue, &evt, portMAX_DELAY) == pdTRUE) {
            process_panel_button_event(&evt);
            UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
            ESP_LOGI(TAG, "MEM panel_btn_worker stack_hwm=%u B",
                     (unsigned)(hwm * sizeof(StackType_t)));
        }
    }
}

static void on_panel_button_event(button_id_t btn, bool pressed)
{
    panel_btn_event_t evt = {
        .btn = btn,
        .pressed = pressed,
        .long_press = false,
        .duration_ms = (!pressed) ? button_hal_get_last_press_duration_ms(btn) : 0,
    };

    if (s_panel_btn_queue) {
        if (xQueueSend(s_panel_btn_queue, &evt, 0) != pdTRUE) {
            ESP_LOGW(TAG, "Panel button queue full; dropped event (btn=%d, pressed=%d)", (int)btn, (int)pressed);
        }
    }
}

esp_err_t panel_button_mgr_init(void)
{
    ESP_LOGI(TAG, "Initializing Panel Button Manager...");

    if (!s_panel_btn_queue) {
        s_panel_btn_queue = xQueueCreate(PANEL_BTN_QUEUE_LEN, sizeof(panel_btn_event_t));
        if (!s_panel_btn_queue) {
            ESP_LOGE(TAG, "Failed to create panel button event queue");
            return ESP_ERR_NO_MEM;
        }
    }

    if (!s_panel_worker_handle) {
        /* STACK-SAFETY: Allocated in internal RAM (5120 B) to prevent PSRAM
         * cache-disable crashes during NVS/SPIFFS writes (well_pump_logger,
         * safety_monitor_request_recovery, and SoftAP toggle). */
        if (xTaskCreatePinnedToCore(
                panel_btn_worker_task,
                "panel_btn_worker",
                5120,
                NULL,
                5,
                &s_panel_worker_handle,
                1 /* Pin to Core 1 */
            ) != pdPASS) {
            s_panel_worker_handle = NULL;
            ESP_LOGE(TAG, "Failed to create panel button worker task");
            return ESP_ERR_NO_MEM;
        }
    }

    s_button4_action_timer = xTimerCreate(
        "btn4_action",
        pdMS_TO_TICKS(BUTTON4_PRESS_WINDOW_MS),
        pdFALSE,
        NULL,
        button4_action_timer_callback
    );
    if (!s_button4_action_timer) {
        ESP_LOGE(TAG, "Failed to create Button 4 multi-click action timer");
        return ESP_ERR_NO_MEM;
    }

    /* SOFTAP-BTN: Create one-shot timer for MODE button long-press detection.
     * When MODE (GPIO 0) is held for 3 seconds, this timer fires and toggles
     * SoftAP / Direct Local Mode. Timer is started on press-down, stopped on
     * release. Uses existing FreeRTOS timer infrastructure (same as well_pump_timer). */
    s_softap_btn_timer = xTimerCreate(
        "softap_btn",
        pdMS_TO_TICKS(MODE_BTN_SOFTAP_HOLD_MS),
        pdFALSE,  /* One-shot */
        NULL,
        softap_btn_timer_callback
    );
    if (!s_softap_btn_timer) {
        ESP_LOGE(TAG, "Failed to create SoftAP button long-press timer");
        return ESP_ERR_NO_MEM;
    }

    /* 2. Register callback with button_hal (starts polling daemon on Core 1) */
    esp_err_t err = button_hal_init(on_panel_button_event);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize button_hal: %s", esp_err_to_name(err));
        return err;
    }

    ESP_LOGI(TAG, "  Button 1 (GPIO 0 / BOOT): short press = TFT switch, long press 3s = Release E-Stop (if latched) or SoftAP toggle (normal)");
    ESP_LOGI(TAG, "  Button 2 (GPIO %d): manual Well Pump toggle (30-min limit, %dms cooldown, %ds panic stop lockout)",
             PIN_BTN_MANUAL_A, ACTUATOR_BTN_COOLDOWN_MS, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);
    ESP_LOGI(TAG, "  Button Lighting (GPIO %d): manual Greenhouse Lighting toggle (%dms cooldown, %ds panic stop lockout)",
             PIN_BTN_LIGHTING, ACTUATOR_BTN_COOLDOWN_MS, ACTUATOR_BTN_PANIC_LOCKOUT_MS / 1000);

    if (PIN_BTN_RESERVED >= 0) {
        ESP_LOGI(TAG, "  Button 4 (GPIO %d): 2x force router connect, 3x toggle Direct Local Mode", PIN_BTN_RESERVED);
    } else {
        ESP_LOGI(TAG, "  Button 4: Disabled (GPIO 41 abandoned; DHT22 on clean GPIO 1). SoftAP via Button 1 long-press or /setup web UI.");
    }

    return ESP_OK;
}

bool panel_button_is_well_pump_manual_active(void)
{
    well_pump_status_t st;
    if (well_pump_get_status(&st) == ESP_OK) {
        return st.is_manual_session_active && st.on;
    }
    return false;
}

uint32_t panel_button_get_well_pump_remaining_sec(void)
{
    well_pump_status_t st;
    if (well_pump_get_status(&st) == ESP_OK) {
        return st.remaining_sec;
    }
    return 0;
}
