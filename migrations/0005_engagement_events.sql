-- Phase A: engagement per page, client-reported revenue, and safe JSON reads of event properties.

-- Time actually spent on a page (visible tab only) and how far down it was scrolled (0-100), per pageview.
ALTER TABLE events ADD COLUMN engaged_ms INTEGER;
ALTER TABLE events ADD COLUMN scroll SMALLINT;

-- Payments reported from the browser (gitracker('revenue', …)) can't be checked with the provider.
ALTER TABLE payments ADD COLUMN verified BOOLEAN NOT NULL DEFAULT TRUE;

-- Event properties are stored as JSON text. Older rows may hold JSON cut off mid-way; read them as NULL
-- instead of failing the whole query.
CREATE OR REPLACE FUNCTION gi_jsonb(t text) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
BEGIN
  RETURN t::jsonb;
EXCEPTION WHEN others THEN
  RETURN NULL;
END
$$;

CREATE INDEX events_goal_name ON events (site_id, name, ts) WHERE type = 'goal';
