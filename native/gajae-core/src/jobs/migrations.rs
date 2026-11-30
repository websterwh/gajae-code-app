use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::Deserialize;

use super::{AuthorityError, JobEvent, JobState, Lease, validate_id};

#[derive(Deserialize)]
struct LegacyJob {
    state: JobState,
    lease: Option<Lease>,
    next_lease_generation: u64,
    events: Vec<JobEvent>,
    #[serde(default, rename = "event_sequences")]
    _event_sequences: HashMap<String, usize>,
}
#[derive(Deserialize, Default)]
struct LegacyAuthority {
    jobs: HashMap<String, LegacyJob>,
}
pub(super) fn create_normalized(tx: &Transaction<'_>) -> Result<(), AuthorityError> {
    tx.execute_batch("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY NOT NULL, provider TEXT NOT NULL, state TEXT NOT NULL, lease_owner TEXT NULL, lease_generation INTEGER NOT NULL DEFAULT 0, next_lease_generation INTEGER NOT NULL DEFAULT 1, worktree_id TEXT NULL, branch TEXT NULL, base_commit TEXT NULL, repository_root TEXT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP); CREATE TABLE IF NOT EXISTS runs (run_id TEXT PRIMARY KEY NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, app_session_id TEXT NULL, provider_session_id TEXT NULL, state TEXT NOT NULL DEFAULT 'queued', outcome TEXT NULL, dispatched_at TEXT NULL); CREATE TABLE IF NOT EXISTS job_events (job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE, sequence INTEGER NOT NULL, event_id TEXT NOT NULL, payload TEXT NOT NULL, run_id TEXT NULL REFERENCES runs(run_id), UNIQUE(job_id,sequence), UNIQUE(job_id,event_id)); CREATE INDEX IF NOT EXISTS job_events_job_sequence ON job_events(job_id,sequence); CREATE TABLE IF NOT EXISTS session_job_bindings (provider TEXT NOT NULL, app_session_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id), provider_session_id TEXT NULL, bound_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, released_at TEXT NULL, UNIQUE(job_id)); CREATE UNIQUE INDEX IF NOT EXISTS active_session_job_bindings ON session_job_bindings(provider,app_session_id) WHERE released_at IS NULL;").map_err(|_| AuthorityError::Storage)
}
pub(super) fn migrate(connection: &mut Connection) -> Result<(), AuthorityError> {
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| AuthorityError::Storage)?;
    tx.execute_batch("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY NOT NULL, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);").map_err(|_| AuthorityError::Storage)?;
    let mut version: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(version),0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .map_err(|_| AuthorityError::Storage)?;
    if version > 7 {
        return Err(AuthorityError::Storage);
    }
    if version == 0 {
        create_normalized(&tx)?;
        tx.execute("INSERT INTO schema_migrations(version) VALUES(5)", [])
            .map_err(|_| AuthorityError::Storage)?;
        version = 5;
    }
    if version == 1 {
        let blob: String = tx
            .query_row("SELECT state_json FROM job_authority WHERE id=1", [], |r| {
                r.get(0)
            })
            .optional()
            .map_err(|_| AuthorityError::Storage)?
            .ok_or(AuthorityError::Storage)?;
        let legacy: LegacyAuthority =
            serde_json::from_str(&blob).map_err(|_| AuthorityError::Storage)?;
        validate_legacy(&legacy)?;
        create_normalized(&tx)?;
        for (id, job) in legacy.jobs {
            tx.execute("INSERT INTO jobs(id,provider,state,lease_owner,lease_generation,next_lease_generation) VALUES(?1,'gjc',?2,?3,?4,?5)", params![id,job.state.as_str(),job.lease.as_ref().map(|l| &l.owner),job.lease.as_ref().map_or(0,|l|l.generation),job.next_lease_generation]).map_err(|_| AuthorityError::Storage)?;
            for event in job.events {
                tx.execute(
                    "INSERT INTO job_events(job_id,sequence,event_id,payload) VALUES(?1,?2,?3,?4)",
                    params![
                        id,
                        event.sequence,
                        event.event_id,
                        serde_json::to_string(&event.payload)
                            .map_err(|_| AuthorityError::Storage)?
                    ],
                )
                .map_err(|_| AuthorityError::Storage)?;
            }
        }
        tx.execute_batch("DROP TABLE IF EXISTS job_authority;")
            .map_err(|_| AuthorityError::Storage)?;
        tx.execute("INSERT INTO schema_migrations(version) VALUES(5)", [])
            .map_err(|_| AuthorityError::Storage)?;
        version = 5;
    }
    if version == 2 {
        tx.execute("INSERT INTO schema_migrations(version) VALUES(3)", [])
            .map_err(|_| AuthorityError::Storage)?;
        version = 3;
    }
    if version == 3 {
        tx.execute("ALTER TABLE runs ADD COLUMN dispatched_at TEXT NULL", [])
            .map_err(|_| AuthorityError::Storage)?;
        tx.execute("INSERT INTO schema_migrations(version) VALUES(4)", [])
            .map_err(|_| AuthorityError::Storage)?;
        version = 4;
    }
    if version == 4 {
        tx.execute_batch("ALTER TABLE jobs ADD COLUMN base_commit TEXT NULL; ALTER TABLE jobs ADD COLUMN repository_root TEXT NULL; ALTER TABLE runs ADD COLUMN state TEXT NOT NULL DEFAULT 'queued'; ALTER TABLE runs ADD COLUMN outcome TEXT NULL; ALTER TABLE job_events ADD COLUMN run_id TEXT NULL REFERENCES runs(run_id); CREATE TABLE session_job_bindings (provider TEXT NOT NULL, app_session_id TEXT NOT NULL, job_id TEXT NOT NULL REFERENCES jobs(id), provider_session_id TEXT NULL, bound_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, released_at TEXT NULL, UNIQUE(job_id)); CREATE UNIQUE INDEX active_session_job_bindings ON session_job_bindings(provider,app_session_id) WHERE released_at IS NULL;").map_err(|_| AuthorityError::Storage)?;
        tx.execute("INSERT INTO schema_migrations(version) VALUES(5)", [])
            .map_err(|_| AuthorityError::Storage)?;
        version = 5;
    }
    if version == 5 {
        tx.execute_batch("ALTER TABLE jobs ADD COLUMN prompt TEXT NULL; INSERT INTO schema_migrations(version) VALUES(6);")
            .map_err(|_| AuthorityError::Storage)?;
        version = 6;
    }
    if version == 6 {
        tx.execute_batch("ALTER TABLE jobs ADD COLUMN archived_at TEXT NULL; INSERT INTO schema_migrations(version) VALUES(7);")
            .map_err(|_| AuthorityError::Storage)?;
    }
    tx.commit().map_err(|_| AuthorityError::Storage)
}
fn validate_legacy(legacy: &LegacyAuthority) -> Result<(), AuthorityError> {
    for (id, job) in &legacy.jobs {
        validate_id(id).map_err(|_| AuthorityError::Storage)?;
        if job.next_lease_generation == 0 || job.state.is_terminal() && job.lease.is_some() {
            return Err(AuthorityError::Storage);
        }
        if let Some(lease) = &job.lease {
            validate_id(&lease.owner).map_err(|_| AuthorityError::Storage)?;
            if lease.generation == 0 || job.next_lease_generation <= lease.generation {
                return Err(AuthorityError::Storage);
            }
        }
        let mut event_ids = HashSet::new();
        for (index, event) in job.events.iter().enumerate() {
            validate_id(&event.event_id).map_err(|_| AuthorityError::Storage)?;
            if event.sequence != (index + 1) as u64 || !event_ids.insert(&event.event_id) {
                return Err(AuthorityError::Storage);
            }
        }
    }
    Ok(())
}
