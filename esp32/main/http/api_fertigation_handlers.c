#include "http_server.h"
#include "services/fertigation_mgr.h"
#include "services/transfer_mgr.h"
#include "services/command_mgr.h"
#include "services/scheduler.h"
#include "storage/storage_mgr.h"
#include "services/safety_monitor.h"
#include "hal/sensor_hal.h"
#include "hal/actuator_hal.h"
#include "cJSON.h"
#include <string.h>
#include <stdlib.h>
#include "esp_timer.h"

static esp_err_t start_handler(httpd_req_t *req){
    if(http_check_auth(req)!=ESP_OK)return ESP_OK;
    cJSON *body=NULL; if(http_parse_json_body(req,&body)!=ESP_OK||!body){http_send_error(req,422,"VALIDATION_FAILED","Invalid JSON",NULL);return ESP_FAIL;}
    cJSON *payload=cJSON_GetObjectItem(body,"payload"); cJSON *target=payload?payload:body;
    cJSON *gh=cJSON_GetObjectItem(target,"ghId"); cJSON *cid=cJSON_GetObjectItem(target,"commandId");
    const system_storage_state_t *ss=storage_mgr_get_state();
    /* STACK-FIX: command_item_t is ~6.5KB. Heap-allocate to avoid httpd stack overflow. */
    command_item_t *cmd = calloc(1, sizeof(command_item_t));
    if(!cmd){cJSON_Delete(body);http_send_error(req,500,"NO_MEM","Out of memory for command",NULL);return ESP_FAIL;}
    if(cid&&cJSON_IsString(cid)&&cid->valuestring[0]) strncpy(cmd->command_id,cid->valuestring,sizeof(cmd->command_id)-1); else snprintf(cmd->command_id,sizeof(cmd->command_id),"fert-%llu",(unsigned long long)(esp_timer_get_time()));
    cmd->type=CMD_TYPE_FERTIGATION_BATCH; cmd->param_on=true; strncpy(cmd->source,"HTTP",sizeof(cmd->source)-1);
    if(ss){strncpy(cmd->target_complex_id,ss->complex_id,sizeof(cmd->target_complex_id)-1);cmd->configuration_version=ss->config_version;}
    if(gh&&cJSON_IsString(gh))strncpy(cmd->target_gh_id,gh->valuestring,sizeof(cmd->target_gh_id)-1);
    char *serialized=cJSON_PrintUnformatted(target); if(!serialized){free(cmd);cJSON_Delete(body);http_send_error(req,500,"NO_MEM","Unable to serialize fertigation command.",NULL);return ESP_FAIL;}
    strncpy(cmd->fertigation_payload_json,serialized,sizeof(cmd->fertigation_payload_json)-1); cmd->fertigation_payload_json[sizeof(cmd->fertigation_payload_json)-1]='\0'; free(serialized); cJSON_Delete(body);
    command_item_t *receipt = calloc(1, sizeof(command_item_t));
    if(!receipt){free(cmd);http_send_error(req,500,"NO_MEM","Out of memory for receipt",NULL);return ESP_FAIL;}
    esp_err_t err=command_mgr_submit(cmd,receipt);
    if(err!=ESP_OK){http_send_error(req,err==ESP_ERR_INVALID_STATE?409:422,"FERTIGATION_START_REJECTED",receipt->message[0]?receipt->message:"Fertigation command rejected by local validation.",NULL);free(receipt);free(cmd);return ESP_FAIL;}
    cJSON *out=cJSON_CreateObject(); cJSON_AddStringToObject(out,"status",receipt->status==CMD_STATUS_RUNNING?"RUNNING":"ACCEPTED"); cJSON_AddStringToObject(out,"commandId",receipt->command_id); cJSON_AddStringToObject(out,"resultCode",receipt->result_code); free(receipt);free(cmd); return http_send_enveloped_response(req,202,NULL,out);
}

static const char *transfer_stop_reason_to_str(transfer_stop_reason_t r) {
    switch (r) {
        case TRANSFER_STOP_FLOAT_EMPTY: return "FLOAT_EMPTY";
        case TRANSFER_STOP_TARGET_VOLUME: return "TARGET_VOLUME";
        case TRANSFER_STOP_MAX_DURATION: return "MAX_DURATION";
        case TRANSFER_STOP_MANUAL_ABORT: return "MANUAL_ABORT";
        case TRANSFER_STOP_SAFETY_FAULT: return "SAFETY_FAULT";
        case TRANSFER_STOP_ACTUATOR_ERROR: return "ACTUATOR_ERROR";
        default: return "";
    }
}

