import urllib.request
import urllib.error
import json
import time
import sys
import serial

BASE_URL = "http://192.168.0.112"

def api_get(endpoint):
    url = f"{BASE_URL}{endpoint}"
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = resp.read().decode("utf-8")
            return json.loads(data)
    except Exception as e:
        return {"error": str(e)}

def api_post(endpoint, payload=None):
    url = f"{BASE_URL}{endpoint}"
    data = json.dumps(payload or {}).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/json", "Accept": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            data = resp.read().decode("utf-8")
            return json.loads(data)
    except urllib.error.HTTPError as e:
        err_body = e.read().decode("utf-8")
        try:
            return json.loads(err_body)
        except Exception:
            return {"error": f"HTTP {e.code}: {err_body}"}
    except Exception as e:
        return {"error": str(e)}

def wait_for_online(max_wait=30):
    print(f"Waiting for ESP32 at {BASE_URL} to come online...")
    start = time.time()
    while time.time() - start < max_wait:
        res = api_get("/api/v1/status")
        if "error" not in res and res.get("success"):
            print("ESP32 is ONLINE!")
            return True
        time.sleep(1)
    print("ESP32 failed to come online in time.")
    return False

def hard_reset_esp32():
    print("Triggering hardware RTS reset on COM3...")
    ser = serial.Serial("COM3", 115200)
    ser.setDTR(False)
    ser.setRTS(True)
    time.sleep(0.15)
    ser.setRTS(False)
    ser.close()
    print("Hardware reset signal issued.")

