#include "hal/tft_hal.h"
#include "config/pin_config.h"
#include "config/system_config.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_attr.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "hal/actuator_hal.h"
#include "hal/hardware_registry.h"
#include "hal/microsd_hal.h"
#include "hal/pcf8574.h"
#include "hal/rtc_ds3231.h"
#include "hal/sensor_hal.h"
#include "network/network_mgr.h"
#include "services/fertigation_mgr.h"
#include "services/safety_monitor.h"
#include "services/scheduler.h"
#include "services/telemetry_mgr.h"
#include "services/transfer_mgr.h"
#include "storage/storage_mgr.h"
#include "utils/psram_task.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static const char *TAG = "TFT_HAL";

static spi_device_handle_t s_spi_dev = NULL;
static bool s_tft_available = false;
static tft_screen_id_t s_current_screen = TFT_SCREEN_HOME;
static TaskHandle_t s_tft_task_handle = NULL;
static bool s_need_full_redraw = false;
static volatile int64_t s_panic_banner_until_us = 0;
static volatile bool s_panic_banner_redraw = false;
static bool s_panic_banner_active = false;
static char s_panic_banner_label[20] = {0};
static volatile int64_t s_status_banner_until_us = 0;
static volatile bool s_status_banner_redraw = false;
static bool s_status_banner_active = false;
static volatile bool s_status_banner_is_error = false;
static char s_status_banner_header[18] = {0};
static char s_status_banner_line1[20] = {0};
static char s_status_banner_line2[20] = {0};
static volatile bool s_tft_pause_requested = false;
static volatile int s_tft_pause_depth = 0;
static volatile tft_state_t s_tft_state = TFT_STATE_UNINITIALIZED;
static volatile bool s_tft_first_frame_done = false;
static SemaphoreHandle_t s_tft_render_mutex = NULL;
static SemaphoreHandle_t s_tft_pause_ctrl_mutex = NULL;

/* Custom 7x7 High-Density Vector Icons */
static const uint8_t s_icon_leaf[7] = {0x1C, 0x3E, 0x7E, 0x7C,
                                       0x38, 0x10, 0x30};
static const uint8_t s_icon_wifi[7] = {0x3C, 0x42, 0x99, 0x24,
                                       0x00, 0x18, 0x18};
static const uint8_t s_icon_thermo[7] = {0x10, 0x28, 0x28, 0x28,
                                         0x7C, 0x7C, 0x38};
static const uint8_t s_icon_drop[7] = {0x10, 0x38, 0x7C, 0x7C,
                                       0xFE, 0x7C, 0x38};
static const uint8_t s_icon_sun[7] = {0x28, 0x82, 0x38, 0xBA, 0x38, 0x82, 0x28};
static const uint8_t s_icon_wave[7] = {0x00, 0x66, 0x99, 0x00,
                                       0x66, 0x99, 0x00};
static const uint8_t s_icon_pump[7] = {0x78, 0x30, 0xFE, 0xC6,
                                       0x10, 0x38, 0x10};
static const uint8_t s_icon_faucet[7] = {0x1C, 0x14, 0x7C, 0x70,
                                         0x70, 0x00, 0x20};
static const uint8_t s_icon_flask[7] = {0x38, 0x10, 0x28, 0x44,
                                        0xFE, 0xDE, 0xFE};
static const uint8_t s_icon_dosa[7] = {0x38, 0x10, 0x7C, 0x54,
                                       0x7C, 0x44, 0x7C};
static const uint8_t s_icon_dosb[7] = {0x38, 0x10, 0x7C, 0x64,
                                       0x7C, 0x64, 0x7C};
static const uint8_t s_icon_calendar[7] = {0xAA, 0xFE, 0x82, 0xAA,
                                           0x82, 0xAA, 0xFE};
static const uint8_t s_icon_fan[7] = {0x60, 0x6C, 0x18, 0x38, 0x30, 0x6C, 0x0C};
static const uint8_t s_icon_play[7] = {0x80, 0xC0, 0xE0, 0xF0,
                                       0xE0, 0xC0, 0x80};
static const uint8_t s_icon_clock[7] = {0x38, 0x44, 0x54, 0x54,
                                        0x4C, 0x44, 0x38};
static const uint8_t s_icon_signal[7] = {0x02, 0x06, 0x0E, 0x1E,
                                         0x3E, 0x7E, 0xFE};
static const uint8_t s_icon_sprout[7] = {0x10, 0x38, 0x54, 0x10,
                                         0x10, 0x10, 0x10};

/* Standard 5x7 ASCII Font (ASCII 0x20 ' ' to 0x7E '~') */
static const uint8_t s_font5x7[][5] = {
    {0x00, 0x00, 0x00, 0x00, 0x00}, // Space
    {0x00, 0x00, 0x5F, 0x00, 0x00}, // !
    {0x00, 0x07, 0x00, 0x07, 0x00}, // "
    {0x14, 0x7F, 0x14, 0x7F, 0x14}, // #
    {0x24, 0x2A, 0x7F, 0x2A, 0x12}, // $
    {0x23, 0x13, 0x08, 0x64, 0x62}, // %
    {0x36, 0x49, 0x55, 0x22, 0x50}, // &
    {0x00, 0x05, 0x03, 0x00, 0x00}, // '
    {0x00, 0x1C, 0x22, 0x41, 0x00}, // (
    {0x00, 0x41, 0x22, 0x1C, 0x00}, // )
    {0x14, 0x08, 0x3E, 0x08, 0x14}, // *
    {0x08, 0x08, 0x3E, 0x08, 0x08}, // +
    {0x00, 0x50, 0x30, 0x00, 0x00}, // ,
    {0x08, 0x08, 0x08, 0x08, 0x08}, // -
    {0x00, 0x60, 0x60, 0x00, 0x00}, // .
    {0x20, 0x10, 0x08, 0x04, 0x02}, // /
    {0x3E, 0x51, 0x49, 0x45, 0x3E}, // 0
    {0x00, 0x42, 0x7F, 0x40, 0x00}, // 1
    {0x42, 0x61, 0x51, 0x49, 0x46}, // 2
    {0x21, 0x41, 0x45, 0x4B, 0x31}, // 3
    {0x18, 0x14, 0x12, 0x7F, 0x10}, // 4
    {0x27, 0x45, 0x45, 0x45, 0x39}, // 5
    {0x3C, 0x4A, 0x49, 0x49, 0x30}, // 6
    {0x01, 0x71, 0x09, 0x05, 0x03}, // 7
    {0x36, 0x49, 0x49, 0x49, 0x36}, // 8
    {0x06, 0x49, 0x49, 0x29, 0x1E}, // 9
    {0x00, 0x36, 0x36, 0x00, 0x00}, // :
    {0x00, 0x56, 0x36, 0x00, 0x00}, // ;
    {0x08, 0x14, 0x22, 0x41, 0x00}, // <
    {0x14, 0x14, 0x14, 0x14, 0x14}, // =
    {0x00, 0x41, 0x22, 0x14, 0x08}, // >
    {0x02, 0x01, 0x51, 0x09, 0x06}, // ?
    {0x32, 0x49, 0x79, 0x41, 0x3E}, // @
    {0x7E, 0x11, 0x11, 0x11, 0x7E}, // A
    {0x7F, 0x49, 0x49, 0x49, 0x36}, // B
    {0x3E, 0x41, 0x41, 0x41, 0x22}, // C
    {0x7F, 0x41, 0x41, 0x22, 0x1C}, // D
    {0x7F, 0x49, 0x49, 0x49, 0x41}, // E
    {0x7F, 0x09, 0x09, 0x09, 0x01}, // F
    {0x3E, 0x41, 0x49, 0x49, 0x7A}, // G
    {0x7F, 0x08, 0x08, 0x08, 0x7F}, // H
    {0x00, 0x41, 0x7F, 0x41, 0x00}, // I
    {0x20, 0x40, 0x41, 0x3F, 0x01}, // J
    {0x7F, 0x08, 0x14, 0x22, 0x41}, // K
    {0x7F, 0x40, 0x40, 0x40, 0x40}, // L
    {0x7F, 0x02, 0x0C, 0x02, 0x7F}, // M
    {0x7F, 0x04, 0x08, 0x10, 0x7F}, // N
    {0x3E, 0x41, 0x41, 0x41, 0x3E}, // O
    {0x7F, 0x09, 0x09, 0x09, 0x06}, // P
    {0x3E, 0x41, 0x51, 0x21, 0x5E}, // Q
    {0x7F, 0x09, 0x19, 0x29, 0x46}, // R
    {0x46, 0x49, 0x49, 0x49, 0x31}, // S
    {0x01, 0x01, 0x7F, 0x01, 0x01}, // T
    {0x3F, 0x40, 0x40, 0x40, 0x3F}, // U
    {0x1F, 0x20, 0x40, 0x20, 0x1F}, // V
    {0x3F, 0x40, 0x38, 0x40, 0x3F}, // W
    {0x63, 0x14, 0x08, 0x14, 0x63}, // X
    {0x07, 0x08, 0x70, 0x08, 0x07}, // Y
    {0x61, 0x51, 0x49, 0x45, 0x43}, // Z
    {0x00, 0x7F, 0x41, 0x41, 0x00}, // [
    {0x02, 0x04, 0x08, 0x10, 0x20}, // '\'
    {0x00, 0x41, 0x41, 0x7F, 0x00}, // ]
    {0x04, 0x02, 0x01, 0x02, 0x04}, // ^
    {0x40, 0x40, 0x40, 0x40, 0x40}, // _
    {0x00, 0x01, 0x02, 0x04, 0x00}, // `
    {0x20, 0x54, 0x54, 0x54, 0x78}, // a
    {0x7F, 0x48, 0x44, 0x44, 0x38}, // b
    {0x38, 0x44, 0x44, 0x44, 0x20}, // c
    {0x38, 0x44, 0x44, 0x48, 0x7F}, // d
    {0x38, 0x54, 0x54, 0x54, 0x18}, // e
    {0x08, 0x7E, 0x09, 0x01, 0x02}, // f
    {0x0C, 0x52, 0x52, 0x52, 0x3E}, // g
    {0x7F, 0x08, 0x04, 0x04, 0x78}, // h
    {0x00, 0x44, 0x7D, 0x40, 0x00}, // i
    {0x20, 0x40, 0x44, 0x3D, 0x00}, // j
    {0x7F, 0x10, 0x28, 0x44, 0x00}, // k
    {0x00, 0x41, 0x7F, 0x40, 0x00}, // l
    {0x7C, 0x04, 0x18, 0x04, 0x78}, // m
    {0x7C, 0x08, 0x04, 0x04, 0x78}, // n
    {0x38, 0x44, 0x44, 0x44, 0x38}, // o
    {0x7C, 0x14, 0x14, 0x14, 0x08}, // p
    {0x08, 0x14, 0x14, 0x18, 0x7C}, // q
    {0x7C, 0x08, 0x04, 0x04, 0x08}, // r
    {0x48, 0x54, 0x54, 0x54, 0x20}, // s
    {0x04, 0x3F, 0x44, 0x40, 0x20}, // t
    {0x3C, 0x40, 0x40, 0x20, 0x7C}, // u
    {0x1C, 0x20, 0x40, 0x20, 0x1C}, // v
    {0x3C, 0x40, 0x30, 0x40, 0x3C}, // w
    {0x44, 0x28, 0x10, 0x28, 0x44}, // x
    {0x0C, 0x50, 0x50, 0x50, 0x3C}, // y
    {0x44, 0x64, 0x54, 0x4C, 0x44}, // z
    {0x00, 0x08, 0x36, 0x41, 0x00}, // {
    {0x00, 0x00, 0x7F, 0x00, 0x00}, // |
    {0x00, 0x41, 0x36, 0x08, 0x00}, // }
    {0x08, 0x08, 0x2A, 0x1C, 0x08}, // ~
};

/* Internal-SRAM SPI transaction descriptor (never on tft_screen_task's PSRAM
 * stack). Callers of tft_write_cmd / tft_write_data are serialized by
 * s_tft_render_mutex. */
static spi_transaction_t s_tft_trans;

static esp_err_t tft_write_cmd(uint8_t cmd) {
  if (!s_spi_dev)
    return ESP_ERR_INVALID_STATE;
  gpio_set_level(PIN_TFT_DC, 0); // Command mode
  memset(&s_tft_trans, 0, sizeof(s_tft_trans));
  s_tft_trans.flags = SPI_TRANS_USE_TXDATA;
  s_tft_trans.length = 8;
  s_tft_trans.tx_data[0] = cmd;
  return spi_device_polling_transmit(s_spi_dev, &s_tft_trans);
}

/* Stage 4: Internal SRAM DMA-capable TX buffer (8 rows x 128 px x 2B = 2048
 * bytes). Fits within SPI2_HOST max_transfer_sz (4096 B) and cuts full-screen
 * clear from 640 transactions down to 20 bounded DMA transfers. */
#define TFT_DMA_BATCH_BYTES (128 * 8 * 2)
DMA_ATTR static uint8_t s_tft_dma_buf[TFT_DMA_BATCH_BYTES];

