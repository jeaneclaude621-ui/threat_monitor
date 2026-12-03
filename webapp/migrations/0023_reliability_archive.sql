-- Version 3.63: how often things work.
-- source_reads: each read of a source (RSS feed, narrative source), summed
-- per day: how many reads, how many failed, the last error. Sent by the
-- jobs after each read (PUT /api/ingest/reads).
CREATE TABLE IF NOT EXISTS source_reads (
  day        TEXT NOT NULL,
  source     TEXT NOT NULL,
  kind       TEXT NOT NULL,
  reads      INTEGER NOT NULL DEFAULT 0,
  failed     INTEGER NOT NULL DEFAULT 0,
  items      INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_at    TEXT,
  PRIMARY KEY (day, source)
);
-- briefs: shared in the common report archive (no name, no address), and
-- how many times the file was fetched.
ALTER TABLE briefs ADD COLUMN shared INTEGER NOT NULL DEFAULT 0;
ALTER TABLE briefs ADD COLUMN downloads INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS briefs_shared ON briefs (shared, created_at);
