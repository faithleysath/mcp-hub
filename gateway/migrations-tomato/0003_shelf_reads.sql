CREATE INDEX tomato_shelf_page ON tomato_shelf(in_shelf, modify_time DESC, book_id, synced_at, group_name);
CREATE INDEX tomato_shelf_group_page ON tomato_shelf(in_shelf, group_name, modify_time DESC, book_id, synced_at);
CREATE INDEX tomato_chapters_archived ON tomato_chapters(book_id) WHERE active_r2_key IS NOT NULL;