static void attach_queue_and_today_schedule(cJSON *out) {
    if (!out) return;
    cJSON *qb = cJSON_GetObjectItem(out, "queuedBatches");
    if (!qb) qb = cJSON_AddArrayToObject(out, "queuedBatches");
    else {
        while (cJSON_GetArraySize(qb) > 0) cJSON_DeleteItemFromArray(qb, 0);
    }

    dosing_queue_entry_t *q_entries = (dosing_queue_entry_t *)malloc(sizeof(dosing_queue_entry_t) * 16);
    size_t q_count = 0;
    if (q_entries && scheduler_get_dosing_queue(q_entries, 16, &q_count) == ESP_OK) {
        for (size_t i = 0; i < q_count; i++) {
            cJSON *qi = cJSON_CreateObject();
            cJSON_AddStringToObject(qi, "queueId", q_entries[i].queue_id);
            cJSON_AddStringToObject(qi, "batchId", q_entries[i].batch_id);
            cJSON_AddStringToObject(qi, "ghId", q_entries[i].gh_id);
            cJSON_AddStringToObject(qi, "scheduleId", q_entries[i].schedule_id);
            cJSON_AddStringToObject(qi, "occurrenceId", q_entries[i].occurrence_id);
            const char *qst = "PENDING";
            if (q_entries[i].state == QUEUE_STATE_ACTIVE) qst = "ACTIVE";
            else if (q_entries[i].state == QUEUE_STATE_COMPLETED) qst = "COMPLETED";
            else if (q_entries[i].state == QUEUE_STATE_FAILED) qst = "FAILED";
            cJSON_AddStringToObject(qi, "status", qst);
            cJSON_AddNumberToObject(qi, "state", (double)q_entries[i].state);
            if (q_entries[i].error_code[0]) {
                cJSON_AddStringToObject(qi, "errorCode", q_entries[i].error_code);
            }
            cJSON_AddItemToArray(qb, qi);
        }
    }
    if (q_entries) free(q_entries);

    today_occurrence_t *occs = malloc(sizeof(today_occurrence_t) * 32);
    size_t occ_count = 0;
    if (occs && scheduler_get_today_occurrences(occs, 32, &occ_count) == ESP_OK) {
        cJSON *ts = cJSON_GetObjectItem(out, "todaySchedule");
        if (!ts) ts = cJSON_AddArrayToObject(out, "todaySchedule");
        else {
            while (cJSON_GetArraySize(ts) > 0) cJSON_DeleteItemFromArray(ts, 0);
        }
        for (size_t i = 0; i < occ_count; i++) {
            cJSON *item = cJSON_CreateObject();
            cJSON_AddStringToObject(item, "occurrenceId", occs[i].occurrence_id);
            cJSON_AddStringToObject(item, "scheduleId", occs[i].schedule_id);
            cJSON_AddStringToObject(item, "complexId", occs[i].complex_id);
            cJSON_AddStringToObject(item, "ghId", occs[i].gh_id);
            cJSON_AddNumberToObject(item, "scheduledTimestamp", (double)occs[i].scheduled_timestamp);
            const char *act_str = "FERTIGATION";
            if (occs[i].action[0]) {
                act_str = occs[i].action;
            } else if (strstr(occs[i].occurrence_id, "-mix-") != NULL ||
                       strstr(occs[i].schedule_id, "mix-") != NULL) {
                act_str = "MIXING";
            }
            cJSON_AddStringToObject(item, "action", act_str);
            cJSON_AddStringToObject(item, "scheduleAction", act_str);
            if (occs[i].linked_schedule_id[0]) {
                cJSON_AddStringToObject(item, "linkedScheduleId", occs[i].linked_schedule_id);
            }
            if (occs[i].paired_fertigation_ts > 0) {
                cJSON_AddNumberToObject(item, "pairedFertigationTimestamp", (double)occs[i].paired_fertigation_ts);
            }
            const char *st_str = "PENDING";
            if (occs[i].state == OCC_STATE_PREPARING) st_str = "PREPARING";
            else if (occs[i].state == OCC_STATE_WAITING_BATCH) st_str = "WAITING_BATCH";
            else if (occs[i].state == OCC_STATE_READY_TO_SEND) st_str = "READY_TO_SEND";
            else if (occs[i].state == OCC_STATE_DISTRIBUTING) st_str = "DISTRIBUTING";
            else if (occs[i].state == OCC_STATE_COMPLETED) st_str = "COMPLETED";
            else if (occs[i].state == OCC_STATE_FAILED) st_str = "FAILED";
            else if (occs[i].state == OCC_STATE_AWAITING_DECISION) st_str = "AWAITING_DECISION";
            cJSON_AddStringToObject(item, "status", st_str);
            cJSON_AddStringToObject(item, "queueId", occs[i].queue_id);
            cJSON_AddStringToObject(item, "batchId", occs[i].batch_id);
            if (occs[i].error_code[0]) {
                cJSON_AddStringToObject(item, "errorCode", occs[i].error_code);
            }
            if (occs[i].affected_component_id[0]) {
                cJSON_AddStringToObject(item, "affectedComponent", occs[i].affected_component_id);
            }
            if (occs[i].target_water_ml > 0) {
                cJSON_AddNumberToObject(item, "targetWaterMl", (double)occs[i].target_water_ml);
                cJSON_AddNumberToObject(item, "targetWaterL", (double)(occs[i].target_water_ml / 1000.0));
            }
            if (occs[i].dosing_a_ml > 0) {
                cJSON_AddNumberToObject(item, "dosingAml", (double)occs[i].dosing_a_ml);
            }
            if (occs[i].dosing_b_ml > 0) {
                cJSON_AddNumberToObject(item, "dosingBml", (double)occs[i].dosing_b_ml);
            }
            if (occs[i].threshold_percent > 0) {
                cJSON_AddNumberToObject(item, "thresholdPercent", (double)occs[i].threshold_percent);
            }
            if (occs[i].post_mix_duration_sec > 0) {
                cJSON_AddNumberToObject(item, "postMixDurationSec", (double)occs[i].post_mix_duration_sec);
            }
            if (occs[i].actual_water_ml > 0 || occs[i].volume_measured) {
                cJSON_AddNumberToObject(item, "actualWaterMl", (double)occs[i].actual_water_ml);
                cJSON_AddBoolToObject(item, "volumeMeasured", occs[i].volume_measured);
            } else {
                cJSON_AddBoolToObject(item, "volumeMeasured", false);
            }
            if (occs[i].actual_duration_sec > 0) {
                cJSON_AddNumberToObject(item, "actualDurationSec", (double)occs[i].actual_duration_sec);
            }
            if (occs[i].completed_timestamp > 0) {
                cJSON_AddNumberToObject(item, "completedTimestamp", (double)occs[i].completed_timestamp);
            }
            if (occs[i].schedule_name[0]) {
                cJSON_AddStringToObject(item, "scheduleName", occs[i].schedule_name);
                cJSON_AddStringToObject(item, "name", occs[i].schedule_name);
                cJSON_AddStringToObject(item, "recipeName", occs[i].schedule_name);
            }
            mixing_tank_state_t t_st = fertigation_mgr_get_mixing_tank_state(occs[i].gh_id);
            cJSON_AddStringToObject(item, "mixingTankState", fertigation_mgr_mixing_tank_state_to_str(t_st));
            cJSON_AddItemToArray(ts, item);
        }
    }
    if (occs) free(occs);

    delivery_slot_t *dslots = (delivery_slot_t *)malloc(sizeof(delivery_slot_t) * FERT_MAX_DELIVERY_SLOTS);
    size_t dslot_count = 0;
    if (dslots && fertigation_mgr_get_delivery_slots(dslots, FERT_MAX_DELIVERY_SLOTS, &dslot_count) == ESP_OK) {
        cJSON *ds_arr = cJSON_GetObjectItem(out, "activeDeliveries");
        if (!ds_arr) ds_arr = cJSON_AddArrayToObject(out, "activeDeliveries");
        else {
            while (cJSON_GetArraySize(ds_arr) > 0) cJSON_DeleteItemFromArray(ds_arr, 0);
        }
        for (size_t i = 0; i < dslot_count; i++) {
            cJSON *ds_item = cJSON_CreateObject();
            cJSON_AddStringToObject(ds_item, "ghId", dslots[i].gh_id);
            cJSON_AddStringToObject(ds_item, "occurrenceId", dslots[i].occurrence_id);
            cJSON_AddStringToObject(ds_item, "batchId", dslots[i].batch_id);
            if (dslots[i].schedule_id[0]) {
                cJSON_AddStringToObject(ds_item, "scheduleId", dslots[i].schedule_id);
            }
            if (dslots[i].schedule_name[0]) {
                cJSON_AddStringToObject(ds_item, "scheduleName", dslots[i].schedule_name);
            }
            const char *st = "IDLE";
            if (dslots[i].state == DELIVERY_SLOT_READY_TO_SEND) st = "READY_TO_SEND";
            else if (dslots[i].state == DELIVERY_SLOT_DISTRIBUTING) st = "DISTRIBUTING";
            else if (dslots[i].state == DELIVERY_SLOT_COMPLETE) st = "COMPLETED";
            else if (dslots[i].state == DELIVERY_SLOT_FAULTED) st = "FAILED";
            cJSON_AddStringToObject(ds_item, "status", st);
            cJSON_AddStringToObject(ds_item, "deliveryPumpId", dslots[i].delivery_pump_id);
            if (dslots[i].fault[0]) {
                cJSON_AddStringToObject(ds_item, "fault", dslots[i].fault);
            }
            if (dslots[i].completed_at_ms > 0) {
                cJSON_AddNumberToObject(ds_item, "completedAtMs", (double)dslots[i].completed_at_ms);
            }
            if (dslots[i].delivery_target_ml > 0) {
                cJSON_AddNumberToObject(ds_item, "deliveryTargetMl", (double)dslots[i].delivery_target_ml);
                cJSON_AddNumberToObject(ds_item, "targetWaterL", (double)(dslots[i].delivery_target_ml / 1000.0));
            }
            if (dslots[i].dosing_a_ml > 0) {
                cJSON_AddNumberToObject(ds_item, "dosingAml", (double)dslots[i].dosing_a_ml);
            }
            if (dslots[i].dosing_b_ml > 0) {
                cJSON_AddNumberToObject(ds_item, "dosingBml", (double)dslots[i].dosing_b_ml);
            }
            if (dslots[i].threshold_percent > 0) {
                cJSON_AddNumberToObject(ds_item, "thresholdPercent", (double)dslots[i].threshold_percent);
            }
            if (dslots[i].post_mix_duration_sec > 0) {
                cJSON_AddNumberToObject(ds_item, "postMixDurationSec", (double)dslots[i].post_mix_duration_sec);
            }
            if (dslots[i].scheduled_fertigation_ts > 0) {
                cJSON_AddNumberToObject(ds_item, "scheduledFertigationTimestamp", (double)dslots[i].scheduled_fertigation_ts);
            }
            if (dslots[i].actual_raw_water_ml > 0 || dslots[i].raw_volume_measured) {
                cJSON_AddNumberToObject(ds_item, "actualRawWaterMl", (double)dslots[i].actual_raw_water_ml);
            }
            cJSON_AddBoolToObject(ds_item, "rawVolumeMeasured", dslots[i].raw_volume_measured);
            if (dslots[i].mixing_duration_sec > 0) {
                cJSON_AddNumberToObject(ds_item, "mixingDurationSec", (double)dslots[i].mixing_duration_sec);
            }

            transfer_slot_status_t tr_st = {0};
            if (transfer_mgr_get_gh_status(dslots[i].gh_id, &tr_st) == ESP_OK) {
                cJSON_AddBoolToObject(ds_item, "transferActive", tr_st.active);
                if (tr_st.elapsed_sec > 0) {
                    cJSON_AddNumberToObject(ds_item, "elapsedSec", (double)tr_st.elapsed_sec);
                }
                if (tr_st.delivered_volume_ml > 0 || tr_st.volume_measured) {
                    cJSON_AddNumberToObject(ds_item, "deliveredVolumeMl", (double)tr_st.delivered_volume_ml);
                }
                cJSON_AddBoolToObject(ds_item, "volumeMeasured", tr_st.volume_measured);
                if (tr_st.target_volume_ml > 0 && dslots[i].delivery_target_ml <= 0) {
                    cJSON_AddNumberToObject(ds_item, "deliveryTargetMl", (double)tr_st.target_volume_ml);
                }
                if (tr_st.started_at > 0) {
                    cJSON_AddNumberToObject(ds_item, "startedAt", (double)tr_st.started_at);
                }
                const char *sr_str = transfer_stop_reason_to_str(tr_st.stop_reason);
                if (sr_str && sr_str[0]) {
                    cJSON_AddStringToObject(ds_item, "stopReason", sr_str);
                }
                if (tr_st.error_code[0]) {
                    cJSON_AddStringToObject(ds_item, "errorCode", tr_st.error_code);
                }
            }

            mixing_tank_state_t dt_st = fertigation_mgr_get_mixing_tank_state(dslots[i].gh_id);
            cJSON_AddStringToObject(ds_item, "mixingTankState", fertigation_mgr_mixing_tank_state_to_str(dt_st));
            cJSON_AddItemToArray(ds_arr, ds_item);
        }
    }
    if (dslots) free(dslots);
    cJSON_AddBoolToObject(out, "dailyTriggerExecuted", scheduler_is_daily_triggered_today());
}

