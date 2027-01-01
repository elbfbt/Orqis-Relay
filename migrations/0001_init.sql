-- Orqis Relay D1 schema, migration 0001.
-- Structured columns where querying matters; no giant JSON blobs for state.
-- Every user-owned table has user_id and an index; ownership is authorised in code too.
-- Apply with: npx wrangler d1 execute <DB_NAME> --remote --file=migrations/0001_init.sql

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('owner','guest')),
  display_name TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (
  user_id TEXT NOT NULL REFERENCES users(id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- BYOK: only an opaque reference and metadata. Never a raw key.
CREATE TABLE IF NOT EXISTS provider_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  provider TEXT NOT NULL,
  credential_reference TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  scope TEXT NOT NULL CHECK (scope IN ('session','persistent')),
  created_at INTEGER NOT NULL,
  UNIQUE (user_id, provider)
);
CREATE INDEX IF NOT EXISTS idx_provider_configs_user ON provider_configs(user_id);

-- Encrypted credential ciphertext (AES-GCM under CREDENTIAL_ENCRYPTION_KEY).
-- Session-only entries may live here with expires_at; plaintext is never stored.
CREATE TABLE IF NOT EXISTS credentials (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  role TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL,
  task TEXT NOT NULL,
  priority TEXT NOT NULL DEFAULT 'normal',
  max_retries INTEGER NOT NULL DEFAULT 2,
  validation_required INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'QUEUED',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);

CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('auto','manual','hybrid')),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_workflows_user ON workflows(user_id);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  workflow_id TEXT REFERENCES workflows(id),
  objective TEXT NOT NULL,
  mode TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  final_result TEXT
);
CREATE INDEX IF NOT EXISTS idx_runs_user_started ON runs(user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  role TEXT NOT NULL,
  goal TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 2,
  score REAL,
  started_at INTEGER,
  completed_at INTEGER,
  PRIMARY KEY (run_id, id)
);
CREATE INDEX IF NOT EXISTS idx_tasks_run ON tasks(run_id);
CREATE INDEX IF NOT EXISTS idx_tasks_user_state ON tasks(user_id, state);

CREATE TABLE IF NOT EXISTS task_dependencies (
  run_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  depends_on TEXT NOT NULL,
  PRIMARY KEY (run_id, task_id, depends_on),
  FOREIGN KEY (run_id, task_id) REFERENCES tasks(run_id, id)
);

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  ts INTEGER NOT NULL,
  type TEXT NOT NULL,
  task_id TEXT,
  summary TEXT NOT NULL,
  data TEXT,
  PRIMARY KEY (run_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_events_run_seq ON events(run_id, seq);

CREATE TABLE IF NOT EXISTS claims (
  id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  source_id TEXT,
  quote TEXT,
  passed INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, id)
);

CREATE TABLE IF NOT EXISTS sources (
  id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  domain TEXT NOT NULL DEFAULT '',
  retrieved_at INTEGER NOT NULL,
  official INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, id)
);

CREATE TABLE IF NOT EXISTS validations (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  task_id TEXT NOT NULL,
  validator TEXT NOT NULL,
  passed INTEGER NOT NULL,
  reasons TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_validations_run ON validations(run_id);

CREATE TABLE IF NOT EXISTS provider_usage (
  provider TEXT NOT NULL,
  day TEXT NOT NULL,
  requests_used INTEGER NOT NULL DEFAULT 0,
  tokens_used INTEGER NOT NULL DEFAULT 0,
  reported INTEGER NOT NULL DEFAULT 0,
  reset_at INTEGER,
  status TEXT NOT NULL DEFAULT 'UNKNOWN',
  PRIMARY KEY (provider, day)
);

CREATE TABLE IF NOT EXISTS compute_jobs (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  provider_id TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  cpu INTEGER NOT NULL DEFAULT 0,
  ram_mb INTEGER NOT NULL DEFAULT 0,
  gpu INTEGER NOT NULL DEFAULT 0,
  network INTEGER NOT NULL DEFAULT 0,
  filesystem TEXT NOT NULL DEFAULT 'none',
  timeout_seconds INTEGER NOT NULL,
  submitted_at INTEGER NOT NULL,
  completed_at INTEGER,
  error_code TEXT
);
CREATE INDEX IF NOT EXISTS idx_compute_jobs_user ON compute_jobs(user_id);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  storage_reference TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id);

CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  kind TEXT NOT NULL,
  storage_reference TEXT,
  metadata TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_artifacts_run ON artifacts(run_id);

CREATE TABLE IF NOT EXISTS skills (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  source TEXT NOT NULL,
  pinned_commit TEXT,
  license TEXT,
  trust TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  installed_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_skills_user ON skills(user_id);

CREATE TABLE IF NOT EXISTS skill_versions (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id),
  version TEXT NOT NULL,
  diff TEXT NOT NULL DEFAULT '',
  approved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS skill_files (
  id TEXT PRIMARY KEY,
  skill_id TEXT NOT NULL REFERENCES skills(id),
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  UNIQUE (skill_id, path)
);
