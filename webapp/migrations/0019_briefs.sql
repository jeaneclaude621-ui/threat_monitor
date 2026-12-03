-- Version 3.59: the weekly brief (src/brief.js). One row per brief: the
-- choices as JSON, the status of the job that writes it, and the PDF.
-- The Worker also makes this table itself when missing (IF NOT EXISTS).
CREATE TABLE IF NOT EXISTS briefs (
  id          TEXT PRIMARY KEY,
  email       TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  period_from TEXT NOT NULL,
  period_to   TEXT NOT NULL,
  title       TEXT,
  status      TEXT NOT NULL,
  spec        TEXT NOT NULL,
  error       TEXT,
  mail        INTEGER NOT NULL DEFAULT 0,
  mailed_at   TEXT,
  pages       INTEGER,
  finished_at TEXT,
  pdf         BLOB
);
CREATE INDEX IF NOT EXISTS briefs_email ON briefs (email, created_at);
