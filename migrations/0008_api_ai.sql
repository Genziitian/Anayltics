-- Phase D: read API keys (also used by the MCP server) and Ask AI conversations.

-- Only a SHA-256 of each key is stored; the key itself is shown once, when it is created.
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,          -- first characters, so the owner can tell keys apart
  key_hash TEXT NOT NULL UNIQUE,
  site_id TEXT,                  -- NULL: every site
  created_at BIGINT NOT NULL,
  last_used_at BIGINT
);

-- Ask AI keeps each conversation exactly as the model saw it (thinking and tool calls included), so a follow-up
-- question sends the earlier turns back unchanged. TEXT, not JSONB: JSONB reorders keys, and the model checks that
-- earlier turns come back byte for byte.
CREATE TABLE ai_conversations (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL,
  title TEXT NOT NULL,
  messages TEXT NOT NULL,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);
CREATE INDEX ai_conversations_site ON ai_conversations (site_id, updated_at);