static esp_err_t status_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *out = NULL;
    if (fertigation_mgr_get_active_snapshot(&out) != ESP_OK || !out) {
        http_send_error(req, 500, "FERTIGATION_STATUS_FAILED", "Unable to read fertigation state.", NULL);
        return ESP_FAIL;
    }
    attach_queue_and_today_schedule(out);

    // ITEM-4: Wire dailyStats to /fertigation/status response.
    // Firmware has fertigation_mgr_get_daily_stats() (fertigation_mgr.h:152)
    // but it wasn't exposed via HTTP. Web UI TodayFertigationStatsCard was
    // computing client-side approximation; now it can use authoritative data.
    fertigation_daily_stats_t stats = {0};
    if (fertigation_mgr_get_daily_stats(&stats) == ESP_OK) {
        cJSON *ds = cJSON_AddObjectToObject(out, "dailyStats");
        cJSON_AddNumberToObject(ds, "runCountToday", stats.run_count_today);
        cJSON_AddNumberToObject(ds, "deliveredLitersToday", stats.delivered_liters_today);
        cJSON_AddNumberToObject(ds, "targetLitersToday", stats.target_liters_today);
    }

    return http_send_enveloped_response(req, 200, NULL, out);
}

static esp_err_t queue_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *out = cJSON_CreateObject();
    if (!out) {
        http_send_error(req, 500, "NO_MEM", "Out of memory", NULL);
        return ESP_FAIL;
    }
    cJSON *active_batch = NULL;
    if (fertigation_mgr_get_active_snapshot(&active_batch) == ESP_OK && active_batch) {
        cJSON_AddItemToObject(out, "activeBatch", active_batch);
    }
    attach_queue_and_today_schedule(out);

    // ITEM-4: Wire dailyStats to /fertigation/queue response too (same data).
    fertigation_daily_stats_t stats = {0};
    if (fertigation_mgr_get_daily_stats(&stats) == ESP_OK) {
        cJSON *ds = cJSON_AddObjectToObject(out, "dailyStats");
        cJSON_AddNumberToObject(ds, "runCountToday", stats.run_count_today);
        cJSON_AddNumberToObject(ds, "deliveredLitersToday", stats.delivered_liters_today);
        cJSON_AddNumberToObject(ds, "targetLitersToday", stats.target_liters_today);
    }

    return http_send_enveloped_response(req, 200, NULL, out);
}

