-- qrlive schema v1. All timestamps are epoch milliseconds.

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

-- API / MCP tokens. scope: 'read' (current link + view reporting + read-only MCP tools) or 'write' (all MCP tools).
CREATE TABLE api_tokens (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('read', 'write')),
  token_hash TEXT NOT NULL UNIQUE,
  prefix TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER
);

CREATE TABLE links (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- set when the "no usable group" alert was sent; cleared once a group is usable again
  no_group_alerted_at INTEGER
);

CREATE TABLE groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  link_id INTEGER NOT NULL REFERENCES links(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'full', 'disabled')),
  position INTEGER NOT NULL DEFAULT 0,
  current_qr_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX groups_link ON groups(link_id, position);

-- Every uploaded group QR. url = decoded link text; the original screenshot lives in R2 (r2_key), admin-only.
CREATE TABLE qr_images (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  group_name TEXT NOT NULL,
  uploaded_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  r2_key TEXT,
  content_type TEXT,
  size INTEGER
);
CREATE INDEX qr_images_group ON qr_images(group_id, uploaded_at);

-- Per-day counters. group_id = 0 when no group was available. day = local date (TIMEZONE).
-- views: popup shown (POST /view, /g/<slug> page). fetches: API / PNG requests.
CREATE TABLE daily_views (
  link_id INTEGER NOT NULL,
  group_id INTEGER NOT NULL,
  day TEXT NOT NULL,
  views INTEGER NOT NULL DEFAULT 0,
  fetches INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (link_id, group_id, day)
);
