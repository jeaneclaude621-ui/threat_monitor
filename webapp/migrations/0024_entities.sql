-- Version 3.66: the actors named in the incidents and events (src/entities.py),
-- one JSON document per day, served to admins only. A week kept.
CREATE TABLE IF NOT EXISTS entity_maps (
  date TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
