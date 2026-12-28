//! Persistent, fenced chat schedules. The native authority owns all state
//! transitions; the server is only the runtime admission/dispatch adapter.
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};

use super::{AuthorityError, validate_id};

fn storage(_: rusqlite::Error) -> AuthorityError {
    AuthorityError::Storage
}

fn invalid() -> AuthorityError {
    AuthorityError::InvalidIdentifier
}

pub(super) fn initialize(connection: &Connection) -> Result<(), AuthorityError> {
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS chat_schedules (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL, session_id TEXT NOT NULL,
          model TEXT NOT NULL, effort TEXT NOT NULL, prompt TEXT NOT NULL,
          mode TEXT NOT NULL CHECK(mode IN ('time','quota','idle')),
          interval_ms INTEGER, due_at INTEGER NOT NULL, check_at INTEGER NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('scheduled','running','paused','completed','failed','uncertain','cancelled')),
          attempt INTEGER NOT NULL DEFAULT 0, last_outcome TEXT, last_run_at INTEGER
         );
         CREATE INDEX IF NOT EXISTS chat_schedules_due ON chat_schedules(state,check_at);
         CREATE INDEX IF NOT EXISTS chat_schedules_owner ON chat_schedules(owner,id);
         UPDATE chat_schedules SET state='uncertain',last_outcome='interrupted'
           WHERE state='running';"
    ).map_err(storage)
}

fn text<'a>(value: &'a Value, key: &str, max: usize) -> Result<&'a str, AuthorityError> {
    let s = value.get(key).and_then(Value::as_str).ok_or_else(invalid)?;
    if s.trim().is_empty() || s.len() > max || s.contains('\0') {
        return Err(invalid());
    }
    Ok(s)
}

fn integer(value: &Value, key: &str) -> Result<i64, AuthorityError> {
    value
        .get(key)
        .and_then(Value::as_i64)
        .filter(|v| *v >= 0 && *v <= 8_640_000_000_000_000)
        .ok_or_else(invalid)
}

fn record(row: &rusqlite::Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>(0)?, "owner": row.get::<_, String>(1)?,
        "sessionId": row.get::<_, String>(2)?, "model": row.get::<_, String>(3)?,
        "effort": row.get::<_, String>(4)?, "prompt": row.get::<_, String>(5)?,
        "mode": row.get::<_, String>(6)?, "intervalMs": row.get::<_, Option<i64>>(7)?,
        "dueAt": row.get::<_, i64>(8)?, "checkAt": row.get::<_, i64>(9)?,
        "state": row.get::<_, String>(10)?, "attempt": row.get::<_, i64>(11)?,
        "lastOutcome": row.get::<_, Option<String>>(12)?, "lastRunAt": row.get::<_, Option<i64>>(13)?
    }))
}

const FULL: &str = "id,owner,session_id,model,effort,prompt,mode,interval_ms,due_at,check_at,state,attempt,last_outcome,last_run_at";
const PREVIEW: &str = "id,owner,session_id,model,effort,substr(prompt,1,240),mode,interval_ms,due_at,check_at,state,attempt,last_outcome,last_run_at";

fn next_due(due: i64, interval: i64, now: i64) -> Option<i64> {
    // Skip missed occurrences rather than releasing a burst after downtime.
    let periods = (now.saturating_sub(due).max(0) / interval).checked_add(1)?;
    due.checked_add(periods.checked_mul(interval)?)
}

