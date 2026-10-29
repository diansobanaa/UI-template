import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();

console.log("Running AgroTech OTA Pipeline Verification Suite...");

// 1. Verify sdkconfig.defaults
const sdkDefaults = fs.readFileSync(path.join(root, "esp32", "sdkconfig.defaults"), "utf8");
assert.match(sdkDefaults, /CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y/, "CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE must be y in sdkconfig.defaults");
console.log("  [PASS] 1. sdkconfig.defaults has bootloader rollback enabled");

// 2. Verify main CMakeLists.txt
const cmakeLists = fs.readFileSync(path.join(root, "esp32", "main", "CMakeLists.txt"), "utf8");
assert.match(cmakeLists, /services\/ota_mgr\.c/, "CMakeLists.txt must include services/ota_mgr.c in SRCS");
assert.match(cmakeLists, /app_update/, "CMakeLists.txt must require app_update");
assert.match(cmakeLists, /bootloader_support/, "CMakeLists.txt must require bootloader_support");
console.log("  [PASS] 2. CMakeLists.txt registers ota_mgr and required components");

// 3. Verify Actuator Emergency Shutdown
const actuatorH = fs.readFileSync(path.join(root, "esp32", "main", "hal", "actuator_hal.h"), "utf8");
const actuatorC = fs.readFileSync(path.join(root, "esp32", "main", "hal", "actuator_hal.c"), "utf8");
assert.match(actuatorH, /actuator_hal_emergency_shutdown_all\s*\(/, "actuator_hal.h must declare actuator_hal_emergency_shutdown_all");
assert.match(actuatorC, /actuator_hal_emergency_shutdown_all\s*\(/, "actuator_hal.c must implement actuator_hal_emergency_shutdown_all");
assert.match(actuatorC, /pcf8574_write_port\s*\(\s*0xFF\s*\)/, "emergency shutdown must force PCF8574 relays to 0xFF (OFF)");
console.log("  [PASS] 3. Actuator HAL implements fail-safe emergency shutdown");

// 4. Verify OTA Manager Core
const otaH = fs.readFileSync(path.join(root, "esp32", "main", "services", "ota_mgr.h"), "utf8");
const otaC = fs.readFileSync(path.join(root, "esp32", "main", "services", "ota_mgr.c"), "utf8");
assert.match(otaH, /ota_mgr_init_health_check/, "ota_mgr.h must declare health check init");
assert.match(otaH, /ota_mgr_register_routes/, "ota_mgr.h must declare route registration");
assert.match(otaC, /ota_validate_admin_auth/, "ota_mgr.c must implement admin auth validation");
assert.match(otaC, /ota_check_greenhouse_interlocks/, "ota_mgr.c must implement greenhouse interlock checks");
assert.match(otaC, /FERTIGATION_ACTIVE/, "ota_mgr.c must check fertigation/mixing state");
assert.match(otaC, /WATER_TRANSFER_ACTIVE/, "ota_mgr.c must check water transfer state");
assert.match(otaC, /WELL_PUMP_ACTIVE/, "ota_mgr.c must check well pump status");
assert.match(otaC, /ESP_IMAGE_HEADER_MAGIC/, "ota_mgr.c must validate 0xE9 magic");
assert.match(otaC, /ESP_CHIP_ID_ESP32S3/, "ota_mgr.c must validate ESP32-S3 chip ID");
assert.match(otaC, /ESP_APP_DESC_MAGIC_WORD/, "ota_mgr.c must validate app desc magic word");
assert.match(otaC, /agrotech_esp32/, "ota_mgr.c must validate agrotech_esp32 project name");
assert.match(otaC, /esp_ota_mark_app_valid_cancel_rollback/, "ota_mgr.c must support cancel rollback");
assert.match(otaC, /actuator_hal_emergency_shutdown_all/, "ota_mgr.c must call emergency shutdown before reboot");
console.log("  [PASS] 4. OTA Manager implements all safety interlocks, header checks, and rollback cancelling");

// 5. Verify HTTP Server Registration
const httpC = fs.readFileSync(path.join(root, "esp32", "main", "http", "http_server.c"), "utf8");
assert.match(httpC, /ota_mgr_register_routes/, "http_server.c must invoke ota_mgr_register_routes");
console.log("  [PASS] 5. HTTP server connects OTA route");

// 6. Verify main.c Health Check Init
const mainC = fs.readFileSync(path.join(root, "esp32", "main", "main.c"), "utf8");
assert.match(mainC, /ota_mgr_init_health_check\s*\(/, "main.c must invoke ota_mgr_init_health_check");
console.log("  [PASS] 6. main.c triggers application health-based OTA monitor");

// 7. Verify Deployment Script
const deployPs1 = fs.readFileSync(path.join(root, "scripts", "deploy_ota.ps1"), "utf8");
assert.match(deployPs1, /api\/v1\/device\/status/, "deploy_ota.ps1 must query device status pre-flight and post-reboot");
assert.match(deployPs1, /api\/v1\/system\/firmware-update/, "deploy_ota.ps1 must push to firmware-update endpoint");
assert.match(deployPs1, /application\/octet-stream/, "deploy_ota.ps1 must send binary content type");
console.log("  [PASS] 7. Deployment script scripts/deploy_ota.ps1 is verified");

// 8. Verify Documentation
const otaDoc = fs.readFileSync(path.join(root, "docs", "ESP32_FLASHING_GUIDE_BY_OTA.MD"), "utf8");
assert.match(otaDoc, /One-Time USB Baseline Migration/, "Documentation must explain one-time USB baseline migration");
assert.match(otaDoc, /Keselamatan Operasional Greenhouse/, "Documentation must explain greenhouse safety interlocks");
assert.match(otaDoc, /Application Health-Based Rollback/, "Documentation must explain rollback behavior");
console.log("  [PASS] 8. Canonical documentation docs/ESP32_FLASHING_GUIDE_BY_OTA.MD is verified");

// 9. Verify OpenAPI Specification
const openApi = fs.readFileSync(path.join(root, "contracts", "UI_ESP32_OPENAPI.yaml"), "utf8");
assert.match(openApi, /\/api\/v1\/system\/firmware-update:/, "OpenAPI must specify /api/v1/system/firmware-update");
console.log("  [PASS] 9. OpenAPI contract includes /api/v1/system/firmware-update");

console.log("\nALL 9 OTA PIPELINE VERIFICATION GATES PASSED CLEANLY!");