static esp_err_t tft_write_data(const uint8_t *data, size_t len) {
  if (!s_spi_dev || !data || len == 0)
    return ESP_ERR_INVALID_STATE;
  gpio_set_level(PIN_TFT_DC, 1); // Data mode
  if (len <= 4) {
    memset(&s_tft_trans, 0, sizeof(s_tft_trans));
    s_tft_trans.flags = SPI_TRANS_USE_TXDATA;
    s_tft_trans.length = len * 8;
    memcpy(s_tft_trans.tx_data, data, len);
    return spi_device_polling_transmit(s_spi_dev, &s_tft_trans);
  }
  while (len > 0) {
    size_t chunk = (len > sizeof(s_tft_dma_buf)) ? sizeof(s_tft_dma_buf) : len;
    if (data != s_tft_dma_buf) {
      memcpy(s_tft_dma_buf, data, chunk);
    }
    memset(&s_tft_trans, 0, sizeof(s_tft_trans));
    s_tft_trans.length = chunk * 8;
    s_tft_trans.tx_buffer = s_tft_dma_buf;
    esp_err_t ret = spi_device_polling_transmit(s_spi_dev, &s_tft_trans);
    if (ret != ESP_OK)
      return ret;
    if (data != s_tft_dma_buf) {
      data += chunk;
    }
    len -= chunk;
  }
  return ESP_OK;
}

static esp_err_t tft_write_data_byte(uint8_t val) {
  return tft_write_data(&val, 1);
}

static void tft_set_addr_window(uint16_t x0, uint16_t y0, uint16_t x1,
                                uint16_t y1) {
  if (x0 >= TFT_WIDTH_PX)
    x0 = TFT_WIDTH_PX - 1;
  if (x1 >= TFT_WIDTH_PX)
    x1 = TFT_WIDTH_PX - 1;
  if (y0 >= TFT_HEIGHT_PX)
    y0 = TFT_HEIGHT_PX - 1;
  if (y1 >= TFT_HEIGHT_PX)
    y1 = TFT_HEIGHT_PX - 1;

  uint8_t data[4];

  // Column Address Set
  tft_write_cmd(0x2A);
  data[0] = (x0 >> 8) & 0xFF;
  data[1] = x0 & 0xFF;
  data[2] = (x1 >> 8) & 0xFF;
  data[3] = x1 & 0xFF;
  tft_write_data(data, 4);

  // Row Address Set
  tft_write_cmd(0x2B);
  data[0] = (y0 >> 8) & 0xFF;
  data[1] = y0 & 0xFF;
  data[2] = (y1 >> 8) & 0xFF;
  data[3] = y1 & 0xFF;
  tft_write_data(data, 4);

  // Memory Write
  tft_write_cmd(0x2C);
}

bool tft_hal_is_available(void) { return s_tft_available; }

void tft_fill_rect(uint16_t x, uint16_t y, uint16_t w, uint16_t h,
                   uint16_t color) {
  if (!s_tft_available || w == 0 || h == 0)
    return;
  if (x >= TFT_WIDTH_PX || y >= TFT_HEIGHT_PX)
    return;

  if (x + w > TFT_WIDTH_PX)
    w = TFT_WIDTH_PX - x;
  if (y + h > TFT_HEIGHT_PX)
    h = TFT_HEIGHT_PX - y;

  tft_set_addr_window(x, y, x + w - 1, y + h - 1);

  uint8_t color_high = (color >> 8) & 0xFF;
  uint8_t color_low = color & 0xFF;

  size_t total_pixels = (size_t)w * h;
  size_t max_batch_pixels = sizeof(s_tft_dma_buf) / 2;
  size_t fill_pixels =
      (total_pixels > max_batch_pixels) ? max_batch_pixels : total_pixels;
  for (size_t i = 0; i < fill_pixels; i++) {
    s_tft_dma_buf[i * 2] = color_high;
    s_tft_dma_buf[i * 2 + 1] = color_low;
  }

  while (total_pixels > 0) {
    size_t batch =
        (total_pixels > max_batch_pixels) ? max_batch_pixels : total_pixels;
    tft_write_data(s_tft_dma_buf, batch * 2);
    total_pixels -= batch;
  }
}

void tft_fill_screen(uint16_t color) {
  tft_fill_rect(0, 0, TFT_WIDTH_PX, TFT_HEIGHT_PX, color);
}

void tft_draw_rect(uint16_t x, uint16_t y, uint16_t w, uint16_t h,
                   uint16_t color) {
  if (!s_tft_available || w == 0 || h == 0)
    return;
  tft_fill_rect(x, y, w, 1, color);
  tft_fill_rect(x, y + h - 1, w, 1, color);
  tft_fill_rect(x, y, 1, h, color);
  tft_fill_rect(x + w - 1, y, 1, h, color);
}

static void tft_draw_char(uint16_t x, uint16_t y, char c, uint16_t color,
                          uint16_t bg, uint8_t size) {
  if (c < 0x20 || c > 0x7E)
    c = '?';
  const uint8_t *bitmap = s_font5x7[c - 0x20];

  if (size == 1) {
    if (x + 6 > TFT_WIDTH_PX || y + 8 > TFT_HEIGHT_PX)
      return;
    tft_set_addr_window(x, y, x + 5, y + 7);
    WORD_ALIGNED_ATTR static uint8_t char_bytes[6 * 8 * 2];
    for (uint8_t row = 0; row < 8; row++) {
      for (uint8_t col = 0; col < 5; col++) {
        uint8_t line = bitmap[col];
        bool bit = (row < 7) ? ((line & (1 << row)) != 0) : false;
        uint16_t pcolor = bit ? color : bg;
        char_bytes[(row * 6 + col) * 2] = (pcolor >> 8) & 0xFF;
        char_bytes[(row * 6 + col) * 2 + 1] = pcolor & 0xFF;
      }
      char_bytes[(row * 6 + 5) * 2] = (bg >> 8) & 0xFF;
      char_bytes[(row * 6 + 5) * 2 + 1] = bg & 0xFF;
    }
    tft_write_data(char_bytes, sizeof(char_bytes));
    return;
  }

  for (uint8_t col = 0; col < 5; col++) {
    uint8_t line = bitmap[col];
    for (uint8_t row = 0; row < 7; row++) {
      uint16_t pixel_color = (line & (1 << row)) ? color : bg;
      tft_fill_rect(x + (col * size), y + (row * size), size, size,
                    pixel_color);
    }
  }
  tft_fill_rect(x + (5 * size), y, size, 7 * size, bg);
}

void tft_draw_string(uint16_t x, uint16_t y, const char *str, uint16_t color,
                     uint16_t bg, uint8_t size) {
  if (!s_tft_available || !str)
    return;

  uint16_t cur_x = x;
  uint16_t cur_y = y;
  uint8_t char_width = 6 * size;
  uint8_t char_height = 8 * size;

  while (*str) {
    if (*str == '\n') {
      cur_x = x;
      cur_y += char_height;
    } else {
      if (cur_x + char_width <= TFT_WIDTH_PX &&
          cur_y + char_height <= TFT_HEIGHT_PX) {
        tft_draw_char(cur_x, cur_y, *str, color, bg, size);
      }
      cur_x += char_width;
    }
    str++;
  }
}

void tft_draw_line(int16_t x0, int16_t y0, int16_t x1, int16_t y1,
                   uint16_t color) {
  if (!s_tft_available)
    return;
  int16_t dx = abs(x1 - x0);
  int16_t dy = -abs(y1 - y0);
  int16_t sx = (x0 < x1) ? 1 : -1;
  int16_t sy = (y0 < y1) ? 1 : -1;
  int16_t err = dx + dy;

  while (1) {
    if (x0 >= 0 && x0 < TFT_WIDTH_PX && y0 >= 0 && y0 < TFT_HEIGHT_PX) {
      tft_fill_rect(x0, y0, 1, 1, color);
    }
    if (x0 == x1 && y0 == y1)
      break;
    int16_t e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x0 += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y0 += sy;
    }
  }
}

void tft_draw_bitmap(uint16_t x, uint16_t y, const uint8_t *bitmap, uint8_t w,
                     uint8_t h, uint16_t color, uint16_t bg) {
  if (!s_tft_available || !bitmap || w == 0 || h == 0)
    return;
  if (x + w > TFT_WIDTH_PX || y + h > TFT_HEIGHT_PX)
    return;

  if (w <= 8 && h <= 8 && bg != TFT_COLOR_TRANSPARENT) {
    tft_set_addr_window(x, y, x + w - 1, y + h - 1);
    WORD_ALIGNED_ATTR static uint8_t icon_bytes[64 * 2];
    for (uint8_t r = 0; r < h; r++) {
      uint8_t line = bitmap[r];
      for (uint8_t c = 0; c < w; c++) {
        bool on = (line & (1 << (7 - c))) != 0;
        uint16_t pcolor = on ? color : bg;
        icon_bytes[(r * w + c) * 2] = (pcolor >> 8) & 0xFF;
        icon_bytes[(r * w + c) * 2 + 1] = pcolor & 0xFF;
      }
    }
    tft_write_data(icon_bytes, w * h * 2);
    return;
  }

  for (uint8_t r = 0; r < h; r++) {
    uint8_t line = bitmap[r];
    for (uint8_t c = 0; c < w; c++) {
      bool on = (line & (1 << (7 - c))) != 0;
      if (on) {
        tft_fill_rect(x + c, y + r, 1, 1, color);
      } else if (bg != TFT_COLOR_TRANSPARENT) {
        tft_fill_rect(x + c, y + r, 1, 1, bg);
      }
    }
  }
}

static void get_complex_gh_ids(char *out_str, size_t out_len) {
  const system_storage_state_t *st = storage_mgr_get_state();
  char c_code[8] = "C01";
  if (st && st->complex_id[0]) {
    if (strncmp(st->complex_id, "complex-", 8) == 0) {
      snprintf(c_code, sizeof(c_code), "C%.3s", st->complex_id + 8);
    } else {
      snprintf(c_code, sizeof(c_code), "%.4s", st->complex_id);
    }
  }

  /* Count distinct assigned greenhouse IDs in registry (pure ASCII, <= 8 chars
   * total so header label at X=2..49 never collides with STA badge at X=52). */
  char seen[4][32];
  size_t gh_count = 0;
  size_t count = hardware_registry_get_count();
  for (size_t i = 0; i < count && gh_count < 4; i++) {
    hw_component_info_t info;
    if (hardware_registry_get_by_index(i, &info) == ESP_OK &&
        info.assignment.gh_id[0]) {
      bool dup = false;
      for (size_t j = 0; j < gh_count; j++) {
        if (strcmp(seen[j], info.assignment.gh_id) == 0) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        strlcpy(seen[gh_count], info.assignment.gh_id, sizeof(seen[0]));
        gh_count++;
      }
    }
  }
  if (gh_count == 0) {
    snprintf(out_str, out_len, "%.4s|--", c_code);
  } else {
    snprintf(out_str, out_len, "%.4s|%uGH", c_code, (unsigned)gh_count);
  }
}

static int s_prev_net_state = -1;
static int s_prev_header_mday = -1;
static EXT_RAM_BSS_ATTR schedule_entry_t s_sched_entries[16];
static int s_prev_timeline_marker_x = -1;
static int s_prev_marker_min = -1;

static void tft_draw_mini_wave(uint16_t x, uint16_t y, uint16_t w,
                               uint16_t color) {
  static const int8_t wave_offsets[24] = {0,  1,  2,  2,  1, 0, -1, -2,
                                          -2, -1, 0,  1,  2, 2, 1,  0,
                                          -1, -2, -2, -1, 0, 1, 2,  2};
  int prev_x = -1, prev_y = -1;
  for (uint16_t i = 0; i < w && i < 24; i++) {
    int px = x + i;
    int py = y + wave_offsets[i];
    if (prev_x >= 0) {
      tft_draw_line(prev_x, prev_y, px, py, color);
    }
    prev_x = px;
    prev_y = py;
  }
}

/* =========================================================================
 * SCREEN 1 (GAMBAR 1): OVERVIEW & LINGKUNGAN (HOME SCREEN UTAMA)
 * ========================================================================= */

