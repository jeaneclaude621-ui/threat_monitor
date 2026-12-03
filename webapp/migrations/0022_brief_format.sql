-- Version 3.62: a brief is a PDF report or a presentation (.pptx); the file
-- is in the same `pdf` column either way.
ALTER TABLE briefs ADD COLUMN format TEXT;