pub(super) fn dispatch(
    connection: &mut Connection,
    method: &str,
    payload: Option<&Value>,
) -> Result<Value, AuthorityError> {
    let empty = json!({});
    let v = payload.unwrap_or(&empty);
    match method {
        "schedule.create" => {
            let id = text(v, "id", 128)?;
            let owner = text(v, "owner", 128)?;
            let session = text(v, "sessionId", 128)?;
            validate_id(id)?;
            validate_id(session)?;
            // Empty means the model of the session, like a message sent from the composer.
            let model = match v.get("model").and_then(Value::as_str) {
                Some("") => "",
                _ => text(v, "model", 256)?,
            };
            let effort = text(v, "effort", 32)?;
            let prompt = text(v, "prompt", 16_000)?;
            let mode = text(v, "mode", 10)?;
            let due = integer(v, "dueAt")?;
            let interval = v.get("intervalMs").and_then(Value::as_i64);
            if !matches!(mode, "time" | "quota" | "idle")
                || interval
                    .is_some_and(|i| mode != "time" || !(60_000..=31_536_000_000).contains(&i))
            {
                return Err(invalid());
            }
            let tx = connection.transaction().map_err(storage)?;
            let count: i64 = tx.query_row("SELECT COUNT(*) FROM chat_schedules WHERE owner=?1 AND state IN ('scheduled','running','paused','failed','uncertain')", [owner], |r| r.get(0)).map_err(storage)?;
            if count >= 100 {
                return Err(AuthorityError::CapacityExhausted);
            }
            tx.execute("INSERT INTO chat_schedules (id,owner,session_id,model,effort,prompt,mode,interval_ms,due_at,check_at,state) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9,'scheduled')", params![id,owner,session,model,effort,prompt,mode,interval,due]).map_err(storage)?;
            tx.commit().map_err(storage)?;
            Ok(json!({"id": id}))
        }
        "schedule.list" => {
            let owner = text(v, "owner", 128)?;
            let after = v.get("after").and_then(Value::as_str).unwrap_or("");
            let mut stmt = connection.prepare(&format!("SELECT {PREVIEW} FROM chat_schedules WHERE owner=?1 AND id>?2 ORDER BY id LIMIT 21")).map_err(storage)?;
            let mut rows = stmt
                .query_map(params![owner, after], record)
                .map_err(storage)?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(storage)?;
            let next = if rows.len() > 20 {
                rows.pop();
                rows.last().and_then(|r| r.get("id")).cloned()
            } else {
                None
            };
            Ok(json!({"items":rows,"next":next}))
        }
        "schedule.due" => {
            let now = integer(v, "now")?;
            let sql = format!(
                "SELECT {FULL} FROM chat_schedules WHERE state='scheduled' AND check_at<=?1 ORDER BY check_at,id LIMIT 1"
            );
            let row = connection
                .query_row(&sql, [now], record)
                .optional()
                .map_err(storage)?;
            Ok(row.unwrap_or(Value::Null))
        }
        "schedule.claim" => {
            let id = text(v, "id", 128)?;
            let now = integer(v, "now")?;
            let attempt = integer(v, "attempt")?;
            let changed = connection.execute("UPDATE chat_schedules SET state='running',attempt=attempt+1,last_run_at=?2 WHERE id=?1 AND state='scheduled' AND check_at<=?2 AND attempt=?3", params![id,now,attempt]).map_err(storage)?;
            Ok(json!(changed == 1))
        }
        "schedule.defer" => {
            let id = text(v, "id", 128)?;
            let attempt = integer(v, "attempt")?;
            let check = integer(v, "checkAt")?;
            let changed = connection.execute("UPDATE chat_schedules SET check_at=MAX(due_at,?2) WHERE id=?1 AND state='scheduled' AND attempt=?3", params![id,check,attempt]).map_err(storage)?;
            Ok(json!(changed == 1))
        }
        "schedule.finish" => {
            let id = text(v, "id", 128)?;
            let attempt = integer(v, "attempt")?;
            let now = integer(v, "now")?;
            let outcome = text(v, "outcome", 16)?;
            if !matches!(outcome, "completed" | "failed" | "uncertain" | "busy") {
                return Err(invalid());
            }
            let tx = connection.transaction().map_err(storage)?;
            let current: Option<(i64, Option<i64>)> = tx.query_row("SELECT due_at,interval_ms FROM chat_schedules WHERE id=?1 AND state='running' AND attempt=?2", params![id,attempt], |r| Ok((r.get(0)?,r.get(1)?))).optional().map_err(storage)?;
            let Some((due, interval)) = current else {
                return Ok(json!(false));
            };
            let (state, next, check) = match outcome {
                "busy" => ("scheduled", due, now.saturating_add(15_000)),
                "completed" if interval.is_some() => {
                    let next =
                        next_due(due, interval.unwrap_or(60_000), now).ok_or_else(invalid)?;
                    ("scheduled", next, next)
                }
                _ => (outcome, due, due),
            };
            tx.execute("UPDATE chat_schedules SET state=?3,due_at=?4,check_at=?5,last_outcome=?6 WHERE id=?1 AND attempt=?2", params![id,attempt,state,next,check,outcome]).map_err(storage)?;
            tx.commit().map_err(storage)?;
            Ok(json!(true))
        }
        "schedule.get" => {
            let id = text(v, "id", 128)?;
            let owner = text(v, "owner", 128)?;
            validate_id(id)?;
            let sql = format!("SELECT {FULL} FROM chat_schedules WHERE id=?1 AND owner=?2");
            let row = connection
                .query_row(&sql, params![id, owner], record)
                .optional()
                .map_err(storage)?;
            Ok(row.unwrap_or(Value::Null))
        }
        "schedule.update" => {
            let id = text(v, "id", 128)?;
            let owner = text(v, "owner", 128)?;
            let prompt = text(v, "prompt", 16_000)?;
            validate_id(id)?;
            Ok(json!(
                connection
                    .execute(
                        "UPDATE chat_schedules SET prompt=?3 WHERE id=?1 AND owner=?2 AND state IN ('scheduled','paused','failed','uncertain')",
                        params![id, owner, prompt]
                    )
                    .map_err(storage)?
                    == 1
            ))
        }
        "schedule.control" => {
            let id = text(v, "id", 128)?;
            let owner = text(v, "owner", 128)?;
            let action = text(v, "action", 16)?;
            let now = integer(v, "now")?;
            let sql = match action {
                "pause" => {
                    "UPDATE chat_schedules SET state='paused' WHERE id=?1 AND owner=?2 AND state='scheduled' AND ?3>=0"
                }
                "resume" => {
                    "UPDATE chat_schedules SET state='scheduled',check_at=MAX(due_at,?3) WHERE id=?1 AND owner=?2 AND state IN ('paused','failed','uncertain')"
                }
                "cancel" => {
                    "UPDATE chat_schedules SET state='cancelled' WHERE id=?1 AND owner=?2 AND state IN ('scheduled','paused','failed','uncertain') AND ?3>=0"
                }
                _ => return Err(invalid()),
            };
            Ok(json!(
                connection
                    .execute(sql, params![id, owner, now])
                    .map_err(storage)?
                    == 1
            ))
        }
        "schedule.delete" => {
            let id = text(v, "id", 128)?;
            let owner = text(v, "owner", 128)?;
            validate_id(id)?;
            let changed = connection
                .execute(
                    "DELETE FROM chat_schedules WHERE id=?1 AND owner=?2 AND state != 'running'",
                    params![id, owner],
                )
                .map_err(storage)?;
            Ok(json!(changed == 1))
        }
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claims_are_fenced_and_restart_does_not_resend() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&db).unwrap();
        let request = json!({"id":"task-a","owner":"1","sessionId":"session-a","model":"api/model","effort":"default","prompt":"check","mode":"time","dueAt":1000,"intervalMs":60000});
        dispatch(&mut db, "schedule.create", Some(&request)).unwrap();
        let claim = json!({"id":"task-a","attempt":0,"now":1000});
        assert_eq!(
            dispatch(&mut db, "schedule.claim", Some(&claim)).unwrap(),
            json!(true)
        );
        assert_eq!(
            dispatch(&mut db, "schedule.claim", Some(&claim)).unwrap(),
            json!(false)
        );
        initialize(&db).unwrap();
        assert_eq!(
            dispatch(&mut db, "schedule.due", Some(&json!({"now":999999}))).unwrap(),
            Value::Null
        );
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.finish",
                Some(&json!({"id":"task-a","attempt":1,"now":1001,"outcome":"completed"}))
            )
            .unwrap(),
            json!(false)
        );
        let items = dispatch(&mut db, "schedule.list", Some(&json!({"owner":"1"}))).unwrap();
        assert_eq!(items["items"][0]["state"], "uncertain");
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.control",
                Some(&json!({"id":"task-a","owner":"2","action":"resume","now":1001}))
            )
            .unwrap(),
            json!(false)
        );
    }

    #[test]
    fn update_changes_the_prompt_only_for_the_owner_before_it_runs() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&db).unwrap();
        let request = json!({"id":"task-u","owner":"1","sessionId":"session-a","model":"api/model","effort":"default","prompt":"before","mode":"idle","dueAt":1000});
        dispatch(&mut db, "schedule.create", Some(&request)).unwrap();
        let edit = json!({"id":"task-u","owner":"2","prompt":"stolen"});
        assert_eq!(
            dispatch(&mut db, "schedule.update", Some(&edit)).unwrap(),
            json!(false)
        );
        let edit = json!({"id":"task-u","owner":"1","prompt":"after"});
        assert_eq!(
            dispatch(&mut db, "schedule.update", Some(&edit)).unwrap(),
            json!(true)
        );
        let items = dispatch(&mut db, "schedule.list", Some(&json!({"owner":"1"}))).unwrap();
        assert_eq!(items["items"][0]["prompt"], "after");
        let full = dispatch(
            &mut db,
            "schedule.get",
            Some(&json!({"id":"task-u","owner":"1"})),
        )
        .unwrap();
        assert_eq!(full["prompt"], "after");
        assert_eq!(full["id"], "task-u");
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.get",
                Some(&json!({"id":"task-u","owner":"2"}))
            )
            .unwrap(),
            Value::Null
        );
        let claim = json!({"id":"task-u","attempt":0,"now":1000});
        assert_eq!(
            dispatch(&mut db, "schedule.claim", Some(&claim)).unwrap(),
            json!(true)
        );
        assert_eq!(
            dispatch(&mut db, "schedule.update", Some(&edit)).unwrap(),
            json!(false)
        );
    }

    #[test]
    fn a_queued_message_may_use_the_session_model_and_its_id_is_kept() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&db).unwrap();
        let mut request = json!({"id":"task-q","owner":"1","sessionId":"session-a","model":"","effort":"default","prompt":"next","mode":"idle","dueAt":1000});
        dispatch(&mut db, "schedule.create", Some(&request)).unwrap();
        // A repeated request never becomes a second message, even once it ran.
        assert!(dispatch(&mut db, "schedule.create", Some(&request)).is_err());
        let claim = json!({"id":"task-q","attempt":0,"now":1000});
        dispatch(&mut db, "schedule.claim", Some(&claim)).unwrap();
        let finish = json!({"id":"task-q","attempt":1,"now":1001,"outcome":"completed"});
        dispatch(&mut db, "schedule.finish", Some(&finish)).unwrap();
        let known = dispatch(
            &mut db,
            "schedule.get",
            Some(&json!({"id":"task-q","owner":"1"})),
        )
        .unwrap();
        assert_eq!(known["model"], "");
        assert_ne!(known["state"], "scheduled");
        request["id"] = json!("task-r");
        request["model"] = json!(" ");
        assert!(dispatch(&mut db, "schedule.create", Some(&request)).is_err());
    }

    #[test]
    fn recurring_completion_skips_missed_occurrences() {
        assert_eq!(next_due(1000, 60000, 181000), Some(241000));
        assert_eq!(next_due(1000, 60000, 1000), Some(61000));
    }

    #[test]
    fn delete_removes_non_running_schedule_for_owner() {
        let mut db = Connection::open_in_memory().unwrap();
        initialize(&db).unwrap();
        let request = json!({"id":"task-d","owner":"1","sessionId":"session-a","model":"api/model","effort":"default","prompt":"repeat","mode":"time","dueAt":1000,"intervalMs":60000});
        dispatch(&mut db, "schedule.create", Some(&request)).unwrap();
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.delete",
                Some(&json!({"id":"task-d","owner":"2"}))
            )
            .unwrap(),
            json!(false)
        );
        dispatch(
            &mut db,
            "schedule.claim",
            Some(&json!({"id":"task-d","attempt":0,"now":1000})),
        )
        .unwrap();
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.delete",
                Some(&json!({"id":"task-d","owner":"1"}))
            )
            .unwrap(),
            json!(false)
        );
        dispatch(
            &mut db,
            "schedule.finish",
            Some(&json!({"id":"task-d","attempt":1,"now":1001,"outcome":"completed"})),
        )
        .unwrap();
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.delete",
                Some(&json!({"id":"task-d","owner":"1"}))
            )
            .unwrap(),
            json!(true)
        );
        assert_eq!(
            dispatch(
                &mut db,
                "schedule.get",
                Some(&json!({"id":"task-d","owner":"1"}))
            )
            .unwrap(),
            json!(null)
        );
    }
}
