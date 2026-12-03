-- Phase C: alerts (to email, Slack, Discord, Telegram or a webhook) and weekly / monthly email reports.

-- Where alerts go. config holds the destination: { to } for email, { url } for Slack / Discord, { token, chat_id }
-- for Telegram, { url, secret } for a webhook. Secrets never go back to the browser.
CREATE TABLE alert_channels (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  kind TEXT NOT NULL,           -- email | slack | discord | telegram | webhook
  name TEXT NOT NULL,
  config JSONB NOT NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_sent_at BIGINT,
  last_error TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX alert_channels_site ON alert_channels (site_id);

-- What to alert on. Every rule sends to all of the site's enabled channels.
CREATE TABLE alert_rules (
  site_id TEXT NOT NULL,
  kind TEXT NOT NULL,           -- payment | refund | spike | drop | down | error | webhook
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  threshold REAL,               -- spike: times the usual; drop: share of the usual; payment: minimum amount (major units)
  cooldown_min INTEGER NOT NULL DEFAULT 0,
  last_fired_at BIGINT,
  PRIMARY KEY (site_id, kind)
);

CREATE TABLE alert_log (
  id BIGSERIAL PRIMARY KEY,
  site_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  ts BIGINT NOT NULL,
  delivered JSONB NOT NULL DEFAULT '[]'
);
CREATE INDEX alert_log_site ON alert_log (site_id, ts);

-- Weekly and monthly summary emails.
CREATE TABLE report_subscriptions (
  site_id TEXT NOT NULL,
  email TEXT NOT NULL,
  frequency TEXT NOT NULL,      -- weekly | monthly
  last_sent_at BIGINT,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (site_id, email, frequency)
);
