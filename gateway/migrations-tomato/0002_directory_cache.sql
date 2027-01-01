ALTER TABLE tomato_chapters ADD COLUMN summary_cache_key TEXT;
ALTER TABLE tomato_books ADD COLUMN toc_item_ids TEXT CHECK (toc_item_ids IS NULL OR json_valid(toc_item_ids));