static esp_err_t deliver_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *body = NULL;
    if (http_parse_json_body(req, &body) != ESP_OK || !body) {
        http_send_error(req, 422, "VALIDATION_FAILED", "Invalid JSON", NULL);
        return ESP_FAIL;
    }
    cJSON *payload = cJSON_GetObjectItem(body, "payload");
    cJSON *target = payload ? payload : body;
    cJSON *gh = cJSON_GetObjectItem(target, "ghId");
    if (!gh) gh = cJSON_GetObjectItem(target, "targetGhId");
    cJSON *occ = cJSON_GetObjectItem(target, "occurrenceId");
    cJSON *dur = cJSON_GetObjectItem(target, "durationSec");
    bool bypass = cJSON_IsTrue(cJSON_GetObjectItem(target, "bypass")) ||
                  cJSON_IsTrue(cJSON_GetObjectItem(target, "bypassChecks")) ||
                  cJSON_IsTrue(cJSON_GetObjectItem(target, "force"));
    const char *gh_id = (gh && cJSON_IsString(gh)) ? gh->valuestring : NULL;
    const char *occ_id = (occ && cJSON_IsString(occ)) ? occ->valuestring : NULL;
    uint32_t duration_sec = (dur && cJSON_IsNumber(dur)) ? (uint32_t)dur->valueint : 300;

    esp_err_t err;
    if (bypass) {
        err = fertigation_mgr_trigger_distribution_bypass(gh_id, duration_sec);
    } else {
        err = fertigation_mgr_trigger_distribution(gh_id, occ_id);
    }
    cJSON_Delete(body);
    if (err != ESP_OK) {
        http_send_error(req, err == ESP_ERR_NOT_FOUND ? 404 : 409, "DISTRIBUTION_FAILED",
                        bypass ? "Failed to start bypass distribution." : "No batch in MIX_READY state found to distribute.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", bypass ? "DISTRIBUTING_BYPASS" : "DISTRIBUTING");
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t deliver_bypass_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    const char *gh_id = NULL;
    uint32_t duration_sec = 300;
    cJSON *body = NULL;
    if (req->content_len > 0 && http_parse_json_body(req, &body) == ESP_OK && body) {
        cJSON *payload = cJSON_GetObjectItem(body, "payload");
        cJSON *target = payload ? payload : body;
        cJSON *gh = cJSON_GetObjectItem(target, "ghId");
        if (!gh) gh = cJSON_GetObjectItem(target, "targetGhId");
        if (gh && cJSON_IsString(gh)) gh_id = gh->valuestring;
        cJSON *dur = cJSON_GetObjectItem(target, "durationSec");
        if (dur && cJSON_IsNumber(dur) && dur->valueint > 0) duration_sec = (uint32_t)dur->valueint;
        cJSON_Delete(body);
    }
    esp_err_t err = fertigation_mgr_trigger_distribution_bypass(gh_id, duration_sec);
    if (err != ESP_OK) {
        http_send_error(req, 409, "DISTRIBUTION_BYPASS_FAILED", "Failed to start bypass distribution.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "DISTRIBUTING_BYPASS");
    cJSON_AddNumberToObject(o, "durationSec", duration_sec);
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t stop_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    char gh_id_buf[32] = {0};
    char batch_id_buf[48] = {0};
    char occ_id_buf[64] = {0};

    if (req && req->content_len > 0) {
        cJSON *body = NULL;
        if (http_parse_json_body(req, &body) == ESP_OK && body) {
            cJSON *payload = cJSON_GetObjectItem(body, "payload");
            cJSON *target = payload ? payload : body;
            cJSON *gh = cJSON_GetObjectItem(target, "ghId");
            if (!gh) gh = cJSON_GetObjectItem(target, "targetGhId");
            if (gh && cJSON_IsString(gh) && gh->valuestring[0]) {
                strncpy(gh_id_buf, gh->valuestring, sizeof(gh_id_buf) - 1);
            }
            cJSON *bat = cJSON_GetObjectItem(target, "batchId");
            if (!bat) bat = cJSON_GetObjectItem(target, "targetBatchId");
            if (bat && cJSON_IsString(bat) && bat->valuestring[0]) {
                strncpy(batch_id_buf, bat->valuestring, sizeof(batch_id_buf) - 1);
            }
            cJSON *occ = cJSON_GetObjectItem(target, "occurrenceId");
            if (!occ) occ = cJSON_GetObjectItem(target, "targetOccId");
            if (occ && cJSON_IsString(occ) && occ->valuestring[0]) {
                strncpy(occ_id_buf, occ->valuestring, sizeof(occ_id_buf) - 1);
            }
            cJSON_Delete(body);
        }
    }

    const char *gh_id = gh_id_buf[0] ? gh_id_buf : NULL;
    const char *batch_id = batch_id_buf[0] ? batch_id_buf : NULL;
    const char *occurrence_id = occ_id_buf[0] ? occ_id_buf : NULL;

    esp_err_t err = fertigation_mgr_cancel_target(gh_id, batch_id, occurrence_id);
    if (err != ESP_OK) {
        http_send_error(req, 409, "FERTIGATION_STOP_FAILED", "Fertigation is not in a stoppable state.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "CANCELLED");
    cJSON_AddStringToObject(o, "state", "IDLE");
    if (gh_id) cJSON_AddStringToObject(o, "ghId", gh_id);
    if (batch_id) cJSON_AddStringToObject(o, "batchId", batch_id);
    if (occurrence_id) cJSON_AddStringToObject(o, "occurrenceId", occurrence_id);
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t pause_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    if (req && req->content_len > 0) {
        cJSON *drain = NULL;
        (void)http_parse_json_body(req, &drain);
        if (drain) cJSON_Delete(drain);
    }
    esp_err_t err = fertigation_mgr_pause();
    if (err == ESP_ERR_INVALID_STATE) {
        http_send_error(req, 409, "NOT_IN_MIXING_STATE", "Fertigation is not in MIXING state to pause.", NULL);
        return ESP_FAIL;
    }
    if (err != ESP_OK) {
        http_send_error(req, 422, "FERTIGATION_PAUSE_FAILED", "Unable to pause fertigation batch.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "PAUSED");
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t resume_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    if (req && req->content_len > 0) {
        cJSON *drain = NULL;
        (void)http_parse_json_body(req, &drain);
        if (drain) cJSON_Delete(drain);
    }
    esp_err_t err = fertigation_mgr_resume();
    if (err == ESP_ERR_INVALID_STATE) {
        http_send_error(req, 409, "NOT_IN_RECOVERY_HOLD", "Fertigation is not in RECOVERY_HOLD state to resume.", NULL);
        return ESP_FAIL;
    }
    if (err != ESP_OK) {
        http_send_error(req, 422, "FERTIGATION_RESUME_FAILED", "Unable to resume fertigation batch.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "RESUMED");
    cJSON_AddStringToObject(o, "state", "MIXING");
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t discard_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    char gh_id_buf[32] = {0};
    char batch_id_buf[48] = {0};
    char occ_id_buf[64] = {0};
    char reason_buf[48] = {0};

    if (req && req->content_len > 0) {
        cJSON *body = NULL;
        if (http_parse_json_body(req, &body) == ESP_OK && body) {
            cJSON *payload = cJSON_GetObjectItem(body, "payload");
            cJSON *target = payload ? payload : body;
            cJSON *gh = cJSON_GetObjectItem(target, "ghId");
            if (!gh) gh = cJSON_GetObjectItem(target, "targetGhId");
            if (gh && cJSON_IsString(gh) && gh->valuestring[0]) {
                strncpy(gh_id_buf, gh->valuestring, sizeof(gh_id_buf) - 1);
            }
            cJSON *bat = cJSON_GetObjectItem(target, "batchId");
            if (!bat) bat = cJSON_GetObjectItem(target, "targetBatchId");
            if (bat && cJSON_IsString(bat) && bat->valuestring[0]) {
                strncpy(batch_id_buf, bat->valuestring, sizeof(batch_id_buf) - 1);
            }
            cJSON *occ = cJSON_GetObjectItem(target, "occurrenceId");
            if (!occ) occ = cJSON_GetObjectItem(target, "targetOccId");
            if (occ && cJSON_IsString(occ) && occ->valuestring[0]) {
                strncpy(occ_id_buf, occ->valuestring, sizeof(occ_id_buf) - 1);
            }
            cJSON *rsn = cJSON_GetObjectItem(target, "reason");
            if (rsn && cJSON_IsString(rsn) && rsn->valuestring[0]) {
                strncpy(reason_buf, rsn->valuestring, sizeof(reason_buf) - 1);
            }
            cJSON_Delete(body);
        }
    }

    const char *gh_id = gh_id_buf[0] ? gh_id_buf : NULL;
    const char *batch_id = batch_id_buf[0] ? batch_id_buf : NULL;
    const char *occurrence_id = occ_id_buf[0] ? occ_id_buf : NULL;
    const char *reason = reason_buf[0] ? reason_buf : "DISCARDED_BY_OPERATOR";

    esp_err_t err = fertigation_mgr_discard_target(gh_id, batch_id, occurrence_id, reason);
    if (err != ESP_OK) {
        http_send_error(req, 422, "FERTIGATION_DISCARD_FAILED", "Unable to discard fertigation batch.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "DISCARDED");
    cJSON_AddStringToObject(o, "state", "IDLE");
    if (gh_id) cJSON_AddStringToObject(o, "ghId", gh_id);
    if (batch_id) cJSON_AddStringToObject(o, "batchId", batch_id);
    if (occurrence_id) cJSON_AddStringToObject(o, "occurrenceId", occurrence_id);
    return http_send_enveloped_response(req, 200, NULL, o);
}

static esp_err_t priming_test_handler(httpd_req_t *req) {
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    if (scheduler_is_mixing_running()) {
        http_send_error(req, 409, "MIXING_IN_PROGRESS", "Tidak dapat menjalankan uji aliran saat proses peracikan aktif.", NULL);
        return ESP_FAIL;
    }

    uint32_t duration_ms = 5000;
    cJSON *body = NULL;
    if (http_parse_json_body(req, &body) == ESP_OK && body) {
        cJSON *dur = cJSON_GetObjectItem(body, "durationMs");
        if (dur && cJSON_IsNumber(dur) && dur->valueint >= 1000 && dur->valueint <= 15000) {
            duration_ms = (uint32_t)dur->valueint;
        }
        cJSON_Delete(body);
    }

    sensor_readings_t start_readings = {0};
    (void)sensor_hal_get_readings(&start_readings);
    uint32_t start_flow_ml = start_readings.total_ml_raw_zjb1;

    esp_err_t acq_err = actuator_hal_acquire_component("pump_submersible", ACTUATOR_OWNER_MANUAL);
    if (acq_err != ESP_OK) {
        (void)actuator_hal_acquire(ACTUATOR_RAW_SUBMERSIBLE, ACTUATOR_OWNER_MANUAL);
    }
    (void)actuator_hal_set_by_component_id("pump_submersible", true);

    vTaskDelay(pdMS_TO_TICKS(duration_ms));

    (void)actuator_hal_set_by_component_id("pump_submersible", false);
    (void)actuator_hal_release_component("pump_submersible", ACTUATOR_OWNER_MANUAL);
    (void)actuator_hal_release(ACTUATOR_RAW_SUBMERSIBLE, ACTUATOR_OWNER_MANUAL);

    sensor_readings_t end_readings = {0};
    (void)sensor_hal_get_readings(&end_readings);
    uint32_t end_flow_ml = end_readings.total_ml_raw_zjb1;
    uint32_t delivered_ml = (end_flow_ml >= start_flow_ml) ? (end_flow_ml - start_flow_ml) : 0;
    bool flow_detected = (delivered_ml > 50);

    cJSON *o = cJSON_CreateObject();
    cJSON_AddBoolToObject(o, "flowDetected", flow_detected);
    cJSON_AddNumberToObject(o, "deliveredMl", delivered_ml);
    cJSON_AddNumberToObject(o, "durationMs", duration_ms);
    cJSON_AddStringToObject(o, "message", flow_detected
                            ? "Aliran air terdeteksi normal. Pipa terisi dan siap dilanjutkan."
                            : "PERINGATAN: Tidak ada aliran air terdeteksi! Periksa tandon air baku & pipa hisap pompa.");
    return http_send_enveloped_response(req, 200, NULL, o);
}

/* P2.2: operator acknowledge untuk delivery yang terinterupsi reboot
 * (atau slot delivery yang selesai). Membebaskan blokir GH. */
static esp_err_t delivery_ack_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *body = NULL;
    const char *gh_id = NULL;
    const char *occ_id = NULL;
    if (http_parse_json_body(req, &body) == ESP_OK && body) {
        cJSON *payload = cJSON_GetObjectItem(body, "payload");
        cJSON *target = payload ? payload : body;
        cJSON *gh = cJSON_GetObjectItem(target, "ghId");
        if (!gh) gh = cJSON_GetObjectItem(target, "targetGhId");
        cJSON *occ = cJSON_GetObjectItem(target, "occurrenceId");
        gh_id = (gh && cJSON_IsString(gh)) ? gh->valuestring : NULL;
        occ_id = (occ && cJSON_IsString(occ)) ? occ->valuestring : NULL;
    }
    esp_err_t err = fertigation_mgr_acknowledge_delivery(gh_id, occ_id);
    if (body) cJSON_Delete(body);
    if (err != ESP_OK) {
        http_send_error(req, 404, "DELIVERY_ACK_FAILED",
                        "No delivery slot or interrupted delivery found to acknowledge.", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", "ACKNOWLEDGED");
    return http_send_enveloped_response(req, 200, NULL, o);
}

/* P2.3-final: keputusan operator Lanjutkan/Lewati untuk missed occurrence. */
static esp_err_t occurrence_decision_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *body = NULL;
    if (http_parse_json_body(req, &body) != ESP_OK || !body) {
        http_send_error(req, 422, "VALIDATION_FAILED", "Invalid JSON", NULL);
        return ESP_FAIL;
    }
    cJSON *payload = cJSON_GetObjectItem(body, "payload");
    cJSON *target = (payload && cJSON_IsObject(payload)) ? payload : body;
    cJSON *oid = cJSON_GetObjectItem(target, "occurrenceId");
    if (!oid) oid = cJSON_GetObjectItem(target, "occurrence_id");
    cJSON *dec = cJSON_GetObjectItem(target, "decision");
    const char *occ_id = (oid && cJSON_IsString(oid)) ? oid->valuestring : NULL;
    const char *decision = (dec && cJSON_IsString(dec)) ? dec->valuestring : NULL;
    bool do_continue = false;
    bool dec_valid = false;
    if (decision) {
        if (strcasecmp(decision, "continue") == 0 || strcasecmp(decision, "lanjutkan") == 0) {
            do_continue = true; dec_valid = true;
        } else if (strcasecmp(decision, "skip") == 0 || strcasecmp(decision, "lewati") == 0 ||
                   strcasecmp(decision, "tolak") == 0 || strcasecmp(decision, "batal") == 0) {
            do_continue = false; dec_valid = true;
        }
    }
    if (!occ_id || !occ_id[0] || !dec_valid) {
        cJSON_Delete(body);
        http_send_error(req, 422, "VALIDATION_FAILED",
                        "occurrenceId and decision ('continue'|'skip') are required", NULL);
        return ESP_FAIL;
    }
    char err_code[48] = {0};
    /* P2.6: salin occ_id sebelum cJSON_Delete(body) — occ_id menunjuk ke
     * dalam body, use-after-free bila dipakai setelah delete. */
    char occ_id_buf[128] = {0};
    strncpy(occ_id_buf, occ_id, sizeof(occ_id_buf) - 1);
    esp_err_t err = scheduler_decide_occurrence(occ_id_buf, do_continue, err_code, sizeof(err_code));
    cJSON_Delete(body);
    if (err == ESP_ERR_NOT_FOUND) {
        if (!do_continue) {
            cJSON *o = cJSON_CreateObject();
            cJSON_AddStringToObject(o, "status", "SKIPPED");
            cJSON_AddStringToObject(o, "occurrenceId", occ_id_buf);
            cJSON_AddStringToObject(o, "note", "Occurrence was already completed or purged");
            return http_send_enveloped_response(req, 200, NULL, o);
        }
        http_send_error(req, 404, "OCCURRENCE_NOT_FOUND", "Occurrence not found", NULL);
        return ESP_FAIL;
    }
    if (err != ESP_OK) {
        http_send_error(req, 409, err_code[0] ? err_code : "DECISION_FAILED",
                        "Operator decision could not be applied", NULL);
        return ESP_FAIL;
    }
    cJSON *o = cJSON_CreateObject();
    cJSON_AddStringToObject(o, "status", do_continue ? "CONTINUED" : "SKIPPED");
    cJSON_AddStringToObject(o, "occurrenceId", occ_id_buf);
    return http_send_enveloped_response(req, 200, NULL, o);
}

/* ===== Otomatisasi fertigasi: auto-trigger distribusi terjadwal =====
 *
 * Task ini mem-poll occurrence hari ini setiap 30 detik. Ketika ada occurrence
 * berstatus READY_TO_SEND (jadwal sudah tiba dan mixing selesai), distribusi
 * dipicu otomatis via fertigation_mgr_trigger_distribution() — setara tombol
 * "Siram" manual di Web UI, tanpa intervensi operator.
 *
 * Safety gate (E-STOP + safety monitor) diperiksa sebelum setiap trigger;
 * GH yang sedang sibuk (batch/delivery aktif) dilewati.
 *
 * Task dimulai sekali dari register_api_fertigation_handlers() (dipanggil saat
 * HTTP server init, setelah semua service siap).
 *
 * Spec: jobs/specs/firmware-delivery-spec.md (repo bridge).
 * Permintaan user 2026-10-13: "if (jadwal tiba) { execute mixing protocol() }".
 */
#include "services/scheduler.h"
#include "services/fertigation_mgr.h"
#include "hal/actuator_hal.h"
#include "services/event_mgr.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_log.h"
#include <time.h>
#include <string.h>
#include <stdio.h>

#define FERT_AUTO_POLL_MS 30000
#define FERT_AUTO_MAX_OCC 16
#define FERT_UI_MAX_OCC 16

static today_occurrence_t s_auto_occs[FERT_AUTO_MAX_OCC];
static bool s_auto_started = false;

/* Daftar occurrence yang di-clear manual — dilewati auto-trigger agar tidak
 * di-trigger ulang setelah operator membuang hasil racikan. */
#define FERT_CLEARED_MAX 16
static char s_cleared_occs[FERT_CLEARED_MAX][64];
static size_t s_cleared_n = 0;

static bool fert_auto_is_cleared(const char *occurrence_id) {
  if (!occurrence_id || !occurrence_id[0]) {
    return false;
  }
  for (size_t i = 0; i < s_cleared_n; i++) {
    if (strcmp(s_cleared_occs[i], occurrence_id) == 0) {
      return true;
    }
  }
  return false;
}

static void fert_auto_mark_cleared(const char *occurrence_id) {
  if (!occurrence_id || !occurrence_id[0] || fert_auto_is_cleared(occurrence_id)) {
    return;
  }
  if (s_cleared_n >= FERT_CLEARED_MAX) {
    s_cleared_n = 0;
  }
  snprintf(s_cleared_occs[s_cleared_n], sizeof(s_cleared_occs[0]), "%s", occurrence_id);
  s_cleared_n++;
}

static void fertigation_auto_task(void *arg) {
  (void)arg;
  ESP_LOGI("fertigation_auto", "task started (poll %d ms)", (int)FERT_AUTO_POLL_MS);
  for (;;) {
    vTaskDelay(pdMS_TO_TICKS(FERT_AUTO_POLL_MS));
    /* Safety gate: jangan pernah auto-trigger saat E-STOP / safety fault. */
    if (actuator_hal_is_emergency_stopped() || !safety_monitor_allows_commands()) {
      continue;
    }
    size_t n = 0;
    if (scheduler_get_today_occurrences(s_auto_occs, FERT_AUTO_MAX_OCC, &n) != ESP_OK) {
      ESP_LOGW("fertigation_auto", "scheduler_get_today_occurrences failed");
      continue;
    }
    time_t now = time(NULL);
    for (size_t i = 0; i < n; i++) {
      today_occurrence_t *o = &s_auto_occs[i];
      if (o->state != OCC_STATE_READY_TO_SEND) {
        continue;
      }
      if (o->gh_id[0] == '\0' || o->occurrence_id[0] == '\0') {
        continue;
      }
      if (strstr(o->occurrence_id, "-mix-") != NULL ||
          strstr(o->schedule_id, "mix-") != NULL) {
        continue;
      }
      /* Spec user: tong ready menunggu HINGGA JAM FERTIGASI TIBA.
       * Jangan distribusi sebelum scheduled_timestamp tercapai. */
      if (o->scheduled_timestamp > 0 && (int64_t)now < o->scheduled_timestamp) {
        continue;
      }
      int64_t cutoff = scheduler_get_fertigation_execution_cutoff(o->gh_id, o->scheduled_timestamp);
      if (cutoff > 0 && (int64_t)now > cutoff) {
        continue;
      }
      if (scheduler_is_mixing_running() || scheduler_is_fertigation_running()) {
        continue;
      }
      /* Dilewati bila operator sudah clear manual. */
      if (fert_auto_is_cleared(o->occurrence_id)) {
        continue;
      }
      if (fertigation_mgr_is_gh_busy(o->gh_id)) {
        continue;
      }
      ESP_LOGI("fertigation_auto", "auto-trigger gh=%s occ=%s", o->gh_id, o->occurrence_id);
      esp_err_t err = fertigation_mgr_trigger_distribution(o->gh_id, o->occurrence_id);
      if (err == ESP_OK) {
        (void)event_mgr_log_command(LOG_LEVEL_INFO, "FERTIGATION_AUTO_TRIGGER",
                                    "Otomatis: distribusi dimulai (jadwal tiba).",
                                    NULL, NULL, o->gh_id, NULL, NULL, 0);
      } else {
        ESP_LOGW("fertigation_auto", "trigger failed gh=%s occ=%s err=%d",
                 o->gh_id, o->occurrence_id, (int)err);
      }
    }
  }
}

static void fertigation_auto_start(void) {
  if (s_auto_started) {
    return;
  }
  s_auto_started = true;
  if (xTaskCreate(fertigation_auto_task, "fert_auto", 4096, NULL, 5, NULL) != pdPASS) {
    ESP_LOGW("fertigation_auto", "xTaskCreate gagal");
    s_auto_started = false;
  }
}

/* ===== Endpoint UI Fertigasi: daily list, tanks, clear-ready =====
 *
 * Memberi makan panel "Daily Fertigation List" dan tangki di tab Fertigasi
 * Web UI, serta menyediakan POST /clear-ready dengan field `ok` yang
 * diharapkan UI (endpoint ini belum ada di firmware).
 */

static const char *fert_ui_occ_status(const today_occurrence_t *o) {
  switch (o->state) {
    case OCC_STATE_READY_TO_SEND:
      return "ready";
    case OCC_STATE_DISTRIBUTING:
      return "delivering";
    case OCC_STATE_COMPLETED:
      return "selesai";
    case OCC_STATE_FAILED:
      return "gagal";
    case OCC_STATE_PREPARING:
    case OCC_STATE_WAITING_BATCH:
      /* FIX 2026-10-14: Bedakan "mixing aktif" (pompa jalan) vs "menunggu giliran".
       * Jangan tampilkan "mixing" bila hardware idle. */
      if (o->gh_id[0] != '\0') {
        /* Cek apakah pompa benar-benar jalan untuk GH ini */
        fertigation_state_t fst = fertigation_mgr_get_state();
        if (fst == FERT_STATE_MIXING || fst == FERT_STATE_PRECHECK) {
          char q_id[48] = {0}, occ_id[48] = {0}, b_id[48] = {0}, gh[48] = {0};
          fertigation_mgr_get_correlation(q_id, sizeof(q_id), occ_id, sizeof(occ_id),
                                          b_id, sizeof(b_id), gh, sizeof(gh));
          if (gh[0] != '\0' && strcasecmp(gh, o->gh_id) == 0) {
            return "mixing";
          }
        }
      }
      return "menunggu-mixing";
    case OCC_STATE_PENDING:
    case OCC_STATE_AWAITING_DECISION:
    default:
      return "menunggu-mixing";
  }
}

static void fert_ui_format_time(int64_t ts, char *out, size_t out_len) {
  if (!out || out_len == 0) {
    return;
  }
  out[0] = '\0';
  if (ts <= 0) {
    return;
  }
  time_t t = (time_t)ts;
  struct tm tmv;
  if (localtime_r(&t, &tmv) == NULL) {
    return;
  }
  snprintf(out, out_len, "%02d:%02d", tmv.tm_hour, tmv.tm_min);
}

static esp_err_t fertigation_daily_handler(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK) return ESP_OK;
  today_occurrence_t *occs = (today_occurrence_t *)calloc(FERT_UI_MAX_OCC, sizeof(today_occurrence_t));
  if (!occs) {
    http_send_error(req, 500, "NO_MEM", "Out of memory", NULL);
    return ESP_FAIL;
  }
  size_t n = 0;
  if (scheduler_get_today_occurrences(occs, FERT_UI_MAX_OCC, &n) != ESP_OK) {
    free(occs);
    http_send_error(req, 500, "DAILY_FETCH_FAILED", "Gagal membaca jadwal hari ini.", NULL);
    return ESP_FAIL;
  }
  cJSON *arr = cJSON_CreateArray();
  if (!arr) {
    free(occs);
    http_send_error(req, 500, "NO_MEM", "Out of memory", NULL);
    return ESP_FAIL;
  }
  for (size_t i = 0; i < n; i++) {
    today_occurrence_t *o = &occs[i];
    char time_s[8];
    fert_ui_format_time(o->scheduled_timestamp, time_s, sizeof(time_s));
    cJSON *it = cJSON_CreateObject();
    if (!it) {
      continue;
    }
    cJSON_AddStringToObject(it, "id", o->occurrence_id);
    cJSON_AddStringToObject(it, "time", time_s);
    cJSON_AddStringToObject(it, "ghId", o->gh_id);
    cJSON_AddStringToObject(it, "ghCode", o->gh_id);
    cJSON_AddStringToObject(it, "recipeName", o->schedule_name[0] ? o->schedule_name : "");
    cJSON_AddNumberToObject(it, "targetWaterL", o->target_water_ml > 0 ? (double)(o->target_water_ml / 1000.0) : 0);
    cJSON_AddStringToObject(it, "status", fert_ui_occ_status(o));
    cJSON_AddBoolToObject(it, "tankReady", o->state == OCC_STATE_READY_TO_SEND);
    cJSON_AddItemToArray(arr, it);
  }
  free(occs);
  return http_send_enveloped_response(req, 200, NULL, arr);
}

static esp_err_t fertigation_tanks_handler(httpd_req_t *req) {
  if (http_check_auth(req) != ESP_OK) return ESP_OK;
  today_occurrence_t *occs = (today_occurrence_t *)calloc(FERT_UI_MAX_OCC, sizeof(today_occurrence_t));
  if (!occs) {
    http_send_error(req, 500, "NO_MEM", "Out of memory", NULL);
    return ESP_FAIL;
  }
  size_t n = 0;
  if (scheduler_get_today_occurrences(occs, FERT_UI_MAX_OCC, &n) != ESP_OK) {
    free(occs);
    http_send_error(req, 500, "TANKS_FETCH_FAILED", "Gagal membaca status tong.", NULL);
    return ESP_FAIL;
  }
  /* Kumpulkan gh_id unik (maks 8 GH). */
  char seen_gh[8][64];
  size_t seen_n = 0;
  for (size_t i = 0; i < n && seen_n < 8; i++) {
    const char *gh = occs[i].gh_id;
    if (gh[0] == '\0') {
      continue;
    }
    bool dup = false;
    for (size_t k = 0; k < seen_n; k++) {
      if (strcmp(seen_gh[k], gh) == 0) {
        dup = true;
        break;
      }
    }
    if (dup) {
      continue;
    }
    snprintf(seen_gh[seen_n], sizeof(seen_gh[0]), "%s", gh);
    seen_n++;
  }
  cJSON *arr = cJSON_CreateArray();
  if (!arr) {
    free(occs);
    http_send_error(req, 500, "NO_MEM", "Out of memory", NULL);
    return ESP_FAIL;
  }
  for (size_t k = 0; k < seen_n; k++) {
    const char *gh = seen_gh[k];
    const char *state = "kosong";
    /* FIX 2026-10-14: Jangan fabrikasi levelPct. -1 = tidak diukur.
     * UI harus tampilkan "tidak diketahui" bukan angka palsu. */
    int pct = -1;
    for (size_t i = 0; i < n; i++) {
      if (strcmp(occs[i].gh_id, gh) != 0) {
        continue;
      }
      if (occs[i].state == OCC_STATE_READY_TO_SEND) {
        state = "ready";
        /* pct tetap -1: ready = batch selesai, bukan berarti sensor baca 100% */
        break;
      }
    }
    if (state[0] == 'k' && fertigation_mgr_is_gh_busy(gh)) {
      /* FIX: gunakan status jujur dari fert_ui_occ_status, bukan "mixing" palsu */
      state = "menunggu-mixing";
    }
    cJSON *t = cJSON_CreateObject();
    if (!t) {
      continue;
    }
    cJSON_AddStringToObject(t, "ghId", gh);
    cJSON_AddStringToObject(t, "ghCode", gh);
    cJSON_AddStringToObject(t, "state", state);
    cJSON_AddNumberToObject(t, "levelPct", pct);
    cJSON_AddItemToArray(arr, t);
  }
  free(occs);
  return http_send_enveloped_response(req, 200, NULL, arr);
}

static esp_err_t clear_ready_handler(httpd_req_t *req){
    if (http_check_auth(req) != ESP_OK) return ESP_OK;
    cJSON *body=NULL; if(http_parse_json_body(req,&body)!=ESP_OK||!body){http_send_error(req,422,"VALIDATION_FAILED","Invalid JSON",NULL);return ESP_FAIL;}
    cJSON *payload=cJSON_GetObjectItem(body,"payload"); cJSON *target=payload?payload:body;
    cJSON *occ=cJSON_GetObjectItem(target,"occurrenceId"); cJSON *bat=cJSON_GetObjectItem(target,"batchId");
    const char *occ_id=(occ&&cJSON_IsString(occ)&&occ->valuestring[0])?occ->valuestring:NULL;
    const char *batch_id=(bat&&cJSON_IsString(bat)&&bat->valuestring[0])?bat->valuestring:NULL;
    cJSON_Delete(body);
    if(!occ_id&&!batch_id){http_send_error(req,422,"VALIDATION_FAILED","occurrenceId or batchId is required.",NULL);return ESP_FAIL;}
    /* Cari occurrence untuk dapatkan gh_id. */
    today_occurrence_t *occs=(today_occurrence_t*)calloc(FERT_UI_MAX_OCC,sizeof(today_occurrence_t));
    if(!occs){http_send_error(req,500,"NO_MEM","Out of memory",NULL);return ESP_FAIL;}
    size_t n=0;
    if(scheduler_get_today_occurrences(occs,FERT_UI_MAX_OCC,&n)!=ESP_OK){
      free(occs);
      http_send_error(req,500,"CLEAR_LOOKUP_FAILED","Gagal membaca jadwal.",NULL);
      return ESP_FAIL;
    }
    const char *gh_id=NULL; const char *target_occ=NULL;
    for(size_t i=0;i<n;i++){
      bool match=false;
      if(occ_id&&strcmp(occs[i].occurrence_id,occ_id)==0) match=true;
      if(batch_id&&occs[i].batch_id[0]&&strcmp(occs[i].batch_id,batch_id)==0) match=true;
      if(match){gh_id=occs[i].gh_id;target_occ=occs[i].occurrence_id;break;}
    }
    free(occs);
    /* Jangan clear saat GH sedang sibuk (batch/delivery aktif). */
    if(fertigation_mgr_is_gh_busy(gh_id)){
      http_send_error(req,409,"READY_CLEAR_REFUSED","Batch fisik sedang berjalan.",NULL);
      return ESP_FAIL;
    }
    cJSON *o=cJSON_CreateObject();
    if(!o){http_send_error(req,500,"NO_MEM","Out of memory",NULL);return ESP_FAIL;}
    if(!gh_id||!target_occ){
      cJSON_AddBoolToObject(o,"ok",false);
      cJSON_AddBoolToObject(o,"cleared",false);
      cJSON_AddStringToObject(o,"reason","not_found");
      cJSON_AddStringToObject(o,"message","Jadwal tidak ditemukan hari ini.");
      return http_send_enveloped_response(req,200,NULL,o);
    }
    /* Acknowledge delivery untuk menghapus slot READY (sudah terverifikasi ada). */
    esp_err_t err=fertigation_mgr_acknowledge_delivery(gh_id,target_occ);
    if(err!=ESP_OK&&err!=ESP_ERR_NOT_FOUND){
      cJSON_Delete(o);
      http_send_error(req,500,"READY_CLEAR_FAILED","Gagal clear READY.",NULL);
      return ESP_FAIL;
    }
    bool cleared=(err==ESP_OK||err==ESP_ERR_NOT_FOUND);
    if(cleared){
      fert_auto_mark_cleared(target_occ);
      (void)scheduler_discard_batch(gh_id, batch_id, target_occ, "DISCARDED_BY_OPERATOR");
    }
    cJSON_AddBoolToObject(o,"ok",cleared);
    cJSON_AddBoolToObject(o,"cleared",cleared);
    cJSON_AddStringToObject(o,"reason",cleared?"ok":"not_ready");
    cJSON_AddStringToObject(o,"clearedOccurrenceId",target_occ);
    if(batch_id) cJSON_AddStringToObject(o,"clearedBatchId",batch_id);
    return http_send_enveloped_response(req,200,NULL,o);
}

void register_api_fertigation_handlers(httpd_handle_t server){
    httpd_uri_t a={.uri="/api/v1/fertigation/start",.method=HTTP_POST,.handler=start_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&a);
    httpd_uri_t b={.uri="/api/v1/fertigation/status",.method=HTTP_GET,.handler=status_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&b);
    httpd_uri_t q={.uri="/api/v1/fertigation/queue",.method=HTTP_GET,.handler=queue_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&q);
    httpd_uri_t d={.uri="/api/v1/fertigation/deliver",.method=HTTP_POST,.handler=deliver_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&d);
    httpd_uri_t dbyp={.uri="/api/v1/fertigation/deliver-bypass",.method=HTTP_POST,.handler=deliver_bypass_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&dbyp);
    httpd_uri_t tbyp={.uri="/api/v1/fertigation/transfer-bypass",.method=HTTP_POST,.handler=deliver_bypass_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&tbyp);
    httpd_uri_t c={.uri="/api/v1/fertigation/stop",.method=HTTP_POST,.handler=stop_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&c);
    httpd_uri_t pse={.uri="/api/v1/fertigation/pause",.method=HTTP_POST,.handler=pause_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&pse);
    httpd_uri_t res={.uri="/api/v1/fertigation/resume",.method=HTTP_POST,.handler=resume_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&res);
    httpd_uri_t disc={.uri="/api/v1/fertigation/discard",.method=HTTP_POST,.handler=discard_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&disc);
    httpd_uri_t ptest={.uri="/api/v1/fertigation/priming-test",.method=HTTP_POST,.handler=priming_test_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&ptest);
    httpd_uri_t dack={.uri="/api/v1/fertigation/delivery/ack",.method=HTTP_POST,.handler=delivery_ack_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&dack);
    httpd_uri_t odec={.uri="/api/v1/schedule-occurrences/decision",.method=HTTP_POST,.handler=occurrence_decision_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&odec);
    httpd_uri_t daily={.uri="/api/v1/fertigation/daily",.method=HTTP_GET,.handler=fertigation_daily_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&daily);
    httpd_uri_t tanks={.uri="/api/v1/fertigation/tanks",.method=HTTP_GET,.handler=fertigation_tanks_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&tanks);
    httpd_uri_t cr={.uri="/api/v1/fertigation/clear-ready",.method=HTTP_POST,.handler=clear_ready_handler,.user_ctx=NULL};httpd_register_uri_handler(server,&cr);
    /* Otomatisasi fertigasi: mulai task auto-trigger (sekali saja). */
    fertigation_auto_start();
}
