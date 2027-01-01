/** Minimum released playlist layout for partial pre-V20 migration fixtures. */
export const LEGACY_PLAYLIST_TABLES = `
  CREATE TABLE IF NOT EXISTS playlists (id INTEGER PRIMARY KEY, name TEXT NOT NULL, description TEXT,
    cover_path TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT);
  CREATE TABLE IF NOT EXISTS playlist_video (playlist_id INTEGER, video_id INTEGER, position INTEGER,
    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (playlist_id,video_id));
  CREATE TABLE IF NOT EXISTS playlist_links (id INTEGER PRIMARY KEY, playlist_id INTEGER, label TEXT, url TEXT,
    normalized_url TEXT, position INTEGER DEFAULT 0);
`
