-- Phase H (teams): people besides the owner who can sign in. The owner stays the ADMIN_EMAIL account from the
-- server settings; everyone here is invited by the owner and sets their own password from the invite link.
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  role TEXT NOT NULL, -- admin: every site and setting; viewer: read-only dashboards of site_ids
  site_ids TEXT, -- comma-separated; NULL = every site (viewers only)
  password_hash TEXT, -- scrypt; NULL until the invite is accepted
  invite_hash TEXT UNIQUE, -- SHA-256 of the invite token; the token itself is only in the link
  invite_expires BIGINT,
  invited_at BIGINT NOT NULL,
  last_login_at BIGINT
);
