#include "hal/button_hal.h"
#include "config/pin_config.h"
#include "driver/gpio.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "BUTTON_HAL";

typedef struct {
  gpio_num_t gpio;
  bool current_state;
  bool last_raw_state;
  uint32_t stable_count;
  TickType_t pressed_since;
  uint32_t last_press_duration_ms;
} button_state_t;

static button_state_t s_buttons[BUTTON_MAX_COUNT] = {
    [BUTTON_MODE] = {.gpio = PIN_BTN_MODE,
                     .current_state = false,
                     .last_raw_state = false,
                     .stable_count = 0},
    [BUTTON_MANUAL_A] = {.gpio = PIN_BTN_MANUAL_A,
                         .current_state = false,
                         .last_raw_state = false,
                         .stable_count = 0},
    [BUTTON_LIGHTING] = {.gpio = PIN_BTN_LIGHTING,
                         .current_state = false,
                         .last_raw_state = false,
                         .stable_count = 0},
    [BUTTON_RESERVED] = {.gpio = PIN_BTN_RESERVED,
                         .current_state = false,
                         .last_raw_state = false,
                         .stable_count = 0},
};

static button_event_cb_t s_callback = NULL;
static bool s_task_started = false;

static void button_poll_task(void *pvParameters) {
  ESP_LOGI(TAG, "Button polling task active on Core %d (20ms interval).",
           xPortGetCoreID());
  uint32_t cycle = 0;
  while (1) {
    button_hal_poll();
    vTaskDelay(pdMS_TO_TICKS(20));

    /* HEAP-AUDIT: report stack high-water mark + internal heap watermarks every
     * ~60s (3000 * 20ms) */
    if (++cycle % 3000 == 0) {
      UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
      unsigned hwm_bytes = (unsigned)(hwm * sizeof(StackType_t));
      if (hwm_bytes < 256) {
        ESP_LOGW(
            TAG,
            "MEM btn_poll_task stack_hwm LOW=%u B free_int=%u largest=%u min_free=%u",
            hwm_bytes,
            (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL));
      } else {
        ESP_LOGI(
            TAG,
            "MEM btn_poll_task stack_hwm=%u B free_int=%u largest=%u min_free=%u",
            hwm_bytes,
            (unsigned)heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL),
            (unsigned)heap_caps_get_minimum_free_size(MALLOC_CAP_INTERNAL));
      }
    }
  }
}

esp_err_t button_hal_init(button_event_cb_t cb) {
  s_callback = cb;

  uint64_t mask = 0;
#if PIN_BTN_MODE >= 0
  mask |= (1ULL << PIN_BTN_MODE);
#endif
#if PIN_BTN_MANUAL_A >= 0
  mask |= (1ULL << PIN_BTN_MANUAL_A);
#endif
#if PIN_BTN_LIGHTING >= 0
  mask |= (1ULL << PIN_BTN_LIGHTING);
#endif
#if PIN_BTN_RESERVED >= 0
  mask |= (1ULL << PIN_BTN_RESERVED);
#endif

  if (mask != 0) {
    /* Reset button pins first so JTAG/strapping defaults (e.g. GPIO 39 MTCK,
     * GPIO 46) cleanly hand over IO_MUX ownership to GPIO input with pull-up. */
    for (int i = 0; i < BUTTON_MAX_COUNT; ++i) {
      if (s_buttons[i].gpio >= 0) {
        gpio_reset_pin(s_buttons[i].gpio);
      }
    }
    gpio_config_t btn_conf = {.mode = GPIO_MODE_INPUT,
                              .pull_up_en = GPIO_PULLUP_ENABLE,
                              .pull_down_en = GPIO_PULLDOWN_DISABLE,
                              .intr_type = GPIO_INTR_DISABLE,
                              .pin_bit_mask = mask};
    esp_err_t err = gpio_config(&btn_conf);
    if (err != ESP_OK)
      return err;

    /* Seed initial raw state from actual pin level to avoid boot-time edge glitch */
    for (int i = 0; i < BUTTON_MAX_COUNT; ++i) {
      if (s_buttons[i].gpio >= 0) {
        bool raw = (gpio_get_level(s_buttons[i].gpio) == 0);
        s_buttons[i].current_state = raw;
        s_buttons[i].last_raw_state = raw;
        s_buttons[i].stable_count = 0;
      }
    }
  }

  ESP_LOGI(TAG,
           "Hardware buttons initialized (Mode: %d, Manual: %d, Lighting: %d, "
           "Reserved: %d)",
           PIN_BTN_MODE, PIN_BTN_MANUAL_A, PIN_BTN_LIGHTING, PIN_BTN_RESERVED);

  if (!s_task_started) {
    BaseType_t r = xTaskCreatePinnedToCore(
        button_poll_task, "btn_poll_task", 3072, NULL, 5, NULL,
        1 /* Pin to Core 1 (Control/Safety Core) */
    );
    if (r == pdPASS) {
      s_task_started = true;
    } else {
      ESP_LOGE(TAG, "Failed to create button_poll_task");
    }
  }
  return ESP_OK;
}

void button_hal_poll(void) {
  for (int i = 0; i < BUTTON_MAX_COUNT; ++i) {
    if (s_buttons[i].gpio < 0)
      continue;
    bool raw_level = (gpio_get_level(s_buttons[i].gpio) == 0); /* 0 = Pressed */

    if (raw_level == s_buttons[i].last_raw_state) {
      s_buttons[i].stable_count++;
      if (s_buttons[i].stable_count >= 3) { /* ~60ms stable (4 x 20ms samples) — fast response, rejects EMI glitches */
        if (s_buttons[i].current_state != raw_level) {
          s_buttons[i].current_state = raw_level;
          if (raw_level) {
            s_buttons[i].pressed_since = xTaskGetTickCount();
          } else if (s_buttons[i].pressed_since != 0) {
            s_buttons[i].last_press_duration_ms = (uint32_t)pdTICKS_TO_MS(
                xTaskGetTickCount() - s_buttons[i].pressed_since);
            s_buttons[i].pressed_since = 0;
          }
          ESP_LOGI(TAG, "Button %d event: %s", i,
                   raw_level ? "PRESSED" : "RELEASED");
          if (s_callback) {
            s_callback((button_id_t)i, raw_level);
          }
          UBaseType_t hwm = uxTaskGetStackHighWaterMark(NULL);
          ESP_LOGI(TAG, "MEM btn_poll_task stack_hwm=%u B",
                   (unsigned)(hwm * sizeof(StackType_t)));
        }
      }
    } else {
      s_buttons[i].last_raw_state = raw_level;
      s_buttons[i].stable_count = 0;
    }
  }
}

bool button_hal_is_pressed(button_id_t btn) {
  if (btn >= BUTTON_MAX_COUNT)
    return false;
  return s_buttons[btn].current_state;
}

uint32_t button_hal_get_last_press_duration_ms(button_id_t btn) {
  if (btn >= BUTTON_MAX_COUNT)
    return 0;
  return s_buttons[btn].last_press_duration_ms;
}