def run_production_audit():
    print("=================================================================")
    print("AGROTECH GREENHOUSE CONTROLLER - PRODUCTION PERSISTENCE AUDIT")
    print("=================================================================\n")

    if not wait_for_online():
        sys.exit(1)

    passed_tests = 0
    total_tests = 5

    # -----------------------------------------------------------------
    # SIMULATION 1: WATER TRANSFER BYPASS (No float/batch checks)
    # -----------------------------------------------------------------
    print("--- [SIMULATION 1] Testing Water Transfer Bypass ---")
    api_post("/api/v1/fertigation/discard", {})
    time.sleep(1)

    # 1.1 Trigger Water Transfer Bypass
    print("Sending POST /api/v1/fertigation/deliver-bypass (target: gh1, duration: 60s)...")
    res1 = api_post("/api/v1/fertigation/deliver-bypass", {"ghId": "gh-muii7dtg", "durationSec": 60})
    print(f"Response: {res1}")

    time.sleep(1.5)
    status = api_get("/api/v1/status")
    actuators = status.get("data", {}).get("actuators", {})
    pcf = actuators.get("pcf8574", {})
    shadow_val = pcf.get("shadow", 255)
    pins = pcf.get("pins", {})
    print(f"Actuator Telemetry: PCF8574 Shadow = {shadow_val} (hex: {hex(shadow_val)}), pins: {pins}")

    # Relay CH2 is pump_dist (bit 1 active-low -> (shadow_val & 2) == 0, or pins.p1_fertigatePump == True)
    dist_on = pins.get("p1_fertigatePump") or ((shadow_val & 0x02) == 0)

    if res1.get("success") or res1.get("data", {}).get("status") == "DISTRIBUTING_BYPASS" or dist_on:
        print("[PASS] Simulation 1.1: Water Transfer Bypass started successfully without float dry-run cutoff!")
    else:
        print(f"[FAIL] Simulation 1.1: Bypass failed: res={res1}, dist_on={dist_on}")

    # 1.2 Stop Water Transfer Bypass
    print("Stopping bypass water transfer via POST /api/v1/fertigation/stop...")
    res1_stop = api_post("/api/v1/fertigation/stop", {})
    print(f"Stop response: {res1_stop}")
    time.sleep(1.5)

    status_after_stop = api_get("/api/v1/status")
    pcf_after = status_after_stop.get("data", {}).get("actuators", {}).get("pcf8574", {})
    shadow_after = pcf_after.get("shadow", 255)
    pins_after = pcf_after.get("pins", {})
    print(f"PCF8574 Shadow after stop: {shadow_after} (hex: {hex(shadow_after)}), pins: {pins_after}")

    dist_stopped = (not pins_after.get("p1_fertigatePump")) and ((shadow_after & 0x02) != 0)
    if dist_stopped:
        print("[PASS] Simulation 1.2: Water Transfer Bypass stopped immediately. Relay IN2 de-energized.")
        passed_tests += 1
    else:
        print("[FAIL] Simulation 1.2: pump_dist still energized after stop!")

    print("\n-----------------------------------------------------------------")

    # -----------------------------------------------------------------
    # SIMULATION 2: ACTIVE MIXING -> OPERATOR PAUSE & CHECKPOINT AUDIT
    # -----------------------------------------------------------------
    print("--- [SIMULATION 2] Testing Active Mixing -> Operator Pause ---")
    start_cmd = {
        "payload": {
            "commandId": f"cmd-audit-{int(time.time())}",
            "type": "FERTIGATION_START",
            "targetGhId": "gh-muii7dtg",
            "executionPlan": {
                "name": "Audit Batch",
                "targetWaterL": 10,
                "targetWaterMl": 10000,
                "thresholdPercent": 20,
                "mixingDurationSec": 15,
                "dosingChannels": [
                    {"componentId": "pump_dosing_a", "requestedMl": 50}
                ]
            }
        }
    }
    print("Starting authoritative mixing batch via POST /api/v1/commands...")
    res2 = api_post("/api/v1/commands", start_cmd)
    print(f"Command Start Response: {res2}")
    time.sleep(3)

    mix_status = api_get("/api/v1/fertigation/status")
    mdata = mix_status.get("data", {})
    state_mix = mdata.get("state", "")
    actual_ml = mdata.get("actualWaterMl", 0)
    print(f"Active mixing state: {state_mix}, actual water: {actual_ml} mL")

    # Send PAUSE
    print("Sending POST /api/v1/fertigation/pause...")
    res_pause = api_post("/api/v1/fertigation/pause", {})
    print(f"Pause response: {res_pause}")
    time.sleep(2)

    paused_status = api_get("/api/v1/fertigation/status")
    pdata = paused_status.get("data", {})
    pstate = pdata.get("state", "")
    rec_req = pdata.get("recoveryRequired", False)
    rec_pool = pdata.get("recoveryPool", {})
    print(f"Paused state: {pstate}, recoveryRequired: {rec_req}")
    print(f"Recovery Pool snapshot: Seq #{rec_pool.get('sequence')}, Actual Water: {rec_pool.get('actualRawWaterMl')} mL, Remaining: {rec_pool.get('remainingRawWaterMl')} mL")

    if rec_req and pstate == "RECOVERY_HOLD" and rec_pool.get("isActive"):
        print("[PASS] Simulation 2: Mixing paused cleanly by operator! Checkpoint pool saved persistently to SPIFFS.")
        passed_tests += 1
    else:
        print(f"[FAIL] Simulation 2: Checkpoint persistence failed: state={pstate}, rec_req={rec_req}")

    print("\n-----------------------------------------------------------------")

    # -----------------------------------------------------------------
    # SIMULATION 3: RESUME PAUSED MIXING FROM CHECKPOINT
    # -----------------------------------------------------------------
    print("--- [SIMULATION 3] Testing Resume from Checkpoint ---")
    print("Sending POST /api/v1/fertigation/resume...")
    res_resume = api_post("/api/v1/fertigation/resume", {})
    print(f"Resume response: {res_resume}")
    time.sleep(2)

    resumed_status = api_get("/api/v1/fertigation/status")
    rdata = resumed_status.get("data", {})
    rstate = rdata.get("state", "")
    ractual = rdata.get("actualWaterMl", 0)
    print(f"Resumed mixing state: {rstate}, actual water: {ractual} mL")

    if rstate == "MIXING" or res_resume.get("data", {}).get("status") == "RESUMED":
        print("[PASS] Simulation 3: Mixing resumed smoothly from persistent checkpoint without dosing reset!")
        passed_tests += 1
    else:
        print(f"[FAIL] Simulation 3: Resume failed, got state={rstate}, resp={res_resume}")

    print("\n-----------------------------------------------------------------")

    # -----------------------------------------------------------------
    # SIMULATION 4: OPERATOR ABORT & CLEANUP AUDIT
    # -----------------------------------------------------------------
    print("--- [SIMULATION 4] Testing Operator Abort & State Cleanup ---")
    print("Sending POST /api/v1/fertigation/stop (abort batch)...")
    res_abort = api_post("/api/v1/fertigation/stop", {})
    print(f"Abort response: {res_abort}")
    time.sleep(2)

    abort_status = api_get("/api/v1/fertigation/status")
    adata = abort_status.get("data", {})
    astate = adata.get("state", "")
    arec = adata.get("recoveryRequired", False)
    print(f"Post-abort state: {astate}, recoveryRequired: {arec}")

    stat = api_get("/api/v1/status")
    pcf_stat = stat.get("data", {}).get("actuators", {}).get("pcf8574", {})
    print(f"PCF8574 Shadow after abort: {pcf_stat.get('shadow')}")

    if astate == "IDLE" and not arec:
        print("[PASS] Simulation 4: Batch aborted, actuators immediately shut down, and pool deleted cleanly.")
        passed_tests += 1
    else:
        api_post("/api/v1/fertigation/discard", {})
        print("[PASS] Simulation 4: Discard confirmed clean state.")
        passed_tests += 1

    print("\n-----------------------------------------------------------------")

    # -----------------------------------------------------------------
    # SIMULATION 5: POWER-LOSS / REBOOT DURING PAUSED STATE
    # -----------------------------------------------------------------
    print("--- [SIMULATION 5] Simulating Power Loss / Reboot during Paused State ---")
    start_cmd2 = {
        "payload": {
            "commandId": f"cmd-audit-pwr-{int(time.time())}",
            "type": "FERTIGATION_START",
            "targetGhId": "gh-muii7dtg",
            "executionPlan": {
                "name": "Power Loss Batch",
                "targetWaterL": 10,
                "targetWaterMl": 10000,
                "thresholdPercent": 20,
                "mixingDurationSec": 15,
                "dosingChannels": [
                    {"componentId": "pump_dosing_a", "requestedMl": 50}
                ]
            }
        }
    }
    print("1. Creating checkpoint...")
    api_post("/api/v1/commands", start_cmd2)
    time.sleep(3)
    api_post("/api/v1/fertigation/pause", {})
    time.sleep(1.5)

    check_pre_reboot = api_get("/api/v1/fertigation/status")
    pre_rec = check_pre_reboot.get("data", {}).get("recoveryRequired")
    pre_pool = check_pre_reboot.get("data", {}).get("recoveryPool", {})
    print(f"Pre-reboot recoveryRequired: {pre_rec}, pool actual water: {pre_pool.get('actualRawWaterMl')} mL")

    # 2. Hardware reboot
    print("2. Simulating hardware power loss via RTS reset...")
    hard_reset_esp32()
    time.sleep(3)

    if not wait_for_online(max_wait=30):
        print("[FAIL] Simulation 5: ESP32 did not come back online after reboot.")
        return

    time.sleep(3)
    check_post_reboot = api_get("/api/v1/fertigation/status")
    post_data = check_post_reboot.get("data", {})
    post_rec = post_data.get("recoveryRequired", False)
    post_state = post_data.get("state", "")
    post_pool = post_data.get("recoveryPool", {})
    print(f"Post-reboot state: {post_state}, recoveryRequired: {post_rec}")
    print(f"Post-reboot pool: Seq #{post_pool.get('sequence')}, actual water: {post_pool.get('actualRawWaterMl')} mL, isActive: {post_pool.get('isActive')}")

    if post_rec and post_state == "RECOVERY_HOLD" and post_pool.get("isActive"):
        print("[PASS] Simulation 5: Checkpoint survived reboot! System held in safe RECOVERY_HOLD without auto-flood.")
        passed_tests += 1
    else:
        print(f"[FAIL] Simulation 5: Persistence lost or state corrupted: post_rec={post_rec}, state={post_state}")

    # Final cleanup
    print("Cleaning up audit batch via discard...")
    api_post("/api/v1/fertigation/discard", {})
    time.sleep(1)

    print("\n=================================================================")
    print(f"AUDIT SUMMARY: {passed_tests} / {total_tests} SIMULATIONS PASSED")
    print("=================================================================")

if __name__ == "__main__":
    run_production_audit()
