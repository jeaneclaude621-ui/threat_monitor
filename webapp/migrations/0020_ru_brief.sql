-- Version 3.60: the longer summary of the Russian side (src/trends.py,
-- ru_brief): the summary, 3-5 narratives and quoted examples, as JSON.
ALTER TABLE trend_summaries ADD COLUMN ru_brief TEXT;
