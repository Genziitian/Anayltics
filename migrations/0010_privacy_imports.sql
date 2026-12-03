-- Phase G: privacy options and imports.

-- Cookieless mode: visitors are a hash of a daily salt, the site, IP address and browser; nothing is stored in the
-- browser. Mask PII: buyer emails and phones are stored masked with a keyed hash, so they still match.
-- Retention: raw visits and events older than this many months are deleted (NULL keeps everything).
ALTER TABLE sites ADD COLUMN cookieless BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sites ADD COLUMN mask_pii BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE sites ADD COLUMN retention_months INTEGER;

-- One random salt per UTC day. Each is deleted 35 minutes after its day ends, so old ids can't be recomputed.
CREATE TABLE daily_salts (
  day TEXT PRIMARY KEY,
  salt TEXT NOT NULL
);

-- History imported from Plausible or Google Analytics 4. Its visits and pageviews are stored as ordinary sessions and
-- events whose ids start with "imp-<import id>-", so every report includes them and deleting the import removes them.
CREATE TABLE imports (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  source TEXT NOT NULL, -- plausible, ga4
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL,
  visits INTEGER NOT NULL,
  pageviews INTEGER NOT NULL,
  skipped_days INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL
);
CREATE INDEX imports_site ON imports (site_id, created_at);
