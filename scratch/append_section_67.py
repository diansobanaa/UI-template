section_67 = """
67. Well Pump Interval Edit & Fertigation Replay Prevention Architecture (SP-065-PREVENT-FERTIGATION-REPLAY-ON-WELL-PUMP-EDIT)

1. **Incident Forensic Analysis**:
   - **Trigger Event**: Editing an unrelated schedule (Well Pump `wellPump-1793239337798`, Interval 5 min, duration 30s, active window 08:00–23:59).
   - **Observed Anomaly**: Mixing protocol unexpectedly started (`occ-mix-1793250483978-1793250720`), followed by fertigation delivering another 32L (`occ-fert-1793250483978-1793250900`), double-dosing a greenhouse that had already completed its run at 12:15 WIB.
   - **Root Cause Chain**:
     1. Schedule compiler (`schedule-compiler.js`) previously generated fluctuating `compiledId`s using dynamic `Date.now()` timestamps for recurring DAILY and INTERVAL schedules.
     2. When `deployCompiledScheduleSet` deployed the newly compiled set, the ESP32 scheduler's `scheduler_deploy_compiled_json` attempted strict `strcmp` on `compiled_id`, failing to match existing markers in `s_markers`.
     3. Completed markers were discarded or zeroed out, and `s_today_occurrences` was cleared or re-materialized.
     4. Web UI `deployCompiledScheduleSet` unconditionally called `esp32Client.triggerDailySchedules()` regardless of whether the compiled schedule set contained fertigation/mixing schedules.
     5. With completed markers erased, the scheduler's 2-hour recovery window (`cutoff = 12:15 + 7200s = 14:15 WIB`) treated the 12:15 fertigation as an unexecuted missed schedule at 13:40 WIB (`13:40 < 14:15`), resurrecting mixing and re-delivering 32L.

2. **Defense-in-Depth Solution (4 Layers)**:
   - **Layer 1: Deterministic Compilation Identity (`schedule-compiler.js`)**:
     - DAILY schedules compile to `${scheduleId}:v${version}:daily-${hour}-${minute}`.
     - INTERVAL schedules compile to `${scheduleId}:v${version}:interval-${intervalMin}`.
     - No fluctuating timestamps are injected into recurring schedules.
   - **Layer 2: Schedule Action Preservation & Trigger Filtering (`services.ts`)**:
     - `fertigationIntent` preserves `action: (schedule as any).action || "FERTIGATION"`, ensuring paired mixing schedules retain `action: "MIXING"`.
     - `esp32Client.triggerDailySchedules()` is strictly guarded to only execute when compiled schedules contain `FERTIGATION` or `MIXING` actions.
   - **Layer 3: Robust Marker Identity & Retention (`scheduler.c`)**:
     - Implemented `extract_base_schedule_id()` and `markers_match_schedule()` to normalize IDs across `"int-<id>"`, `"<id>:v..."`, and bare IDs.
     - `scheduler_deploy_compiled_json` preserves completed markers from today (`state == MARKER_COMPLETE && last_occurrence_timestamp > 0`) even if missing from the fresh compiled list.
     - `scheduler_clear_compiled` selectively retains completed markers and completed occurrences from today.
   - **Layer 4: Execution & Enqueue Replay Guards (`scheduler.c`)**:
     - In `enforce_latest_missed_schedule_policy()`, if fertigation or mixing completed today, occurrences remain `OCC_STATE_COMPLETED` and are never transitioned to `READY_TO_SEND` or `PENDING`.
     - In `try_enqueue_pending_preparations()`, occurrences with `completed_timestamp > 0` or matching `MARKER_COMPLETE` today are marked `OCC_STATE_COMPLETED` and skipped.
     - In `enqueue_preparation()`, Gate 3 strictly rejects occurrences where `completed_timestamp > 0` or completion marker exists.
"""

with open('docs/SCHEDULING_AND_MECHANICAL_CONTROL_SPEC.md', 'a', encoding='utf-8') as f:
    f.write(section_67)
print('Section 67 appended successfully.')
