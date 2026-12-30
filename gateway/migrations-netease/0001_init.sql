-- Business projections only. Never store credentials or cookies.
CREATE TABLE netease_app_state (
 id INTEGER PRIMARY KEY CHECK(id=1), device_id TEXT NOT NULL, s_device_id TEXT NOT NULL,
 binding_epoch INTEGER, vip_type INTEGER, liked_playlist_id TEXT, updated_at INTEGER NOT NULL
);
CREATE TABLE netease_playlist_snapshots (
 snapshot_id TEXT PRIMARY KEY NOT NULL, binding_epoch INTEGER NOT NULL CHECK(binding_epoch>0),
 playlist_id TEXT NOT NULL, action TEXT NOT NULL CHECK(action IN ('add','remove','reorder','undo')),
 before_track_ids_json TEXT NOT NULL CHECK(json_valid(before_track_ids_json)),
 expected_after_fingerprint TEXT NOT NULL, undo_of TEXT,
 status TEXT NOT NULL CHECK(status IN ('pending','ready','consumed','rejected')),
 track_count INTEGER NOT NULL CHECK(track_count=json_array_length(before_track_ids_json)),
 created_at INTEGER NOT NULL,
 CHECK((action='undo')=(undo_of IS NOT NULL))
);
CREATE INDEX netease_recent ON netease_playlist_snapshots(binding_epoch,status,created_at DESC);
CREATE INDEX netease_trim ON netease_playlist_snapshots(created_at DESC);
CREATE TABLE netease_cache (
 lane TEXT NOT NULL, binding_epoch INTEGER NOT NULL,
 resource TEXT NOT NULL, view TEXT NOT NULL CHECK(view!='playback_url'), params TEXT NOT NULL,
 value_json TEXT NOT NULL CHECK(json_valid(value_json)),
 resource_version TEXT NOT NULL, fetched_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 PRIMARY KEY(lane,binding_epoch,resource,view,params),
 CHECK((lane='anon' AND binding_epoch=0) OR (lane='user' AND binding_epoch>0))
);
CREATE INDEX netease_cache_expiry ON netease_cache(expires_at);
