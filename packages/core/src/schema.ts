/**
 * SCHEMA_SQL is the idempotent table set: every statement uses CREATE TABLE IF
 * NOT EXISTS, so it can be re-applied on every boot without error.
 * MIGRATION_SQL is the best-effort column backfill for databases created
 * before a column existed (ALTER TABLE ADD COLUMN, failures are ignored).
 */
export const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    role TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'human',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS channels (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'team',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    channel_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    thread_root_id INTEGER,
    mentions TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    submitted_by INTEGER,
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS issues (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    assignee_id INTEGER,
    labels TEXT NOT NULL DEFAULT '[]',
    due_date INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    release_id INTEGER,
    claimed_by TEXT,
    claimed_at INTEGER,
    pr_number INTEGER,
    pr_repo TEXT,
    spec TEXT,
    spec_rank TEXT,
    spec_branch TEXT,
    spec_file TEXT,
    reviewed_sha TEXT,
    ci_error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    deleted_at INTEGER,
    deleted_by TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'idea',
    owner_id INTEGER,
    idea_id INTEGER,
    git_host TEXT,
    git_repo TEXT,
    deployable INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identity TEXT NOT NULL,
    role TEXT NOT NULL,
    token TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    started_at INTEGER NOT NULL,
    ended_at INTEGER,
    last_seen_at INTEGER,
    last_activity_at INTEGER,
    trace TEXT,
    -- True when a trace exists on the /data trace volume (see apps/api/src/trace-store.ts).
    -- The legacy trace TEXT column stays as a read fallback until migrated.
    has_trace INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER NOT NULL,
    actor_email TEXT,
    actor_role TEXT,
    action TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    project_id INTEGER,
    issue_id INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agent_config (
    role TEXT PRIMARY KEY,
    provider TEXT,
    model TEXT,
    base_url TEXT,
    api_key TEXT,
    request_timeout_ms INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft',
    created_at INTEGER NOT NULL,
    deployed_at INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS issues_mirror (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    repo TEXT NOT NULL,
    forgejo_number INTEGER NOT NULL,
    project_id INTEGER,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'open',
    labels TEXT NOT NULL DEFAULT '[]',
    assignees TEXT NOT NULL DEFAULT '[]',
    due_date INTEGER,
    milestone_id INTEGER,
    milestone_title TEXT,
    comments INTEGER NOT NULL DEFAULT 0,
    html_url TEXT NOT NULL DEFAULT '',
    forgejo_created_at INTEGER,
    forgejo_updated_at INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    deploy_lane INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER NOT NULL,
    UNIQUE(owner, repo, forgejo_number)
  )`,
  `CREATE TABLE IF NOT EXISTS unassigned_tracker (
    issue_id INTEGER PRIMARY KEY,
    cycles INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    escalated INTEGER NOT NULL DEFAULT 0
  )`,
  // Per-reader, per-channel read cursor. list_messages is unread-first by
  // default ("messages I have not seen yet") — this stores the newest timestamp
  // a given user has already seen in a channel, so repeat reads are incremental
  // instead of re-dumping the whole history into context.
  `CREATE TABLE IF NOT EXISTS channel_reads (
    user_id INTEGER NOT NULL,
    channel_id INTEGER NOT NULL,
    last_read_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  // Persistent registry of ideas that were rejected (recorded when their
  // describing issue was deleted) so the architect stops re-suggesting them.
  `CREATE TABLE IF NOT EXISTS rejected_ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    title TEXT NOT NULL,
    description TEXT,
    source_issue_id INTEGER,
    reason TEXT,
    rejected_by TEXT,
    created_at INTEGER NOT NULL
  )`,
  // Recurring scheduled issues (issue #321): a template configured with a
  // cadence that the scheduler materializes into a new issue on each due date.
  // Deleting a recurrence row never touches already-created issues — it only
  // stops future materialization.
  `CREATE TABLE IF NOT EXISTS recurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    template_id TEXT NOT NULL,
    cadence TEXT NOT NULL,
    next_run_at INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // Saved named board views (issue #344): a persisted filter preset. Stores the
  // serialized view spec (buildView output) so the operator can save / apply /
  // rename / delete a board filter combination by name. Additive metadata only —
  // never mutates issues or any other board state.
  `CREATE TABLE IF NOT EXISTS views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    name TEXT NOT NULL,
    view_spec TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // Issue #485: kill tombstones. When the operator kills a running agent (or
  // deletes an in-progress ticket), we record when it was killed so the
  // dispatcher does NOT immediately respawn the identity mid-task. The row
  // persists across an API restart; a stale tombstone (older than the kill
  // cooldown) is ignored and can be pruned.
  `CREATE TABLE IF NOT EXISTS agent_kills (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    identity TEXT NOT NULL,
    killed_at INTEGER NOT NULL,
    reason TEXT NOT NULL DEFAULT ''
  )`,
  // Issue #389: issue watchers / subscription. A watcher is a (issue_id,
  // user_id) pair — a user (or agent) following a specific issue so they can
  // see its activity in a personal "Following" view. Pure additive metadata:
  // never mutates the issue, the board, or the existing activity feed. The
  // composite primary key makes a duplicate watch a no-op.
  `CREATE TABLE IF NOT EXISTS issue_watchers (
    issue_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (issue_id, user_id)
  )`,
];

/**
 * Idempotent migrations for databases created before a column existed
 * (CREATE TABLE IF NOT EXISTS never alters an existing table). Each statement
 * is applied best-effort: SQLite throws on an already-present column, which
 * the migrate() helper ignores.
 */
export const MIGRATION_SQL = [
  `ALTER TABLE issues ADD COLUMN labels TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE sessions ADD COLUMN last_activity_at INTEGER`,
  `ALTER TABLE issues ADD COLUMN due_date INTEGER`,
  `ALTER TABLE issues ADD COLUMN position INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE projects ADD COLUMN deployable INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE messages ADD COLUMN mentions TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE issues ADD COLUMN release_id INTEGER`,
  `ALTER TABLE sessions ADD COLUMN last_seen_at INTEGER`,
  `ALTER TABLE sessions ADD COLUMN trace TEXT`,
  // Trace files moved off SQLite (see apps/api/src/trace-store.ts): the DB keeps
  // only a boolean flag so listSessions can render the trace link without
  // reading/checking 800MB of trace bodies or doing per-row filesystem checks.
  `ALTER TABLE sessions ADD COLUMN has_trace INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE issues ADD COLUMN claimed_by TEXT`,
  `ALTER TABLE issues ADD COLUMN claimed_at INTEGER`,
  `ALTER TABLE issues ADD COLUMN pr_number INTEGER`,
  `ALTER TABLE issues ADD COLUMN pr_repo TEXT`,
  `ALTER TABLE issues ADD COLUMN spec TEXT`,
  `ALTER TABLE issues ADD COLUMN spec_rank TEXT`,
  // Issue #517: the architect may author the spec FILE on a feature branch and
  // hand that branch to the developer, so the developer's context carries the
  // spec only once (the issue's spec column) instead of re-reading/re-writing
  // the specs/ file. spec_branch = feature branch the architect pushed the spec
  // file to; spec_file = repo-relative path of the committed spec file. Both
  // nullable: null spec_branch ⇒ no architect branch ⇒ legacy developer behavior
  // (developer writes the spec itself). Added idempotently for pre-existing DBs.
  `ALTER TABLE issues ADD COLUMN spec_branch TEXT`,
  `ALTER TABLE issues ADD COLUMN spec_file TEXT`,
  `ALTER TABLE issues ADD COLUMN reviewed_sha TEXT`,
  `ALTER TABLE issues ADD COLUMN ci_error TEXT`,
  `ALTER TABLE issues ADD COLUMN deleted_at INTEGER`,
  `ALTER TABLE issues ADD COLUMN deleted_by TEXT`,
  `ALTER TABLE activity ADD COLUMN project_id INTEGER`,
  `ALTER TABLE activity ADD COLUMN issue_id INTEGER`,
  `ALTER TABLE agent_config ADD COLUMN api_key TEXT`,
  `ALTER TABLE agent_config ADD COLUMN request_timeout_ms INTEGER`,
  `CREATE TABLE IF NOT EXISTS issues_mirror (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner TEXT NOT NULL,
    repo TEXT NOT NULL,
    forgejo_number INTEGER NOT NULL,
    project_id INTEGER,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT 'open',
    labels TEXT NOT NULL DEFAULT '[]',
    assignees TEXT NOT NULL DEFAULT '[]',
    due_date INTEGER,
    milestone_id INTEGER,
    milestone_title TEXT,
    comments INTEGER NOT NULL DEFAULT 0,
    html_url TEXT NOT NULL DEFAULT '',
    forgejo_created_at INTEGER,
    forgejo_updated_at INTEGER,
    position INTEGER NOT NULL DEFAULT 0,
    deploy_lane INTEGER NOT NULL DEFAULT 0,
    synced_at INTEGER NOT NULL,
    UNIQUE(owner, repo, forgejo_number)
  )`,
  `CREATE TABLE IF NOT EXISTS unassigned_tracker (
    issue_id INTEGER PRIMARY KEY,
    cycles INTEGER NOT NULL DEFAULT 0,
    first_seen_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    escalated INTEGER NOT NULL DEFAULT 0
  )`,
  // Backfill the channel_reads read-cursor table for databases created before it
  // existed (SCHEMA_SQL already covers fresh DBs; this is idempotent too).
  `CREATE TABLE IF NOT EXISTS channel_reads (
    user_id INTEGER NOT NULL,
    channel_id INTEGER NOT NULL,
    last_read_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  )`,
  // Persistent registry of rejected ideas (recorded when their issue is deleted)
  // so the architect stops re-suggesting them. SCHEMA_SQL covers fresh DBs; this
  // backfills DBs created before the table existed (idempotent).
  `CREATE TABLE IF NOT EXISTS rejected_ideas (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    title TEXT NOT NULL,
    description TEXT,
    source_issue_id INTEGER,
    reason TEXT,
    rejected_by TEXT,
    created_at INTEGER NOT NULL
  )`,
  // Recurring scheduled issues (issue #321). SCHEMA_SQL covers fresh DBs; this
  // backfills DBs created before the table existed (idempotent).
  `CREATE TABLE IF NOT EXISTS recurrences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    template_id TEXT NOT NULL,
    cadence TEXT NOT NULL,
    next_run_at INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // Saved named board views (issue #344). SCHEMA_SQL covers fresh DBs; this
  // backfills DBs created before the table existed (idempotent).
  `CREATE TABLE IF NOT EXISTS views (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER,
    name TEXT NOT NULL,
    view_spec TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // Performance: `sessions` is by far the largest table (each completed run
  // stores its full pi trace body in `trace`). Without indexes, the dashboard's
  // listSessions and every trace/touch update (`WHERE token=?`) do a full-table
  // scan of the ~800MB production DB. Those queries are synchronous inside the
  // single Bun event loop, so a dashboard refresh can block the API for tens of
  // seconds and trip the k8s liveness probe (pod restart). The indexes cover
  // integer/token/status columns only — they never copy the trace body — so
  // creation is cheap even on an existing large DB. Idempotent, so re-applying
  // on every boot is a no-op.
  `CREATE INDEX IF NOT EXISTS idx_sessions_started_at ON sessions(started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status)`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_identity_status ON sessions(identity, status)`,
  // Same rationale for the board/dashboard hot paths: listIssues filters by
  // status/project and the issues table carries full descriptions + specs.
  `CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status)`,
  `CREATE INDEX IF NOT EXISTS idx_issues_project ON issues(project_id)`,
  // Release readiness asks for a release's issues per release; without this,
  // releaseIssues selected the whole issues table and filtered in JS (O(releases
  // × issues) on the dashboard pending-work sweep).
  `CREATE INDEX IF NOT EXISTS idx_issues_release ON issues(release_id)`,
];

/**
 * DROP_COLUMN_SQL removes columns that have been retired. SQLite has no
 * `IF EXISTS` for columns, so the migration runner applies these best-effort:
 * an absent column raises, and that error is ignored.
 */
export const DROP_COLUMN_SQL = [
  `ALTER TABLE projects DROP COLUMN deploy_port`,
  `ALTER TABLE projects DROP COLUMN env_vars`,
];
