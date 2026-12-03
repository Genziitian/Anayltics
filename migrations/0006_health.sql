-- Phase B: site health. Web vitals and JavaScript errors from real visits, uptime monitors and a status page.

-- Core Web Vitals (plus FCP and TTFB) from one page load. Milliseconds, except CLS (unitless).
CREATE TABLE vitals (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  session_id TEXT NOT NULL,
  path TEXT NOT NULL,
  device TEXT,
  browser TEXT,
  country TEXT,
  lcp REAL,
  inp REAL,
  cls REAL,
  fcp REAL,
  ttfb REAL
);
CREATE INDEX vitals_site_time ON vitals (site_id, ts);

-- JavaScript errors, grouped by message and where they were thrown.
CREATE TABLE error_groups (
  site_id TEXT NOT NULL,
  id TEXT NOT NULL,          -- hash of the normalised message + top stack frame
  message TEXT NOT NULL,
  source TEXT,               -- file:line of the top frame
  first_seen BIGINT NOT NULL,
  last_seen BIGINT NOT NULL,
  resolved_at BIGINT,        -- set when marked resolved; cleared when the error comes back
  PRIMARY KEY (site_id, id)
);

CREATE TABLE errors (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  session_id TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  path TEXT NOT NULL,
  browser TEXT,
  os TEXT,
  device TEXT,
  stack TEXT
);
CREATE INDEX errors_site_time ON errors (site_id, ts);
CREATE INDEX errors_group ON errors (site_id, group_id, ts);

-- Uptime monitors: an HTTP check of a URL every few minutes, from the GI Tracker server.
CREATE TABLE monitors (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  interval_s INTEGER NOT NULL DEFAULT 60,
  timeout_ms INTEGER NOT NULL DEFAULT 10000,
  expect_status INTEGER,     -- NULL: any 2xx/3xx counts as up
  keyword TEXT,              -- optional text the page must contain
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  on_status_page BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'unknown',   -- up | down | unknown
  status_since BIGINT,
  fails INTEGER NOT NULL DEFAULT 0,         -- consecutive failed checks
  last_checked_at BIGINT,
  created_at BIGINT NOT NULL
);
CREATE INDEX monitors_site ON monitors (site_id);

CREATE TABLE monitor_checks (
  monitor_id TEXT NOT NULL,
  ts BIGINT NOT NULL,
  ok BOOLEAN NOT NULL,
  status INTEGER,
  ms INTEGER,
  error TEXT
);
CREATE INDEX monitor_checks_time ON monitor_checks (monitor_id, ts);

CREATE TABLE incidents (
  id BIGSERIAL PRIMARY KEY,
  monitor_id TEXT NOT NULL,
  site_id TEXT NOT NULL,
  started_at BIGINT NOT NULL,
  ended_at BIGINT,
  cause TEXT
);
CREATE INDEX incidents_monitor ON incidents (monitor_id, started_at);

-- A public status page at /status/<site id>.
ALTER TABLE sites ADD COLUMN status_page BOOLEAN NOT NULL DEFAULT FALSE;