static void draw_screen1_header(const struct tm *ti, bool full) {
  if (full) {
    tft_fill_rect(0, 0, TFT_WIDTH_PX, 2, TFT_COLOR_GREEN);
    tft_draw_bitmap(2, 3, s_icon_leaf, 7, 7, TFT_COLOR_GREEN, TFT_COLOR_BLACK);
    tft_draw_string(11, 3, "AGRO", TFT_COLOR_GREEN, TFT_COLOR_BLACK, 1);
    char cgh[16];
    get_complex_gh_ids(cgh, sizeof(cgh));
    /* Max 8 chars (X=2..49) so STA badge at X=52..69 never overlaps. */
    char cgh_fit[10];
    snprintf(cgh_fit, sizeof(cgh_fit), "%-8.8s", cgh);
    tft_draw_string(2, 13, cgh_fit, TFT_COLOR_WHITE, TFT_COLOR_BLACK, 1);
    tft_draw_bitmap(52, 3, s_icon_wifi, 7, 7, TFT_COLOR_CYAN, TFT_COLOR_BLACK);
    tft_fill_rect(61, 4, 3, 3,
                  network_mgr_is_connected() ? TFT_COLOR_GREEN
                                             : TFT_COLOR_ORANGE);
    tft_fill_rect(0, 22, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
    s_prev_net_state = -1;
    s_prev_header_mday = -1;
  }

  int cur_net =
      network_mgr_is_connected() ? 2 : (network_mgr_is_setup_active() ? 1 : 0);
  if (full || cur_net != s_prev_net_state) {
    s_prev_net_state = cur_net;
    tft_fill_rect(61, 4, 3, 3,
                  cur_net == 2
                      ? TFT_COLOR_GREEN
                      : (cur_net == 1 ? TFT_COLOR_YELLOW : TFT_COLOR_RED));
    if (cur_net == 2) {
      tft_draw_string(52, 13, "STA", TFT_COLOR_GREEN, TFT_COLOR_BLACK, 1);
    } else if (cur_net == 1) {
      tft_draw_string(52, 13, "AP ", TFT_COLOR_YELLOW, TFT_COLOR_BLACK, 1);
    } else {
      tft_draw_string(52, 13, "OFF", TFT_COLOR_DARKGRAY, TFT_COLOR_BLACK, 1);
    }
  }

  if (full || ti->tm_mday != s_prev_header_mday) {
    s_prev_header_mday = ti->tm_mday;
    char date_str[16];
    strftime(date_str, sizeof(date_str), "%d %b", ti);
    tft_draw_string(78, 3, date_str, TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  }

  char time_str[16];
  strftime(time_str, sizeof(time_str), "%H:%M:%S", ti);
  tft_draw_string(74, 13, time_str, TFT_COLOR_CYAN, TFT_COLOR_BLACK, 1);
}

static void draw_screen1_process(bool full) {
  fertigation_state_t fstate = fertigation_mgr_get_state();
  bool f_active =
      (fstate == FERT_STATE_PRECHECK || fstate == FERT_STATE_MIXING);
  bool f1_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP);
  bool f2_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP_GH2);
  bool delivery_active =
      transfer_mgr_is_fertigation_running() || f1_on || f2_on;
  bool pump_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
  bool estop = actuator_hal_is_emergency_stopped();

  if (full) {
    tft_fill_rect(1, 24, 126, 32, TFT_COLOR_CARD_BG);
    tft_draw_rect(1, 24, 126, 32, estop ? TFT_COLOR_RED : 0x03E0);
    tft_fill_rect(0, 57, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  } else {
    tft_draw_rect(1, 24, 126, 32, estop ? TFT_COLOR_RED : 0x03E0);
  }

  if (estop) {
    tft_draw_bitmap(4, 27, s_icon_play, 7, 7, TFT_COLOR_RED, TFT_COLOR_CARD_BG);
    tft_draw_string(14, 27, "E-STOP AKTIF  ", TFT_COLOR_RED, TFT_COLOR_CARD_BG,
                    1);
    tft_draw_string(14, 37, "Aktuator Kunci", TFT_COLOR_ORANGE,
                    TFT_COLOR_CARD_BG, 1);
    tft_fill_rect(100, 27, 25, 8, TFT_COLOR_RED);
    tft_draw_string(101, 27, "STOP", TFT_COLOR_WHITE, TFT_COLOR_RED, 1);
    tft_fill_rect(14, 48, 110, 3, TFT_COLOR_RED);
  } else if (f_active) {
    fertigation_queue_summary_t qsum;
    fertigation_mgr_get_queue_summary(&qsum);
    bool v2_on = actuator_hal_get_state(ACTUATOR_VALVE_GH2) ||
                 (qsum.gh_id[0] && hardware_registry_is_gh2(qsum.gh_id));
    tft_draw_bitmap(4, 27, s_icon_flask, 7, 7, TFT_COLOR_GREEN,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(14, 27, v2_on ? "MIX GH2 [V2]  " : "MIX GH1 [V1]  ",
                    TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);

    char sub[18];
    snprintf(sub, sizeof(sub), "%-14.14s",
             qsum.runtime_state[0] ? qsum.runtime_state : "MIXING");
    tft_draw_string(14, 37, sub, TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);

    tft_fill_rect(100, 27, 25, 8, TFT_COLOR_GREEN);
    tft_draw_string(104, 27, "MIX", TFT_COLOR_BLACK, TFT_COLOR_GREEN, 1);

    uint32_t target =
        qsum.raw_water_target_ml > 0 ? qsum.raw_water_target_ml : 1;
    uint32_t fill_px = (qsum.raw_water_actual_ml * 110) / target;
    if (fill_px < 6)
      fill_px = 6;
    if (fill_px > 110)
      fill_px = 110;
    tft_fill_rect(14, 48, fill_px, 3, TFT_COLOR_CYAN);
    if (fill_px < 110)
      tft_fill_rect(14 + fill_px, 48, 110 - fill_px, 3, TFT_COLOR_DARKGRAY);
  } else if (delivery_active) {
    tft_draw_bitmap(4, 27, s_icon_pump, 7, 7, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG);
    const char *title = (f1_on && f2_on)
                            ? "KIRIM GH1+GH2 "
                            : (f2_on ? "KIRIM GH2 [P2]" : "KIRIM GH1 [P1]");
    tft_draw_string(14, 27, title, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(14, 37, "Distribusi ON ", TFT_COLOR_CYAN, TFT_COLOR_CARD_BG,
                    1);
    tft_fill_rect(100, 27, 25, 8, TFT_COLOR_CYAN);
    tft_draw_string(104, 27, "RUN", TFT_COLOR_BLACK, TFT_COLOR_CYAN, 1);
    tft_fill_rect(14, 48, 110, 3, TFT_COLOR_CYAN);
  } else if (pump_on) {
    tft_draw_bitmap(4, 27, s_icon_faucet, 7, 7, TFT_COLOR_YELLOW,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(14, 27, "WELL PUMP ON  ", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);
    tft_draw_string(14, 37, "Isi Air Baku  ", TFT_COLOR_YELLOW,
                    TFT_COLOR_CARD_BG, 1);
    tft_fill_rect(100, 27, 25, 8, TFT_COLOR_YELLOW);
    tft_draw_string(104, 27, "RUN", TFT_COLOR_BLACK, TFT_COLOR_YELLOW, 1);
    tft_fill_rect(14, 48, 110, 3, TFT_COLOR_YELLOW);
  } else {
    tft_draw_bitmap(4, 27, s_icon_play, 7, 7, TFT_COLOR_GRAY,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(14, 27, "SISTEM: IDLE  ", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);
    tft_draw_string(14, 37, "Siap Otomatis ", TFT_COLOR_GRAY, TFT_COLOR_CARD_BG,
                    1);
    tft_fill_rect(100, 27, 25, 8, TFT_COLOR_DARKGRAY);
    tft_draw_string(104, 27, "RDY", TFT_COLOR_GREEN, TFT_COLOR_DARKGRAY, 1);
    tft_fill_rect(14, 48, 110, 3, TFT_COLOR_DARKGRAY);
  }
}

static void draw_screen1_sensors(bool full) {
  telemetry_snapshot_t snap;
  telemetry_mgr_get_snapshot(&snap);
  char sbuf[16];

  const uint16_t card_xs[4] = {1, 33, 65, 97};
  const uint16_t card_w = 30;
  const uint16_t card_h = 42;
  const uint16_t card_y = 59;

  if (full) {
    for (int i = 0; i < 4; i++) {
      tft_fill_rect(card_xs[i], card_y, card_w, card_h, TFT_COLOR_CARD_BG);
      tft_draw_rect(card_xs[i], card_y, card_w, card_h, 0x18C3);
    }
    // Card icons
    tft_draw_bitmap(card_xs[0] + 2, card_y + 2, s_icon_thermo, 7, 7, 0xFD20,
                    TFT_COLOR_CARD_BG);
    tft_draw_bitmap(card_xs[1] + 2, card_y + 2, s_icon_drop, 7, 7, 0x05BF,
                    TFT_COLOR_CARD_BG);
    tft_draw_bitmap(card_xs[2] + 2, card_y + 2, s_icon_sun, 7, 7,
                    TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG);
    tft_draw_bitmap(card_xs[3] + 2, card_y + 2, s_icon_wave, 7, 7,
                    TFT_COLOR_CYAN, TFT_COLOR_CARD_BG);

    // Mini wave visual flourishes at bottom of each card
    tft_draw_bitmap(card_xs[0] + 2, card_y + 32, s_icon_sprout, 7, 7,
                    TFT_COLOR_GREEN, TFT_COLOR_CARD_BG);
    tft_draw_mini_wave(card_xs[0] + 11, card_y + 34, 17, TFT_COLOR_GREEN);
    tft_draw_mini_wave(card_xs[1] + 3, card_y + 34, 24, TFT_COLOR_CYAN);
    tft_draw_mini_wave(card_xs[2] + 3, card_y + 34, 24, TFT_COLOR_YELLOW);
    tft_draw_mini_wave(card_xs[3] + 3, card_y + 34, 24, 0x05BF);

    tft_fill_rect(0, 102, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  }

  // Col 1: Air Temp
  if (snap.temp_valid)
    snprintf(sbuf, sizeof(sbuf), "%4.1f", snap.temperature_c);
  else
    snprintf(sbuf, sizeof(sbuf), "--.-");
  tft_draw_string(card_xs[0] + 2, card_y + 13, sbuf, TFT_COLOR_WHITE,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_string(card_xs[0] + 8, card_y + 23, "C", TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);

  // Col 2: Air Humidity
  if (snap.humidity_valid)
    snprintf(sbuf, sizeof(sbuf), "%4.1f", snap.humidity_pct);
  else
    snprintf(sbuf, sizeof(sbuf), "--.-");
  tft_draw_string(card_xs[1] + 2, card_y + 13, sbuf, TFT_COLOR_WHITE,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_string(card_xs[1] + 10, card_y + 23, "%", TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);

  // Col 3: Light Lux
  if (snap.light_valid)
    snprintf(sbuf, sizeof(sbuf), "%4.0f", snap.light_lux);
  else
    snprintf(sbuf, sizeof(sbuf), "----");
  tft_draw_string(card_xs[2] + 2, card_y + 13, sbuf, TFT_COLOR_YELLOW,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_string(card_xs[2] + 8, card_y + 23, "lx", TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);

  // Col 4: Water Temp (DS18B20 live probe)
  if (snap.temp_water_valid)
    snprintf(sbuf, sizeof(sbuf), "%4.1f", snap.temperature_water_c);
  else
    snprintf(sbuf, sizeof(sbuf), "--.-");
  tft_draw_string(card_xs[3] + 2, card_y + 13, sbuf, TFT_COLOR_CYAN,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_string(card_xs[3] + 8, card_y + 23, "C", TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);
}

static void draw_screen1_zones_and_footer(bool full) {
  sensor_readings_t sr;
  sensor_hal_get_readings(&sr);
  bool f1_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP);
  bool f2_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP_GH2);
  bool v1_on = actuator_hal_get_state(ACTUATOR_VALVE_GH1);
  bool v2_on = actuator_hal_get_state(ACTUATOR_VALVE_GH2);
  bool mix_on = actuator_hal_get_state(ACTUATOR_MIXING_PUMP);

  if (full) {
    /* GH 1 Zone Row (Y=104..121, H=18) */
    tft_fill_rect(1, 104, 126, 18, TFT_COLOR_CARD_BG);
    tft_draw_rect(1, 104, 126, 18, 0x18C3);
    tft_draw_string(4, 109, "GH1", TFT_COLOR_GREEN, TFT_COLOR_CARD_BG, 1);

    /* GH 2 Zone Row (Y=124..141, H=18) */
    tft_fill_rect(1, 124, 126, 18, TFT_COLOR_CARD_BG);
    tft_draw_rect(1, 124, 126, 18, 0x18C3);
    tft_draw_string(4, 129, "GH2", TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);

    /* Status Footer Bar (Y=144..159, H=16) */
    tft_fill_rect(0, 144, TFT_WIDTH_PX, 16, TFT_COLOR_DARKGRAY);
    tft_draw_string(88, 148, "[1/4]>", TFT_COLOR_WHITE, TFT_COLOR_DARKGRAY, 1);
  }

  /* GH 1 Pills: Float (X=24..49), Pump P1 (X=52..75), Valve V1 (X=78..101),
   * Shared Mix (X=104..124) */
  uint16_t fl1_bg = sr.float_lower_ok ? 0x03E0 : TFT_COLOR_ORANGE;
  tft_fill_rect(24, 108, 25, 10, fl1_bg);
  tft_draw_string(25, 109, sr.float_lower_ok ? "F:OK" : "F:DR",
                  sr.float_lower_ok ? TFT_COLOR_WHITE : TFT_COLOR_BLACK, fl1_bg,
                  1);

  tft_fill_rect(52, 108, 23, 10, f1_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(57, 109, "P1", f1_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  f1_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);

  tft_fill_rect(78, 108, 23, 10, v1_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY);
  tft_draw_string(83, 109, "V1", v1_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  v1_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY, 1);

  tft_fill_rect(104, 108, 20, 10, mix_on ? TFT_COLOR_CYAN : TFT_COLOR_DARKGRAY);
  tft_draw_string(108, 109, "MX", mix_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  mix_on ? TFT_COLOR_CYAN : TFT_COLOR_DARKGRAY, 1);

  /* GH 2 Pills: Float (X=24..49), Pump P2 (X=52..75), Valve V2 (X=78..101),
   * SHT31 0x45 (X=104..124) */
  uint16_t fl2_bg = sr.float_lower_gh2_ok ? 0x03E0 : TFT_COLOR_ORANGE;
  tft_fill_rect(24, 128, 25, 10, fl2_bg);
  tft_draw_string(25, 129, sr.float_lower_gh2_ok ? "F:OK" : "F:DR",
                  sr.float_lower_gh2_ok ? TFT_COLOR_WHITE : TFT_COLOR_BLACK,
                  fl2_bg, 1);

  tft_fill_rect(52, 128, 23, 10, f2_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(57, 129, "P2", f2_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  f2_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);

  tft_fill_rect(78, 128, 23, 10, v2_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY);
  tft_draw_string(83, 129, "V2", v2_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  v2_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY, 1);

  bool gh2_s_ok = (sr.sht31_gh2_state == SENSOR_STATE_VALID);
  tft_fill_rect(104, 128, 20, 10, gh2_s_ok ? 0x03E0 : TFT_COLOR_DARKGRAY);
  tft_draw_string(108, 129, gh2_s_ok ? "45" : "--",
                  gh2_s_ok ? TFT_COLOR_WHITE : TFT_COLOR_GRAY,
                  gh2_s_ok ? 0x03E0 : TFT_COLOR_DARKGRAY, 1);

  /* Footer Dynamic Indicators (X=3..44 Safety, X=46..82 MicroSD) */
  if (actuator_hal_is_emergency_stopped()) {
    tft_draw_string(3, 148, "E-STOP", TFT_COLOR_RED, TFT_COLOR_DARKGRAY, 1);
  } else if (safety_monitor_is_tamper_open() ||
             safety_monitor_is_tamper_latched()) {
    tft_draw_string(3, 148, "TAMPER", TFT_COLOR_ORANGE, TFT_COLOR_DARKGRAY, 1);
  } else {
    tft_draw_string(3, 148, "SAFE  ", TFT_COLOR_GREEN, TFT_COLOR_DARKGRAY, 1);
  }
  bool sd_ok = microsd_hal_is_mounted();
  tft_draw_string(46, 148, sd_ok ? "SD:OK" : "SD:--",
                  sd_ok ? TFT_COLOR_CYAN : TFT_COLOR_ORANGE, TFT_COLOR_DARKGRAY,
                  1);
}

void tft_show_home_screen(void) {
  if (!s_tft_available)
    return;
  tft_fill_screen(TFT_COLOR_BLACK);
  time_t now = time(NULL);
  struct tm ti;
  localtime_r(&now, &ti);
  draw_screen1_header(&ti, true);
  draw_screen1_process(true);
  draw_screen1_sensors(true);
  draw_screen1_zones_and_footer(true);
}

static void tft_update_home_dynamic(void) {
  if (!s_tft_available)
    return;
  time_t now = time(NULL);
  struct tm ti;
  localtime_r(&now, &ti);
  draw_screen1_header(&ti, false);
  draw_screen1_process(false);
  draw_screen1_sensors(false);
  draw_screen1_zones_and_footer(false);
}

/* =========================================================================
 * SCREEN 2 (GAMBAR 2): OPERASIONAL, AKTUATOR & JADWAL
 * ========================================================================= */

static void draw_screen2_fert_stats(bool full) {
  fertigation_daily_stats_t dstats;
  fertigation_mgr_get_daily_stats(&dstats);

  if (full) {
    // Card 1: Fertigasi Hari Ini (7 chars max so X=14..55 fits inside W=62)
    tft_fill_rect(1, 1, 62, 35, TFT_COLOR_CARD_BG);
    tft_draw_rect(1, 1, 62, 35, 0x2965);
    tft_draw_bitmap(4, 4, s_icon_flask, 7, 7, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(14, 4, "Fertig.", TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);

    // Card 2: Target Hari Ini
    tft_fill_rect(65, 1, 62, 35, TFT_COLOR_CARD_BG);
    tft_draw_rect(65, 1, 62, 35, 0x2965);
    tft_draw_bitmap(68, 4, s_icon_drop, 7, 7, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(78, 4, "Target", TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);

    tft_fill_rect(0, 37, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  }

  char fbuf[16];
  // Card 1 dynamic
  snprintf(fbuf, sizeof(fbuf), "%2lu", (unsigned long)dstats.run_count_today);
  tft_draw_string(6, 14, fbuf, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
  tft_draw_string(20, 14, "kali", TFT_COLOR_GRAY, TFT_COLOR_CARD_BG, 1);

  snprintf(fbuf, sizeof(fbuf), "%3lu",
           (unsigned long)dstats.delivered_liters_today);
  tft_draw_string(6, 24, fbuf, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
  tft_draw_string(28, 24, "liter", TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);

  // Card 2 dynamic
  uint32_t target_l = 600;
  snprintf(fbuf, sizeof(fbuf), "%3lu", (unsigned long)target_l);
  tft_draw_string(70, 14, fbuf, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
  tft_draw_string(92, 14, "liter", TFT_COLOR_GRAY, TFT_COLOR_CARD_BG, 1);

  uint32_t pct =
      (target_l > 0) ? (dstats.delivered_liters_today * 100 / target_l) : 0;
  if (pct > 100)
    pct = 100;
  uint32_t bar_w = (pct * 36) / 100;
  if (bar_w < 2 && pct > 0)
    bar_w = 2;
  tft_fill_rect(68, 25, bar_w, 4, TFT_COLOR_CYAN);
  if (bar_w < 36)
    tft_fill_rect(68 + bar_w, 25, 36 - bar_w, 4, TFT_COLOR_DARKGRAY);

  snprintf(fbuf, sizeof(fbuf), "%2lu%%", (unsigned long)pct);
  tft_draw_string(106, 24, fbuf, TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);
}

static void draw_screen2_actuator_matrix(bool full) {
  fertigation_state_t fstate = fertigation_mgr_get_state();
  bool f_active =
      (fstate == FERT_STATE_PRECHECK || fstate == FERT_STATE_MIXING);

  bool p_on = actuator_hal_get_state(ACTUATOR_WELL_PUMP);
  bool f1_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP);
  bool f2_on = actuator_hal_get_state(ACTUATOR_DIST_PUMP_GH2);
  bool f_on = f_active || f1_on || f2_on;
  bool da_on = actuator_hal_get_state(ACTUATOR_DOSING_A);
  bool db_on = actuator_hal_get_state(ACTUATOR_DOSING_B);
  bool fan_on = actuator_hal_get_state(ACTUATOR_BLOWER_FAN);
  bool v1_on = actuator_hal_get_state(ACTUATOR_VALVE_GH1);
  bool v2_on = actuator_hal_get_state(ACTUATOR_VALVE_GH2);
  bool v_on = v1_on || v2_on;

  sensor_readings_t sread;
  sensor_hal_get_readings(&sread);

  const uint16_t col_xs[3] = {1, 43, 85};
  const uint16_t row_ys[2] = {39, 68};
  const uint16_t tile_w = 41;
  const uint16_t tile_h = 27;

  if (full) {
    for (int r = 0; r < 2; r++) {
      for (int c = 0; c < 3; c++) {
        tft_fill_rect(col_xs[c], row_ys[r], tile_w, tile_h, TFT_COLOR_CARD_BG);
        tft_draw_rect(col_xs[c], row_ys[r], tile_w, tile_h, 0x2965);
      }
    }

    // Row 1 Icons & Titles (3 chars at x+9..25 so ON/OF badge at x+27..39 never
    // overlaps)
    tft_draw_bitmap(col_xs[0] + 2, row_ys[0] + 3, s_icon_faucet, 7, 7,
                    TFT_COLOR_CYAN, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[0] + 9, row_ys[0] + 3, "WEL", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    tft_draw_bitmap(col_xs[1] + 2, row_ys[0] + 3, s_icon_pump, 7, 7,
                    TFT_COLOR_CYAN, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[1] + 9, row_ys[0] + 3, "FRT", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    tft_draw_bitmap(col_xs[2] + 2, row_ys[0] + 3, s_icon_dosa, 7, 7,
                    TFT_COLOR_CYAN, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[2] + 9, row_ys[0] + 3, "DSA", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    // Row 2 Icons & Titles
    tft_draw_bitmap(col_xs[0] + 2, row_ys[1] + 3, s_icon_dosb, 7, 7,
                    TFT_COLOR_WHITE, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[0] + 9, row_ys[1] + 3, "DSB", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    tft_draw_bitmap(col_xs[1] + 2, row_ys[1] + 3, s_icon_fan, 7, 7,
                    TFT_COLOR_CYAN, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[1] + 9, row_ys[1] + 3, "FAN", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    tft_draw_bitmap(col_xs[2] + 2, row_ys[1] + 3, s_icon_faucet, 7, 7,
                    TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG);
    tft_draw_string(col_xs[2] + 9, row_ys[1] + 3, "VLV", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    tft_fill_rect(0, 97, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  }

  // Tile 1: Well Pump
  tft_fill_rect(col_xs[0] + 27, row_ys[0] + 3, 13, 8,
                p_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[0] + 28, row_ys[0] + 3, p_on ? "ON" : "OF",
                  p_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  p_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  char fbuf[16];
  snprintf(fbuf, sizeof(fbuf), "%3.0fL", sread.flow_rate_raw_zjb1_lpm);
  tft_draw_string(col_xs[0] + 3, row_ys[0] + 15, fbuf, TFT_COLOR_CYAN,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_bitmap(col_xs[0] + 31, row_ys[0] + 15, s_icon_signal, 7, 7,
                  p_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY,
                  TFT_COLOR_CARD_BG);

  // Tile 2: Fertigasi GH 1 & GH 2 (crisp dual mini-pills P1 / P2 inside 41px
  // tile)
  tft_fill_rect(col_xs[1] + 27, row_ys[0] + 3, 13, 8,
                f_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[1] + 28, row_ys[0] + 3, f_on ? "ON" : "OF",
                  f_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  f_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_fill_rect(col_xs[1] + 3, row_ys[0] + 14, 16, 10,
                f1_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[1] + 5, row_ys[0] + 15, "P1",
                  f1_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  f1_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_fill_rect(col_xs[1] + 22, row_ys[0] + 14, 16, 10,
                f2_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[1] + 24, row_ys[0] + 15, "P2",
                  f2_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  f2_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);

  fertigation_queue_summary_t qsum;
  fertigation_mgr_get_queue_summary(&qsum);
  bool da_dosing =
      (da_on || (qsum.is_active && strcmp(qsum.runtime_state, "DOSING") == 0 &&
                 strcmp(qsum.active_channel, "A") == 0));
  bool db_dosing =
      (db_on || (qsum.is_active && strcmp(qsum.runtime_state, "DOSING") == 0 &&
                 strcmp(qsum.active_channel, "B") == 0));

  // Tile 3: Dosing A
  tft_fill_rect(col_xs[2] + 27, row_ys[0] + 3, 13, 8,
                da_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[2] + 28, row_ys[0] + 3, da_dosing ? "ON" : "OF",
                  da_dosing ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  da_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_draw_string(col_xs[2] + 3, row_ys[0] + 15, da_dosing ? "DOSE" : "IDLE",
                  da_dosing ? TFT_COLOR_CYAN : TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_bitmap(col_xs[2] + 31, row_ys[0] + 15, s_icon_signal, 7, 7,
                  da_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY,
                  TFT_COLOR_CARD_BG);

  // Tile 4: Dosing B
  tft_fill_rect(col_xs[0] + 27, row_ys[1] + 3, 13, 8,
                db_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[0] + 28, row_ys[1] + 3, db_dosing ? "ON" : "OF",
                  db_dosing ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  db_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_draw_string(col_xs[0] + 3, row_ys[1] + 15, db_dosing ? "DOSE" : "IDLE",
                  db_dosing ? TFT_COLOR_CYAN : TFT_COLOR_GRAY,
                  TFT_COLOR_CARD_BG, 1);
  tft_draw_bitmap(col_xs[0] + 31, row_ys[1] + 15, s_icon_signal, 7, 7,
                  db_dosing ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY,
                  TFT_COLOR_CARD_BG);

  // Tile 5: Cooling Fan
  tft_fill_rect(col_xs[1] + 27, row_ys[1] + 3, 13, 8,
                fan_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[1] + 28, row_ys[1] + 3, fan_on ? "ON" : "OF",
                  fan_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  fan_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_draw_string(col_xs[1] + 3, row_ys[1] + 15, fan_on ? "RUN " : "AUTO",
                  fan_on ? TFT_COLOR_GREEN : TFT_COLOR_GRAY, TFT_COLOR_CARD_BG,
                  1);
  tft_draw_bitmap(col_xs[1] + 31, row_ys[1] + 15, s_icon_signal, 7, 7,
                  fan_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY,
                  TFT_COLOR_CARD_BG);

  // Tile 6: Solenoid Inlet Valves GH 1 & GH 2 (crisp dual mini-pills V1 / V2)
  tft_fill_rect(col_xs[2] + 27, row_ys[1] + 3, 13, 8,
                v_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[2] + 28, row_ys[1] + 3, v_on ? "ON" : "OF",
                  v_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  v_on ? TFT_COLOR_GREEN : TFT_COLOR_DARKGRAY, 1);
  tft_fill_rect(col_xs[2] + 3, row_ys[1] + 14, 16, 10,
                v1_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[2] + 5, row_ys[1] + 15, "V1",
                  v1_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  v1_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY, 1);
  tft_fill_rect(col_xs[2] + 22, row_ys[1] + 14, 16, 10,
                v2_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY);
  tft_draw_string(col_xs[2] + 24, row_ys[1] + 15, "V2",
                  v2_on ? TFT_COLOR_BLACK : TFT_COLOR_GRAY,
                  v2_on ? TFT_COLOR_YELLOW : TFT_COLOR_DARKGRAY, 1);
}

static void draw_screen2_next_fert(const struct tm *ti, bool full) {
  (void)ti;
  if (full) {
    tft_fill_rect(1, 99, 126, 23, TFT_COLOR_CARD_BG);
    tft_draw_rect(1, 99, 126, 23, 0x2965);
    tft_draw_bitmap(4, 102, s_icon_clock, 7, 7, TFT_COLOR_ORANGE,
                    TFT_COLOR_CARD_BG);
    tft_fill_rect(0, 123, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  }

  today_occurrence_t next_occ;
  esp_err_t err = scheduler_get_next_occurrence(&next_occ);

  if (err == ESP_OK) {
    time_t occ_time = (time_t)next_occ.scheduled_timestamp;
    struct tm tm_sched;
    localtime_r(&occ_time, &tm_sched);

    tft_fill_rect(13, 102, 112, 8, TFT_COLOR_CARD_BG);
    tft_draw_string(13, 102, "NEXT", TFT_COLOR_ORANGE, TFT_COLOR_CARD_BG, 1);

    char gh_str[10];
    snprintf(gh_str, sizeof(gh_str), "%.7s",
             next_occ.gh_id[0] ? next_occ.gh_id : "GH");
    for (char *p = gh_str; *p; p++) {
      if (*p >= 'a' && *p <= 'z')
        *p -= 32;
    }
    tft_draw_string(42, 102, gh_str, TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG, 1);

    char time_str[12];
    snprintf(time_str, sizeof(time_str), "%02d:%02d", tm_sched.tm_hour,
             tm_sched.tm_min);
    tft_draw_string(92, 102, time_str, TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);

    tft_fill_rect(13, 112, 112, 9, TFT_COLOR_CARD_BG);
    time_t now = time(NULL);
    int32_t diff_sec = (int32_t)(occ_time - now);

    char status_buf[32];
    if (next_occ.state == OCC_STATE_PREPARING) {
      snprintf(status_buf, sizeof(status_buf), "PREPARING BATCH");
      tft_draw_string(13, 112, status_buf, TFT_COLOR_CYAN, TFT_COLOR_CARD_BG,
                      1);
    } else if (next_occ.state == OCC_STATE_READY_TO_SEND) {
      snprintf(status_buf, sizeof(status_buf), "READY TO SEND");
      tft_draw_string(13, 112, status_buf, TFT_COLOR_GREEN, TFT_COLOR_CARD_BG,
                      1);
    } else if (diff_sec > 60) {
      long mins = (long)(diff_sec / 60);
      if (mins >= 60) {
        snprintf(status_buf, sizeof(status_buf), "in %ldh %ldm", mins / 60,
                 mins % 60);
      } else {
        snprintf(status_buf, sizeof(status_buf), "in %ld menit", mins);
      }
      tft_draw_string(13, 112, status_buf, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG,
                      1);
    } else if (diff_sec >= 0) {
      tft_draw_string(13, 112, "DUE NOW", TFT_COLOR_GREEN, TFT_COLOR_CARD_BG,
                      1);
    } else {
      tft_draw_string(13, 112, "PENDING", TFT_COLOR_ORANGE, TFT_COLOR_CARD_BG,
                      1);
    }
    tft_draw_bitmap(116, 112, s_icon_drop, 7, 7, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG);
  } else {
    tft_fill_rect(13, 102, 112, 8, TFT_COLOR_CARD_BG);
    tft_draw_string(13, 102, "NEXT: NONE", TFT_COLOR_GRAY, TFT_COLOR_CARD_BG,
                    1);
    tft_draw_string(92, 102, "--:--", TFT_COLOR_GRAY, TFT_COLOR_CARD_BG, 1);

    tft_fill_rect(13, 112, 112, 9, TFT_COLOR_CARD_BG);
    tft_draw_string(13, 112, "No schedule today", TFT_COLOR_DARKGRAY,
                    TFT_COLOR_CARD_BG, 1);
  }
}

static void draw_screen2_timeline(const struct tm *ti, bool full) {
  static EXT_RAM_BSS_ATTR today_occurrence_t today_occs[16];
  size_t occ_count = 0;
  memset(today_occs, 0, sizeof(today_occs));
  scheduler_get_today_occurrences(today_occs, 16, &occ_count);

  size_t legacy_count = 0;
  scheduler_get_all(s_sched_entries, 16, &legacy_count);

  int now_sec = ti->tm_hour * 3600 + ti->tm_min * 60 + ti->tm_sec;
  uint16_t bx = 4, by = 141, bw = 118, bh = 5;

  if (full) {
    tft_draw_bitmap(2, 125, s_icon_calendar, 7, 7, TFT_COLOR_CYAN,
                    TFT_COLOR_BLACK);
    tft_draw_string(11, 125, "Jadwal", TFT_COLOR_WHITE, TFT_COLOR_BLACK, 1);

    today_occurrence_t next_occ;
    if (scheduler_get_next_occurrence(&next_occ) == ESP_OK) {
      time_t occ_time = (time_t)next_occ.scheduled_timestamp;
      struct tm tm_sched;
      localtime_r(&occ_time, &tm_sched);
      char next_buf[20];
      char gh_short[8];
      snprintf(gh_short, sizeof(gh_short), "%.5s",
               next_occ.gh_id[0] ? next_occ.gh_id : "GH");
      for (char *p = gh_short; *p; p++) {
        if (*p >= 'a' && *p <= 'z')
          *p -= 32;
      }
      snprintf(next_buf, sizeof(next_buf), "%s %02d:%02d", gh_short,
               tm_sched.tm_hour, tm_sched.tm_min);
      tft_draw_string(50, 125, next_buf, TFT_COLOR_YELLOW, TFT_COLOR_BLACK, 1);
      tft_draw_bitmap(118, 125, s_icon_drop, 7, 7, TFT_COLOR_CYAN,
                      TFT_COLOR_BLACK);
    } else {
      tft_draw_string(52, 125, "Next: None  ", TFT_COLOR_GRAY, TFT_COLOR_BLACK,
                      1);
    }

    // Timeline Bar Background
    tft_fill_rect(bx, by, bw, bh, TFT_COLOR_DARKGRAY);

    // Render schedule blocks from authoritative today occurrences
    if (occ_count > 0) {
      for (size_t i = 0; i < occ_count; i++) {
        if (today_occs[i].scheduled_timestamp <= 0)
          continue;
        time_t t_occ = (time_t)today_occs[i].scheduled_timestamp;
        struct tm tm_o;
        localtime_r(&t_occ, &tm_o);
        int sched_sec = tm_o.tm_hour * 3600 + tm_o.tm_min * 60;
        int sx = bx + (sched_sec * bw) / 86400;
        int sw = 4; // 4-pixel width for fertigation batch block
        if (sx + sw > bx + bw)
          sw = bx + bw - sx;
        uint16_t color = TFT_COLOR_CYAN;
        if (today_occs[i].state == OCC_STATE_COMPLETED)
          color = TFT_COLOR_GREEN;
        else if (today_occs[i].state == OCC_STATE_FAILED)
          color = TFT_COLOR_RED;
        else if (today_occs[i].state == OCC_STATE_DISTRIBUTING)
          color = TFT_COLOR_CYAN;
        else
          color = TFT_COLOR_ORANGE;
        tft_fill_rect(sx, by, sw, bh, color);
      }
    } else {
      // Fallback to legacy entries if occurrences not compiled
      for (size_t i = 0; i < legacy_count; i++) {
        if (s_sched_entries[i].enabled &&
            s_sched_entries[i].type == SCHED_TYPE_DAILY) {
          int sched_sec =
              s_sched_entries[i].hour * 3600 + s_sched_entries[i].minute * 60;
          int sx = bx + (sched_sec * bw) / 86400;
          int sw = (s_sched_entries[i].duration_sec * bw) / 86400;
          if (sw < 2)
            sw = 2;
          if (sx + sw > bx + bw)
            sw = bx + bw - sx;
          uint16_t color = TFT_COLOR_PURPLE;
          if (s_sched_entries[i].action == SCHED_ACTION_FERTIGATION)
            color = TFT_COLOR_CYAN;
          else if (s_sched_entries[i].action == SCHED_ACTION_WATER_PUMP)
            color = TFT_COLOR_ORANGE;
          else if (s_sched_entries[i].action == SCHED_ACTION_FAN_TOGGLE)
            color = TFT_COLOR_GREEN;
          tft_fill_rect(sx, by, sw, bh, color);
        }
      }
    }

    // Milestones
    tft_draw_string(20, 148, "06:00", 0x632C, TFT_COLOR_BLACK, 1);
    tft_draw_string(50, 148, "12:00", 0x632C, TFT_COLOR_BLACK, 1);
    tft_draw_string(80, 148, "18:00", 0x632C, TFT_COLOR_BLACK, 1);
    tft_fill_rect(bx + 30, by + bh, 1, 2, 0x632C);
    tft_fill_rect(bx + 60, by + bh, 1, 2, 0x632C);
    tft_fill_rect(bx + 90, by + bh, 1, 2, 0x632C);
  }

  int marker_x = bx + (now_sec * bw) / 86400;
  if (marker_x >= bx + bw)
    marker_x = bx + bw - 1;

  if (s_prev_timeline_marker_x != marker_x || s_prev_marker_min != ti->tm_min ||
      full) {
    // Clear previous marker time label and pin
    tft_fill_rect(2, 134, 122, 7, TFT_COLOR_BLACK);
    // Restore timeline bar slice under previous marker
    if (s_prev_timeline_marker_x >= (int)bx &&
        s_prev_timeline_marker_x < (int)(bx + bw)) {
      uint16_t restore_color = TFT_COLOR_DARKGRAY;
      if (occ_count > 0) {
        for (size_t i = 0; i < occ_count; i++) {
          if (today_occs[i].scheduled_timestamp <= 0)
            continue;
          time_t t_occ = (time_t)today_occs[i].scheduled_timestamp;
          struct tm tm_o;
          localtime_r(&t_occ, &tm_o);
          int sched_sec = tm_o.tm_hour * 3600 + tm_o.tm_min * 60;
          int sx = bx + (sched_sec * bw) / 86400;
          int sw = 4;
          if (s_prev_timeline_marker_x >= sx &&
              s_prev_timeline_marker_x < sx + sw) {
            if (today_occs[i].state == OCC_STATE_COMPLETED)
              restore_color = TFT_COLOR_GREEN;
            else if (today_occs[i].state == OCC_STATE_FAILED)
              restore_color = TFT_COLOR_RED;
            else
              restore_color = TFT_COLOR_CYAN;
            break;
          }
        }
      }
      tft_fill_rect(s_prev_timeline_marker_x, by, 1, bh, restore_color);
    }

    // Draw new red time label
    char cur_time_str[8];
    snprintf(cur_time_str, sizeof(cur_time_str), "%02d:%02d", ti->tm_hour,
             ti->tm_min);
    int tx = marker_x - 14;
    if (tx < 2)
      tx = 2;
    if (tx > 94)
      tx = 94;
    tft_draw_string(tx, 134, cur_time_str, TFT_COLOR_RED, TFT_COLOR_BLACK, 1);

    // Downward pointer ▼
    tft_fill_rect(marker_x - 1, 139, 3, 1, TFT_COLOR_RED);
    tft_fill_rect(marker_x, 140, 1, 1, TFT_COLOR_RED);

    // Vertical tick through timeline bar
    tft_fill_rect(marker_x, by, 1, bh, TFT_COLOR_RED);

    s_prev_timeline_marker_x = marker_x;
    s_prev_marker_min = ti->tm_min;
  }
}

void tft_show_operations_screen(void) {
  if (!s_tft_available)
    return;
  tft_fill_screen(TFT_COLOR_BLACK);
  time_t now = time(NULL);
  struct tm ti;
  localtime_r(&now, &ti);
  s_prev_timeline_marker_x = -1;
  draw_screen2_fert_stats(true);
  draw_screen2_actuator_matrix(true);
  draw_screen2_next_fert(&ti, true);
  draw_screen2_timeline(&ti, true);
}

static void tft_update_operations_dynamic(void) {
  if (!s_tft_available)
    return;
  time_t now = time(NULL);
  struct tm ti;
  localtime_r(&now, &ti);
  draw_screen2_fert_stats(false);
  draw_screen2_actuator_matrix(false);
  draw_screen2_next_fert(&ti, false);
  draw_screen2_timeline(&ti, false);
}

/* =========================================================================
 * SCREEN 3: COMPLEX DOSING BATCH QUEUE & SERIAL EXECUTION
 * ========================================================================= */

static void draw_screen3_active_batch(bool full) {
  fertigation_queue_summary_t q;
  fertigation_mgr_get_queue_summary(&q);

  const uint16_t card_x = 1, card_y = 24, card_w = 126, card_h = 66;

  if (full) {
    tft_fill_rect(card_x, card_y, card_w, card_h, TFT_COLOR_CARD_BG);
    tft_draw_rect(card_x, card_y, card_w, card_h, 0x03E0);
    tft_draw_bitmap(card_x + 3, card_y + 3, s_icon_play, 7, 7, TFT_COLOR_GREEN,
                    TFT_COLOR_CARD_BG);
    tft_draw_string(card_x + 13, card_y + 3, "BATCH AKTIF:", TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);
    tft_fill_rect(0, 92, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);
  }

  /* Clear dynamic body of active batch card to prevent ghost characters */
  if (!full) {
    tft_fill_rect(card_x + 2, card_y + 13, card_w - 4, card_h - 15,
                  TFT_COLOR_CARD_BG);
  }

  if (q.is_active) {
    bool is_gh2 = q.gh_id[0] && hardware_registry_is_gh2(q.gh_id);
    char gh_buf[16];
    snprintf(gh_buf, sizeof(gh_buf), "%.7s", q.gh_id[0] ? q.gh_id : "GH");
    tft_draw_string(card_x + 4, card_y + 14, gh_buf, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG, 1);

    tft_draw_string(card_x + 50, card_y + 14, is_gh2 ? "V2" : "V1",
                    TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG, 1);

    uint16_t st_col = TFT_COLOR_YELLOW;
    if (strcmp(q.runtime_state, "DOSING") == 0)
      st_col = TFT_COLOR_GREEN;
    else if (strcmp(q.runtime_state, "READY") == 0)
      st_col = TFT_COLOR_CYAN;
    char st_buf[10];
    snprintf(st_buf, sizeof(st_buf), "%.8s", q.runtime_state);
    tft_draw_string(card_x + 66, card_y + 14, st_buf, st_col, TFT_COLOR_CARD_BG,
                    1);

    char raw_buf[24];
    snprintf(raw_buf, sizeof(raw_buf), "Air:%lu/%luml",
             (unsigned long)q.raw_water_actual_ml,
             (unsigned long)q.raw_water_target_ml);
    tft_draw_string(card_x + 4, card_y + 26, raw_buf, TFT_COLOR_WHITE,
                    TFT_COLOR_CARD_BG, 1);

    uint16_t bx = card_x + 4, by = card_y + 37, bw = 118, bh = 6;
    tft_fill_rect(bx, by, bw, bh, TFT_COLOR_DARKGRAY);
    uint32_t target = q.raw_water_target_ml > 0 ? q.raw_water_target_ml : 1;
    uint32_t fill_w = (q.raw_water_actual_ml * bw) / target;
    if (fill_w > bw)
      fill_w = bw;
    tft_fill_rect(bx, by, fill_w, bh, TFT_COLOR_CYAN);

    uint32_t notch_x = bx + (q.threshold_percent * bw) / 100;
    if (notch_x < bx + bw) {
      tft_fill_rect(notch_x, by - 2, 2, bh + 4, TFT_COLOR_YELLOW);
    }

    if (strcmp(q.runtime_state, "DOSING") == 0) {
      char dose_buf[24];
      snprintf(dose_buf, sizeof(dose_buf), "DOSE: Ch %s (ON) ",
               q.active_channel[0] ? q.active_channel : "A");
      tft_draw_string(card_x + 4, card_y + 49, dose_buf, TFT_COLOR_GREEN,
                      TFT_COLOR_CARD_BG, 1);
    } else if (strcmp(q.runtime_state, "RAW_WATER") == 0) {
      tft_draw_string(card_x + 4, card_y + 49, "Isi Air Baku ->20%",
                      TFT_COLOR_CYAN, TFT_COLOR_CARD_BG, 1);
    } else if (strcmp(q.runtime_state, "READY") == 0) {
      tft_draw_string(card_x + 4, card_y + 49, "Batch Selesai RDY ",
                      TFT_COLOR_GREEN, TFT_COLOR_CARD_BG, 1);
    } else {
      tft_draw_string(card_x + 4, card_y + 49, "Eksekusi Batch    ",
                      TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG, 1);
    }
  } else {
    tft_draw_string(card_x + 4, card_y + 18, "Status: IDLE/READY",
                    TFT_COLOR_GRAY, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(card_x + 4, card_y + 32, "Central Dosing OK ",
                    TFT_COLOR_DARKGRAY, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(card_x + 4, card_y + 46, "Tidak ada batch.  ",
                    TFT_COLOR_DARKGRAY, TFT_COLOR_CARD_BG, 1);
  }
}

static void draw_screen3_queue_list(bool full) {
  const uint16_t card_x = 1, card_y = 95, card_w = 126, card_h = 47;

  if (full) {
    tft_fill_rect(card_x, card_y, card_w, card_h, TFT_COLOR_CARD_BG);
    tft_draw_rect(card_x, card_y, card_w, card_h, 0x18C3);
    tft_draw_bitmap(card_x + 3, card_y + 3, s_icon_calendar, 7, 7,
                    TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG);
    tft_draw_string(card_x + 13, card_y + 3,
                    "ANTREAN (COMPLEX):", TFT_COLOR_WHITE, TFT_COLOR_CARD_BG,
                    1);
  } else {
    tft_fill_rect(card_x + 2, card_y + 13, card_w - 4, card_h - 15,
                  TFT_COLOR_CARD_BG);
  }

  static EXT_RAM_BSS_ATTR dosing_queue_entry_t q_entries[8];
  size_t q_count = 0;
  memset(q_entries, 0, sizeof(q_entries));
  scheduler_get_dosing_queue(q_entries, 8, &q_count);

  if (q_count > 0) {
    char line1[28];
    const char *st_str = "QUEUE";
    if (q_entries[0].state == QUEUE_STATE_DISPATCHED)
      st_str = "DISP ";
    else if (q_entries[0].state == QUEUE_STATE_ACTIVE)
      st_str = "ACTV ";
    snprintf(line1, sizeof(line1), "1.%.7s [%.5s]",
             q_entries[0].gh_id[0] ? q_entries[0].gh_id : "GH", st_str);
    tft_draw_string(card_x + 4, card_y + 16, line1, TFT_COLOR_YELLOW,
                    TFT_COLOR_CARD_BG, 1);

    char line2[28];
    snprintf(line2, sizeof(line2), "Total Antrean: %u  ", (unsigned)q_count);
    tft_draw_string(card_x + 4, card_y + 27, line2, TFT_COLOR_CYAN,
                    TFT_COLOR_CARD_BG, 1);
    tft_draw_string(card_x + 4, card_y + 37, "FIFO Serial+Valve", 0x03E0,
                    TFT_COLOR_CARD_BG, 1);
  } else {
    tft_draw_string(card_x + 4, card_y + 16, "Antrean: KOSONG(0)",
                    TFT_COLOR_GREEN, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(card_x + 4, card_y + 27, "Serial 1 Batch/Wkt",
                    TFT_COLOR_GRAY, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(card_x + 4, card_y + 37, "Interlock Aman    ", 0x03E0,
                    TFT_COLOR_CARD_BG, 1);
  }
}

void tft_show_dosing_queue_screen(void) {
  if (!s_tft_available)
    return;
  tft_fill_screen(TFT_COLOR_BLACK);

  // Header (Y: 0..22) — "[SERIAL]" at X=78..125 fits cleanly inside 128px
  tft_fill_rect(0, 0, TFT_WIDTH_PX, 22, 0x01A8);
  tft_draw_string(4, 7, "DOSING QUEUE", TFT_COLOR_WHITE, 0x01A8, 1);
  tft_draw_string(78, 7, "[SERIAL]", TFT_COLOR_YELLOW, 0x01A8, 1);
  tft_fill_rect(0, 22, TFT_WIDTH_PX, 1, TFT_COLOR_GREEN);

  draw_screen3_active_batch(true);
  draw_screen3_queue_list(true);

  // Footer (Y: 144..160)
  tft_fill_rect(0, 144, TFT_WIDTH_PX, 16, TFT_COLOR_DARKGRAY);
  tft_draw_string(8, 148, "[BTN1] SCREEN 3/4", TFT_COLOR_WHITE,
                  TFT_COLOR_DARKGRAY, 1);
}

static void tft_update_dosing_queue_dynamic(void) {
  if (!s_tft_available)
    return;
  draw_screen3_active_batch(false);
  draw_screen3_queue_list(false);
}

/* =========================================================================
 * SCREEN 4: SYSTEM, NETWORK & DIAGNOSTICS
 * ========================================================================= */

void tft_show_diagnostic_screen(const char *device_id, const char *fw_version) {
  (void)device_id;
  (void)fw_version;
  s_current_screen = TFT_SCREEN_HOME;
  tft_show_home_screen();
}

static void draw_screen4_dynamic_fields(void) {
  time_t now = time(NULL);
  struct tm ti;
  localtime_r(&now, &ti);
  char tbuf[20];
  strftime(tbuf, sizeof(tbuf), "%m-%d %H:%M:%S", &ti);
  tft_draw_string(30, 57, tbuf, TFT_COLOR_CYAN, TFT_COLOR_BLACK, 1);

  sensor_readings_t sr;
  sensor_hal_get_readings(&sr);
  char rowbuf[24];

  /* Row Y=73: GH1 SHT31 0x44 + Lower Float GPIO 10 */
  if (sr.dht22_state == SENSOR_STATE_VALID) {
    snprintf(rowbuf, sizeof(rowbuf), "%4.1fC %2.0f%% F:%s ",
             sr.dht22_temperature_c, sr.dht22_humidity_rh,
             sr.float_lower_ok ? "OK" : "DR");
  } else {
    snprintf(rowbuf, sizeof(rowbuf), "--.-C --%% F:%s ",
             sr.float_lower_ok ? "OK" : "DR");
  }
  tft_draw_string(30, 73, rowbuf,
                  sr.float_lower_ok ? TFT_COLOR_GREEN : TFT_COLOR_ORANGE,
                  TFT_COLOR_BLACK, 1);

  /* Row Y=86: GH2 SHT31 0x45 + Lower Float GPIO 2 */
  if (sr.sht31_gh2_state == SENSOR_STATE_VALID) {
    snprintf(rowbuf, sizeof(rowbuf), "%4.1fC %2.0f%% F:%s ",
             sr.sht31_gh2_temperature_c, sr.sht31_gh2_humidity_rh,
             sr.float_lower_gh2_ok ? "OK" : "DR");
  } else {
    snprintf(rowbuf, sizeof(rowbuf), "--.-C --%% F:%s ",
             sr.float_lower_gh2_ok ? "OK" : "DR");
  }
  tft_draw_string(30, 86, rowbuf,
                  sr.float_lower_gh2_ok ? TFT_COLOR_CYAN : TFT_COLOR_ORANGE,
                  TFT_COLOR_BLACK, 1);

  /* Row Y=99: PCF8574 0x20 + MicroSD SPI2 CS=16 */
  bool pcf_ok = pcf8574_is_available();
  bool sd_ok = microsd_hal_is_mounted();
  tft_draw_string(30, 99, pcf_ok ? "0x20 OK" : "0x20 --",
                  pcf_ok ? TFT_COLOR_GREEN : TFT_COLOR_ORANGE, TFT_COLOR_BLACK,
                  1);
  tft_draw_string(78, 99, "SD:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(96, 99, sd_ok ? "OK" : "--",
                  sd_ok ? TFT_COLOR_GREEN : TFT_COLOR_ORANGE, TFT_COLOR_BLACK,
                  1);

  /* Row Y=112: Shared Mix Pump P3 + Inlet Valves V1/V2 */
  bool mix_on = actuator_hal_get_state(ACTUATOR_MIXING_PUMP);
  bool v1_on = actuator_hal_get_state(ACTUATOR_VALVE_GH1);
  bool v2_on = actuator_hal_get_state(ACTUATOR_VALVE_GH2);
  tft_draw_string(30, 112, mix_on ? "P3:ON " : "P3:OFF",
                  mix_on ? TFT_COLOR_CYAN : TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(72, 112, "V:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(84, 112, v1_on ? "V1" : (v2_on ? "V2" : "--"),
                  (v1_on || v2_on) ? TFT_COLOR_YELLOW : TFT_COLOR_GRAY,
                  TFT_COLOR_BLACK, 1);

  /* Row Y=125: Safety & Tamper State */
  if (actuator_hal_is_emergency_stopped()) {
    tft_draw_string(30, 125, "E-STOP LOCK ", TFT_COLOR_RED, TFT_COLOR_BLACK, 1);
  } else if (safety_monitor_is_tamper_open() ||
             safety_monitor_is_tamper_latched()) {
    tft_draw_string(30, 125, "TAMPER OPEN ", TFT_COLOR_ORANGE, TFT_COLOR_BLACK,
                    1);
  } else {
    tft_draw_string(30, 125, "SAFE (OK)   ", TFT_COLOR_GREEN, TFT_COLOR_BLACK,
                    1);
  }
}

static void tft_show_diagnostic_screen_full(void) {
  if (!s_tft_available)
    return;

  tft_fill_screen(TFT_COLOR_BLACK);
  /* Compact Header (Y=0..20) */
  tft_fill_rect(0, 0, TFT_WIDTH_PX, 20, 0x01A8);
  tft_draw_string(13, 6, "SYSTEM & MULTI-GH", TFT_COLOR_WHITE, 0x01A8, 1);
  tft_fill_rect(0, 20, TFT_WIDTH_PX, 1, TFT_COLOR_GREEN);

  /* Network Block (Y=24..64, 11px line pitch) */
  tft_draw_string(4, 24, "NET:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  const char *net_state = network_mgr_get_state_string();
  if (network_mgr_is_connected()) {
    tft_draw_string(30, 24, "STA ONLINE    ", TFT_COLOR_GREEN, TFT_COLOR_BLACK,
                    1);
  } else if (network_mgr_is_provisioning()) {
    tft_draw_string(30, 24, "PROVISIONING  ", TFT_COLOR_YELLOW, TFT_COLOR_BLACK,
                    1);
  } else {
    char ns[16];
    snprintf(ns, sizeof(ns), "%-14.14s", net_state ? net_state : "OFFLINE");
    tft_draw_string(30, 24, ns, TFT_COLOR_YELLOW, TFT_COLOR_BLACK, 1);
  }

  char ipbuf[24] = {0};
  if (network_mgr_is_setup_active()) {
    tft_draw_string(4, 35, "AP :", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
    char apbuf[16];
    snprintf(apbuf, sizeof(apbuf), "%.15s", network_mgr_get_setup_ssid());
    tft_draw_string(30, 35, apbuf, TFT_COLOR_WHITE, TFT_COLOR_BLACK, 1);
    tft_draw_string(4, 46, "POP:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
    tft_draw_string(30, 46, network_mgr_get_setup_pop(), TFT_COLOR_YELLOW,
                    TFT_COLOR_BLACK, 1);
  } else {
    tft_draw_string(4, 35, "IP :", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
    if (network_mgr_get_ip(ipbuf, sizeof(ipbuf)) == ESP_OK) {
      tft_draw_string(30, 35, ipbuf, TFT_COLOR_WHITE, TFT_COLOR_BLACK, 1);
    } else {
      tft_draw_string(30, 35, "NO IP          ", TFT_COLOR_GRAY,
                      TFT_COLOR_BLACK, 1);
    }
    tft_draw_string(4, 46, "AP :", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
    char ssidbuf[24] = {0};
    if (network_mgr_get_sta_ssid(ssidbuf, sizeof(ssidbuf)) == ESP_OK) {
      char sfit[16];
      snprintf(sfit, sizeof(sfit), "%.15s", ssidbuf);
      tft_draw_string(30, 46, sfit, TFT_COLOR_WHITE, TFT_COLOR_BLACK, 1);
    } else {
      tft_draw_string(30, 46, "NOT SET        ", TFT_COLOR_GRAY,
                      TFT_COLOR_BLACK, 1);
    }
  }

  tft_draw_string(4, 57, "CLK:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_fill_rect(0, 68, TFT_WIDTH_PX, 1, TFT_COLOR_DARKGRAY);

  /* Dual-GH & Hardware Status Labels (Y=73..132, 13px pitch) */
  tft_draw_string(4, 73, "GH1:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(4, 86, "GH2:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(4, 99, "PCF:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(4, 112, "MIX:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);
  tft_draw_string(4, 125, "SAF:", TFT_COLOR_GRAY, TFT_COLOR_BLACK, 1);

  draw_screen4_dynamic_fields();

  tft_fill_rect(0, 144, TFT_WIDTH_PX, 16, TFT_COLOR_DARKGRAY);
  tft_draw_string(8, 148, "[BTN1] SCREEN 4/4", TFT_COLOR_WHITE,
                  TFT_COLOR_DARKGRAY, 1);
}

static void tft_update_diagnostic_dynamic(void) {
  if (!s_tft_available)
    return;
  draw_screen4_dynamic_fields();
}

static void tft_render_current_screen_full(void) {
  switch (s_current_screen) {
  case TFT_SCREEN_HOME:
    tft_show_home_screen();
    break;
  case TFT_SCREEN_OPERATIONS:
    tft_show_operations_screen();
    break;
  case TFT_SCREEN_DOSING_QUEUE:
    tft_show_dosing_queue_screen();
    break;
  case TFT_SCREEN_DIAGNOSTICS:
    tft_show_diagnostic_screen_full();
    break;
  default:
    tft_show_home_screen();
    break;
  }
}

static void tft_render_current_screen_dynamic(void) {
  switch (s_current_screen) {
  case TFT_SCREEN_HOME:
    tft_update_home_dynamic();
    break;
  case TFT_SCREEN_OPERATIONS:
    tft_update_operations_dynamic();
    break;
  case TFT_SCREEN_DOSING_QUEUE:
    tft_update_dosing_queue_dynamic();
    break;
  case TFT_SCREEN_DIAGNOSTICS:
    tft_update_diagnostic_dynamic();
    break;
  default:
    tft_update_home_dynamic();
    break;
  }
}

static void tft_render_panic_banner(uint32_t rem_sec, bool full_redraw) {
  if (full_redraw) {
    tft_fill_screen(TFT_COLOR_BLACK);
    /* High-visibility RED top header bar */
    tft_fill_rect(0, 0, 128, 34, TFT_COLOR_RED);
    tft_draw_string(4, 9, "PANIC STOP", TFT_COLOR_WHITE, TFT_COLOR_RED, 2);

    /* Alert card with yellow border */
    tft_fill_rect(4, 42, 120, 70, TFT_COLOR_CARD_BG);
    tft_draw_rect(4, 42, 120, 70, TFT_COLOR_YELLOW);

    const char *lbl =
        s_panic_banner_label[0] ? s_panic_banner_label : "ACTUATOR";
    size_t lbl_len = strlen(lbl);
    uint16_t lbl_x = (lbl_len < 20) ? (uint16_t)((128 - (lbl_len * 6)) / 2) : 6;
    tft_draw_string(lbl_x, 54, lbl, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
    tft_draw_string(10, 72, "FORCE OFF", TFT_COLOR_YELLOW, TFT_COLOR_CARD_BG,
                    2);
    tft_draw_string(13, 96, "SAFETY INTERLOCK", TFT_COLOR_GRAY,
                    TFT_COLOR_CARD_BG, 1);

    /* Bottom countdown pill frame */
    tft_fill_rect(4, 120, 120, 32, TFT_COLOR_DARKGRAY);
    tft_draw_rect(4, 120, 120, 32, TFT_COLOR_ORANGE);
  }

  /* Update countdown text inside bottom pill without full-screen flicker */
  char lock_buf[16];
  snprintf(lock_buf, sizeof(lock_buf), "LOCK: %us", (unsigned)rem_sec);
  tft_fill_rect(6, 124, 116, 24, TFT_COLOR_DARKGRAY);
  size_t len = strlen(lock_buf);
  uint16_t tx = (len < 10) ? (uint16_t)((128 - (len * 12)) / 2) : 8;
  tft_draw_string(tx, 128, lock_buf, TFT_COLOR_ORANGE, TFT_COLOR_DARKGRAY, 2);
}

static void tft_render_status_banner(void) {
  uint16_t hdr_bg =
      s_status_banner_is_error ? TFT_COLOR_RED : TFT_COLOR_DARKGREEN;
  uint16_t border =
      s_status_banner_is_error ? TFT_COLOR_YELLOW : TFT_COLOR_GREEN;
  uint16_t line1_fg =
      s_status_banner_is_error ? TFT_COLOR_YELLOW : TFT_COLOR_GREEN;

  tft_fill_screen(TFT_COLOR_BLACK);
  tft_fill_rect(0, 0, 128, 34, hdr_bg);

  const char *hdr =
      s_status_banner_header[0] ? s_status_banner_header : "STATUS";
  size_t hdr_len = strlen(hdr);
  uint8_t hdr_scale = (hdr_len <= 10) ? 2 : 1;
  uint16_t hdr_x = (hdr_len * 6 * hdr_scale < 128)
                       ? (uint16_t)((128 - (hdr_len * 6 * hdr_scale)) / 2)
                       : 4;
  uint16_t hdr_y = (hdr_scale == 2) ? 9 : 13;
  tft_draw_string(hdr_x, hdr_y, hdr, TFT_COLOR_WHITE, hdr_bg, hdr_scale);

  tft_fill_rect(4, 46, 120, 84, TFT_COLOR_CARD_BG);
  tft_draw_rect(4, 46, 120, 84, border);

  const char *l1 = s_status_banner_line1[0] ? s_status_banner_line1 : "";
  if (l1[0]) {
    size_t l1_len = strlen(l1);
    uint16_t l1_x =
        (l1_len * 6 < 120) ? (uint16_t)((128 - (l1_len * 6)) / 2) : 6;
    tft_draw_string(l1_x, 68, l1, line1_fg, TFT_COLOR_CARD_BG, 1);
  }

  const char *l2 = s_status_banner_line2[0] ? s_status_banner_line2 : "";
  if (l2[0]) {
    size_t l2_len = strlen(l2);
    uint16_t l2_x =
        (l2_len * 6 < 120) ? (uint16_t)((128 - (l2_len * 6)) / 2) : 6;
    tft_draw_string(l2_x, 96, l2, TFT_COLOR_WHITE, TFT_COLOR_CARD_BG, 1);
  }
}

static void tft_screen_task(void *pvParameters) {
  (void)pvParameters;
  ESP_LOGI(TAG,
           "TFT dynamic refresh task started (1s cadence, zero busy-wait).");
  while (1) {
    if (s_tft_available && !s_tft_pause_requested) {
      if (!s_tft_render_mutex ||
          xSemaphoreTake(s_tft_render_mutex, 0) == pdTRUE) {
        if (!s_tft_pause_requested) {
          s_tft_state = TFT_STATE_RENDERING;
          int64_t now_us = esp_timer_get_time();
          if (s_panic_banner_until_us > 0 && now_us < s_panic_banner_until_us) {
            int64_t rem_us = s_panic_banner_until_us - now_us;
            uint32_t rem_sec = (uint32_t)((rem_us + 999999LL) / 1000000LL);
            bool do_full = !s_panic_banner_active || s_panic_banner_redraw;
            s_panic_banner_active = true;
            s_panic_banner_redraw = false;
            s_status_banner_active = false;
            tft_render_panic_banner(rem_sec, do_full);
          } else if (s_status_banner_until_us > 0 &&
                     now_us < s_status_banner_until_us) {
            if (s_panic_banner_active) {
              s_panic_banner_active = false;
              s_panic_banner_until_us = 0;
            }
            if (!s_status_banner_active || s_status_banner_redraw) {
              s_status_banner_active = true;
              s_status_banner_redraw = false;
              tft_render_status_banner();
            }
          } else {
            if (s_panic_banner_active || s_status_banner_active) {
              s_panic_banner_active = false;
              s_panic_banner_until_us = 0;
              s_status_banner_active = false;
              s_status_banner_until_us = 0;
              s_need_full_redraw = true;
            }
            if (s_need_full_redraw) {
              s_need_full_redraw = false;
              ESP_LOGI(TAG, "TFT rendering screen %d (full redraw)",
                       (int)s_current_screen);
              tft_render_current_screen_full();
            } else {
              tft_render_current_screen_dynamic();
            }
          }
          s_tft_state = TFT_STATE_IDLE;
          s_tft_first_frame_done = true;
        }
        if (s_tft_render_mutex) {
          xSemaphoreGive(s_tft_render_mutex);
        }
      }
    }
    ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(1000));
  }
}

void tft_request_refresh(void) {
  if (!s_tft_available)
    return;
  if (s_tft_task_handle) {
    xTaskNotifyGive(s_tft_task_handle);
  }
}

void tft_show_panic_banner(const char *actuator_label, uint32_t lockout_ms) {
  if (!s_tft_available)
    return;
  const char *next_lbl =
      (actuator_label && actuator_label[0]) ? actuator_label : "ACTUATOR";
  bool label_changed = (strncmp(s_panic_banner_label, next_lbl,
                                sizeof(s_panic_banner_label) - 1) != 0);
  if (!s_panic_banner_active || label_changed) {
    strncpy(s_panic_banner_label, next_lbl, sizeof(s_panic_banner_label) - 1);
    s_panic_banner_label[sizeof(s_panic_banner_label) - 1] = '\0';
    s_panic_banner_redraw = true;
  }
  s_panic_banner_until_us =
      esp_timer_get_time() + ((int64_t)lockout_ms * 1000LL);
  if (s_tft_task_handle) {
    xTaskNotifyGive(s_tft_task_handle);
  }
}

void tft_show_status_banner(const char *header, const char *line1,
                            const char *line2, bool is_error,
                            uint32_t duration_ms) {
  if (!s_tft_available)
    return;
  strncpy(s_status_banner_header, (header && header[0]) ? header : "STATUS",
          sizeof(s_status_banner_header) - 1);
  s_status_banner_header[sizeof(s_status_banner_header) - 1] = '\0';
  strncpy(s_status_banner_line1, line1 ? line1 : "",
          sizeof(s_status_banner_line1) - 1);
  s_status_banner_line1[sizeof(s_status_banner_line1) - 1] = '\0';
  strncpy(s_status_banner_line2, line2 ? line2 : "",
          sizeof(s_status_banner_line2) - 1);
  s_status_banner_line2[sizeof(s_status_banner_line2) - 1] = '\0';
  s_status_banner_is_error = is_error;
  s_status_banner_redraw = true;
  s_status_banner_until_us =
      esp_timer_get_time() + ((int64_t)duration_ms * 1000LL);
  if (s_tft_task_handle) {
    xTaskNotifyGive(s_tft_task_handle);
  }
}

void tft_show_screen(tft_screen_id_t screen_id) {
  if (!s_tft_available)
    return;
  s_current_screen = screen_id % TFT_SCREEN_COUNT;
  s_need_full_redraw = true;
  if (s_tft_task_handle) {
    xTaskNotifyGive(s_tft_task_handle);
  }
}

void tft_show_next_screen(void) {
  tft_show_screen((s_current_screen + 1) % TFT_SCREEN_COUNT);
}

tft_screen_id_t tft_get_current_screen(void) { return s_current_screen; }

tft_state_t tft_hal_get_state(void) { return s_tft_state; }

bool tft_hal_wait_idle(uint32_t timeout_ms) {
  if (!s_tft_available)
    return true;
  TickType_t start = xTaskGetTickCount();
  TickType_t limit = pdMS_TO_TICKS(timeout_ms);
  while ((xTaskGetTickCount() - start) < limit) {
    if (s_tft_first_frame_done && s_tft_state == TFT_STATE_IDLE &&
        gpio_get_level((gpio_num_t)PIN_TFT_CS) == 1) {
      return true;
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
  return (s_tft_state == TFT_STATE_IDLE);
}

void tft_hal_pause_and_wait_idle(void) {
  if (s_tft_pause_ctrl_mutex) {
    xSemaphoreTake(s_tft_pause_ctrl_mutex, portMAX_DELAY);
  }
  s_tft_pause_requested = true;
  if (s_tft_pause_depth == 0 && s_tft_render_mutex) {
    /* Blocks until any in-flight TFT render completes and sets TFT_STATE_IDLE
     */
    xSemaphoreTake(s_tft_render_mutex, portMAX_DELAY);
  }
  s_tft_pause_depth++;
  if (s_tft_pause_ctrl_mutex) {
    xSemaphoreGive(s_tft_pause_ctrl_mutex);
  }
}

void tft_hal_pause(void) { tft_hal_pause_and_wait_idle(); }

void tft_hal_resume(void) {
  if (s_tft_pause_ctrl_mutex) {
    xSemaphoreTake(s_tft_pause_ctrl_mutex, portMAX_DELAY);
  }
  if (s_tft_pause_depth > 0) {
    s_tft_pause_depth--;
    if (s_tft_pause_depth == 0) {
      s_tft_pause_requested = false;
      if (s_tft_render_mutex) {
        xSemaphoreGive(s_tft_render_mutex);
      }
    }
  } else {
    s_tft_pause_requested = false;
  }
  if (s_tft_pause_ctrl_mutex) {
    xSemaphoreGive(s_tft_pause_ctrl_mutex);
  }
}

static void tft_run_st7735_init_sequence(void) {
  if (!s_spi_dev)
    return;

  // Cold-Boot Safe Hardware Reset Sequence (extended pulse for external PSU
  // rail rise)
  gpio_set_level((gpio_num_t)PIN_TFT_RST, 1);
  vTaskDelay(pdMS_TO_TICKS(10));
  gpio_set_level((gpio_num_t)PIN_TFT_RST, 0);
  vTaskDelay(pdMS_TO_TICKS(50));
  gpio_set_level((gpio_num_t)PIN_TFT_RST, 1);
  vTaskDelay(pdMS_TO_TICKS(150));

  // ST7735 Initialization Sequence (128x160 resolution)
  esp_err_t init_tx_err = tft_write_cmd(0x01); // Software Reset
  if (init_tx_err != ESP_OK) {
    ESP_LOGE(TAG, "TFT initial SPI cmd 0x01 failed: %s",
             esp_err_to_name(init_tx_err));
  }
  vTaskDelay(pdMS_TO_TICKS(150));

  tft_write_cmd(0x11); // Sleep Out
  vTaskDelay(pdMS_TO_TICKS(150));

  // Frame Rate Control
  tft_write_cmd(0xB1);
  tft_write_data_byte(0x01);
  tft_write_data_byte(0x2C);
  tft_write_data_byte(0x2D);

  tft_write_cmd(0xB2);
  tft_write_data_byte(0x01);
  tft_write_data_byte(0x2C);
  tft_write_data_byte(0x2D);

  tft_write_cmd(0xB3);
  tft_write_data_byte(0x01);
  tft_write_data_byte(0x2C);
  tft_write_data_byte(0x2D);
  tft_write_data_byte(0x01);
  tft_write_data_byte(0x2C);
  tft_write_data_byte(0x2D);

  // Display Inversion Control
  tft_write_cmd(0xB4);
  tft_write_data_byte(0x07);

  // Power Control
  tft_write_cmd(0xC0);
  tft_write_data_byte(0xA2);
  tft_write_data_byte(0x02);
  tft_write_data_byte(0x84);

  tft_write_cmd(0xC1);
  tft_write_data_byte(0xC5);

  tft_write_cmd(0xC2);
  tft_write_data_byte(0x0A);
  tft_write_data_byte(0x00);

  tft_write_cmd(0xC3);
  tft_write_data_byte(0x8A);
  tft_write_data_byte(0x2A);

  tft_write_cmd(0xC4);
  tft_write_data_byte(0x8A);
  tft_write_data_byte(0xEE);

  tft_write_cmd(0xC5); // VCOM Control
  tft_write_data_byte(0x0E);

  tft_write_cmd(0x20); // Display Inversion Off

  // Memory Access Control (Orientation: standard portrait 128x160 with BGR
  // color filter)
  tft_write_cmd(0x36);
  tft_write_data_byte(0xC8);

  // Interface Pixel Format: 16-bit RGB565
  tft_write_cmd(0x3A);
  tft_write_data_byte(0x05);

  // Gamma Curve Adjustments
  tft_write_cmd(0xE0);
  const uint8_t gamma_p[] = {0x02, 0x1C, 0x07, 0x12, 0x37, 0x32, 0x29, 0x2D,
                             0x29, 0x25, 0x2B, 0x39, 0x00, 0x01, 0x03, 0x10};
  tft_write_data(gamma_p, sizeof(gamma_p));

  tft_write_cmd(0xE1);
  const uint8_t gamma_n[] = {0x03, 0x1D, 0x07, 0x06, 0x2E, 0x2C, 0x29, 0x2D,
                             0x2E, 0x2E, 0x37, 0x3F, 0x00, 0x00, 0x02, 0x10};
  tft_write_data(gamma_n, sizeof(gamma_n));

  // Clear full 128x160 GRAM to BLACK BEFORE Display ON so panel never shows
  // blank white
  s_tft_available = true;
  tft_fill_screen(TFT_COLOR_BLACK);

  tft_write_cmd(0x13); // Normal Display Mode On
  vTaskDelay(pdMS_TO_TICKS(10));

  tft_write_cmd(0x29); // Display Main Screen On
  vTaskDelay(pdMS_TO_TICKS(100));
}

esp_err_t tft_hal_init(void) {
#if !FEATURE_TFT_ENABLED
  s_tft_available = false;
  ESP_LOGW(TAG, "TFT_HAL disabled (FEATURE_TFT_ENABLED=0) to keep SPI2_HOST "
                "exclusive for MicroSD.");
  return ESP_OK;
#else
  s_tft_state = TFT_STATE_INITIALIZING;
  s_tft_first_frame_done = false;
  ESP_LOGI(TAG,
           "Initializing ST7735 1.8\" TFT on dedicated SPI3_HOST "
           "(SCK=%d, MOSI=%d, CS=%d, DC=%d, RST=%d)...",
           PIN_TFT_SCK, PIN_TFT_MOSI, PIN_TFT_CS, PIN_TFT_DC, PIN_TFT_RST);

  // 1. Reset & configure DC and RST control GPIOs cleanly
  //    (GPIO 42 is JTAG MTMS by default on ESP32-S3 — gpio_reset_pin detaches
  //    JTAG mux;
  //     PIN_TFT_CS is owned exclusively by ESP-IDF SPI3_HOST master driver)
  gpio_reset_pin((gpio_num_t)PIN_TFT_DC);
  gpio_reset_pin((gpio_num_t)PIN_TFT_RST);
  gpio_config_t io_conf = {.pin_bit_mask =
                               (1ULL << PIN_TFT_DC) | (1ULL << PIN_TFT_RST),
                           .mode = GPIO_MODE_OUTPUT,
                           .pull_up_en = GPIO_PULLUP_DISABLE,
                           .pull_down_en = GPIO_PULLDOWN_DISABLE,
                           .intr_type = GPIO_INTR_DISABLE};
  esp_err_t ret = gpio_config(&io_conf);
  if (ret != ESP_OK) {
    ESP_LOGW(TAG,
             "Failed to configure DC/RST GPIOs: %s. Operating in degraded "
             "headless mode.",
             esp_err_to_name(ret));
    s_tft_available = false;
    return ESP_OK;
  }
  gpio_set_level((gpio_num_t)PIN_TFT_DC, 1);
  gpio_set_level((gpio_num_t)PIN_TFT_RST, 1);

  // 2. Initialize dedicated SPI3_HOST bus for TFT (isolated from MicroSD
  // SPI2_HOST)
  spi_bus_config_t tft_buscfg = {
      .miso_io_num = -1, /* ST7735 is write-only */
      .mosi_io_num = PIN_TFT_MOSI,
      .sclk_io_num = PIN_TFT_SCK,
      .quadwp_io_num = -1,
      .quadhd_io_num = -1,
      .max_transfer_sz = 4096,
  };
  ret = spi_bus_initialize(SPI3_HOST, &tft_buscfg, SPI_DMA_CH_AUTO);
  if (ret != ESP_OK && ret != ESP_ERR_INVALID_STATE) {
    ESP_LOGW(TAG,
             "Failed to initialize SPI3_HOST for TFT: %s. Display degraded.",
             esp_err_to_name(ret));
    s_tft_available = false;
    return ESP_OK;
  }

  // 3. Attach TFT device to dedicated SPI3_HOST bus
  //    Use 1 MHz for maximum signal integrity across GPIO Matrix + jumper wires
  //    (2048-byte DMA batches keep full-screen clear ~330 ms and 1 Hz updates
  //    ~20 ms)
  spi_device_interface_config_t devcfg = {
      .clock_speed_hz = 1 * 1000 * 1000,
      .mode = 0,                  // SPI mode 0
      .spics_io_num = PIN_TFT_CS, // CS pin GPIO 14
      .queue_size = 1, /* polling transmit only, no queued transactions */
      .flags = 0};

  ret = spi_bus_add_device(SPI3_HOST, &devcfg, &s_spi_dev);
  if (ret != ESP_OK) {
    ESP_LOGW(TAG,
             "Failed to attach TFT device to SPI3_HOST: %s. Display "
             "degraded/absent.",
             esp_err_to_name(ret));
    s_tft_available = false;
    return ESP_OK;
  }

  // 4. Run full ST7735 hardware reset + initialization + pre-DISPON black clear
  tft_run_st7735_init_sequence();

  if (!s_tft_render_mutex) {
    s_tft_render_mutex = xSemaphoreCreateMutex();
  }
  if (!s_tft_pause_ctrl_mutex) {
    s_tft_pause_ctrl_mutex = xSemaphoreCreateMutex();
  }
  s_tft_available = true;
  s_tft_state = TFT_STATE_READY;
  s_need_full_redraw = true;
  psram_task_create_pinned(tft_screen_task, "tft_screen_task", 5120, NULL, 2,
                           &s_tft_task_handle, 1);
  ESP_LOGI(TAG, "ST7735 1.8\" TFT SPI display initialized successfully "
                "(128x160). Dynamic refresh task spawned on Core 1.");
  return ESP_OK;
#endif
}
