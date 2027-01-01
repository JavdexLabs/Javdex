// SQLite schema. Executed on startup (idempotent via IF NOT EXISTS).

// Immutable v8 schema snapshot. Later classification changes belong in later migrations.
export const CLASSIFICATION_V8_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS organizations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_name TEXT NOT NULL,
    image_path TEXT,
    summary TEXT,
    country_region TEXT,
    founded_year INTEGER,
    ended_year INTEGER,
    status TEXT NOT NULL DEFAULT 'unknown'
        CHECK(status IN ('unknown', 'active', 'inactive')),
    parent_organization_id INTEGER,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (parent_organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
    CHECK(founded_year IS NULL OR founded_year BETWEEN 1 AND 9999),
    CHECK(ended_year IS NULL OR ended_year BETWEEN 1 AND 9999),
    CHECK(founded_year IS NULL OR ended_year IS NULL OR founded_year <= ended_year)
);
CREATE INDEX IF NOT EXISTS idx_organizations_parent
    ON organizations(parent_organization_id);
CREATE INDEX IF NOT EXISTS idx_organizations_updated_at
    ON organizations(updated_at);

CREATE TABLE IF NOT EXISTS organization_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    type TEXT NOT NULL CHECK(type IN ('main', 'alias')),
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    UNIQUE (organization_id, name)
);
CREATE INDEX IF NOT EXISTS idx_organization_names_normalized
    ON organization_names(normalized_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_organization_names_one_main
    ON organization_names(organization_id)
    WHERE type = 'main';

CREATE TABLE IF NOT EXISTS organization_name_ownership (
    normalized_name TEXT PRIMARY KEY CHECK(length(normalized_name) > 0),
    organization_id INTEGER NOT NULL,
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_organization_name_ownership_organization
    ON organization_name_ownership(organization_id);

CREATE TABLE IF NOT EXISTS organization_roles (
    organization_id INTEGER NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('maker', 'publisher')),
    PRIMARY KEY (organization_id, role),
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_organization_roles_role
    ON organization_roles(role);

CREATE TABLE IF NOT EXISTS organization_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    organization_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    UNIQUE (organization_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_organization_links_organization
    ON organization_links(organization_id, position);

CREATE TABLE IF NOT EXISTS directors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_name TEXT NOT NULL,
    image_path TEXT,
    summary TEXT,
    country_region TEXT,
    birth_date TEXT,
    death_date TEXT,
    birth_place TEXT,
    career_start_year INTEGER,
    career_end_year INTEGER,
    status TEXT NOT NULL DEFAULT 'unknown'
        CHECK(status IN ('unknown', 'active', 'paused', 'retired', 'deceased')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CHECK(career_start_year IS NULL OR career_start_year BETWEEN 1 AND 9999),
    CHECK(career_end_year IS NULL OR career_end_year BETWEEN 1 AND 9999),
    CHECK(career_start_year IS NULL OR career_end_year IS NULL OR career_start_year <= career_end_year),
    CHECK(birth_date IS NULL OR death_date IS NULL OR birth_date <= death_date)
);
CREATE INDEX IF NOT EXISTS idx_directors_updated_at ON directors(updated_at);

CREATE TABLE IF NOT EXISTS director_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    director_id INTEGER NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    type TEXT NOT NULL CHECK(type IN ('main', 'alias')),
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (director_id) REFERENCES directors(id) ON DELETE CASCADE,
    UNIQUE (director_id, name)
);
CREATE INDEX IF NOT EXISTS idx_director_names_normalized
    ON director_names(normalized_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_director_names_one_main
    ON director_names(director_id)
    WHERE type = 'main';

CREATE TABLE IF NOT EXISTS director_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    director_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (director_id) REFERENCES directors(id) ON DELETE CASCADE,
    UNIQUE (director_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_director_links_director
    ON director_links(director_id, position);

CREATE TABLE IF NOT EXISTS series (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_name TEXT NOT NULL,
    image_path TEXT,
    summary TEXT,
    owner_organization_id INTEGER,
    parent_series_id INTEGER,
    start_year INTEGER,
    end_year INTEGER,
    status TEXT NOT NULL DEFAULT 'unknown'
        CHECK(status IN ('unknown', 'ongoing', 'completed', 'discontinued')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
    FOREIGN KEY (parent_series_id) REFERENCES series(id) ON DELETE SET NULL,
    CHECK(start_year IS NULL OR start_year BETWEEN 1 AND 9999),
    CHECK(end_year IS NULL OR end_year BETWEEN 1 AND 9999),
    CHECK(start_year IS NULL OR end_year IS NULL OR start_year <= end_year)
);
CREATE INDEX IF NOT EXISTS idx_series_owner ON series(owner_organization_id);
CREATE INDEX IF NOT EXISTS idx_series_parent ON series(parent_series_id);
CREATE INDEX IF NOT EXISTS idx_series_updated_at ON series(updated_at);

CREATE TABLE IF NOT EXISTS series_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    series_id INTEGER NOT NULL,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    type TEXT NOT NULL CHECK(type IN ('main', 'alias')),
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE CASCADE,
    UNIQUE (series_id, name)
);
CREATE INDEX IF NOT EXISTS idx_series_names_normalized
    ON series_names(normalized_name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_series_names_one_main
    ON series_names(series_id)
    WHERE type = 'main';

CREATE TABLE IF NOT EXISTS series_name_ownership (
    owner_organization_id INTEGER,
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    series_id INTEGER NOT NULL,
    FOREIGN KEY (owner_organization_id) REFERENCES organizations(id) ON DELETE CASCADE,
    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_series_name_ownership_scope
    ON series_name_ownership(COALESCE(owner_organization_id, 0), normalized_name);
CREATE INDEX IF NOT EXISTS idx_series_name_ownership_series
    ON series_name_ownership(series_id);

CREATE TABLE IF NOT EXISTS series_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    series_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE CASCADE,
    UNIQUE (series_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_series_links_series
    ON series_links(series_id, position);
`

export const PENDING_LOCAL_FILE_DELETIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_local_file_deletions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    original_path TEXT NOT NULL UNIQUE,
    staged_path TEXT NOT NULL UNIQUE,
    device_id INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'prepared' CHECK(state IN ('prepared', 'committed')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pending_local_file_deletions_state
    ON pending_local_file_deletions(state);
`

export const VIDEO_SOURCES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS video_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    external_code TEXT,
    url TEXT,
    title TEXT,
    fetched_at TEXT,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    UNIQUE (video_id, source)
);
CREATE INDEX IF NOT EXISTS idx_video_sources_video_id ON video_sources(video_id);
`

export const MEDIA_LIBRARY_CORE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS media_libraries (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK(length(trim(name)) > 0),
    icon TEXT NOT NULL DEFAULT 'library'
        CHECK(icon IN ('library', 'film', 'folder', 'hard-drive', 'cloud', 'star')),
    color TEXT NOT NULL DEFAULT 'slate'
        CHECK(color IN ('slate', 'blue', 'violet', 'rose', 'amber', 'green')),
    position INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
    is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_libraries_one_default
    ON media_libraries(is_default) WHERE is_default = 1;
CREATE INDEX IF NOT EXISTS idx_media_libraries_status_position
    ON media_libraries(status, position, id);

CREATE TABLE IF NOT EXISTS media_library_configs (
    library_id INTEGER PRIMARY KEY,
    auto_scan_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_scan_enabled IN (0, 1)),
    auto_scan_interval_minutes INTEGER NOT NULL DEFAULT 1440
        CHECK(auto_scan_interval_minutes BETWEEN 5 AND 10080),
    min_import_duration_minutes INTEGER NOT NULL DEFAULT 30
        CHECK(min_import_duration_minutes BETWEEN 0 AND 1440),
    auto_merge_same_code_resources INTEGER NOT NULL DEFAULT 1
        CHECK(auto_merge_same_code_resources IN (0, 1)),
    remove_resource_less_memberships INTEGER NOT NULL DEFAULT 0
        CHECK(remove_resource_less_memberships IN (0, 1)),
    auto_import_local_nfo INTEGER NOT NULL DEFAULT 1
        CHECK(auto_import_local_nfo IN (0, 1)),
    default_video_scraper TEXT,
    default_sort_by TEXT NOT NULL DEFAULT 'release_date'
        CHECK(default_sort_by IN ('add_time', 'release_date', 'rating', 'code')),
    default_sort_dir TEXT NOT NULL DEFAULT 'desc' CHECK(default_sort_dir IN ('asc', 'desc')),
    include_in_home_discovery INTEGER NOT NULL DEFAULT 1
        CHECK(include_in_home_discovery IN (0, 1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    legacy_settings_imported_at TEXT,
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS media_library_roots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id INTEGER NOT NULL,
    path TEXT NOT NULL CHECK(length(trim(path)) > 0),
    normalized_path TEXT NOT NULL CHECK(length(normalized_path) > 0),
    real_path TEXT,
    normalized_real_path TEXT,
    device_id TEXT,
    inode TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    state TEXT NOT NULL DEFAULT 'active'
        CHECK(state IN ('active', 'pending_removal', 'disabled', 'archived')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE,
    UNIQUE (id, library_id),
    CHECK((real_path IS NULL) = (normalized_real_path IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_library_roots_managed_path
    ON media_library_roots(normalized_path)
    WHERE state IN ('active', 'pending_removal');
CREATE UNIQUE INDEX IF NOT EXISTS idx_media_library_roots_managed_real_path
    ON media_library_roots(normalized_real_path)
    WHERE state IN ('active', 'pending_removal') AND normalized_real_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_media_library_roots_library_state_position
    ON media_library_roots(library_id, state, position, id);

INSERT OR IGNORE INTO media_libraries (
    id, name, position, status, is_default, revision
) VALUES (1, '默认媒体库', 0, 'active', 1, 1);
INSERT OR IGNORE INTO media_library_configs (library_id) VALUES (1);
`

export const MEDIA_LIBRARY_FILENAME_CODE_MIGRATION_SQL = `
ALTER TABLE media_library_configs
    ADD COLUMN use_filename_as_code INTEGER NOT NULL DEFAULT 0
        CHECK(use_filename_as_code IN (0, 1));
`

export const MEDIA_LIBRARY_MEMBERSHIP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS library_video_memberships (
    library_id INTEGER NOT NULL,
    video_id INTEGER NOT NULL,
    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    added_via TEXT NOT NULL DEFAULT 'manual' CHECK(added_via IN ('scan', 'manual', 'shared')),
    is_pinned INTEGER NOT NULL DEFAULT 0 CHECK(is_pinned IN (0, 1)),
    is_hidden INTEGER NOT NULL DEFAULT 0 CHECK(is_hidden IN (0, 1)),
    discovery_key INTEGER NOT NULL CHECK(discovery_key BETWEEN 0 AND 2147483647),
    PRIMARY KEY (library_id, video_id),
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_library_video_memberships_video
    ON library_video_memberships(video_id, library_id);
CREATE INDEX IF NOT EXISTS idx_library_video_memberships_library_added
    ON library_video_memberships(library_id, is_hidden, added_at DESC, video_id);
CREATE INDEX IF NOT EXISTS idx_library_video_memberships_recent
    ON library_video_memberships(is_hidden, added_at DESC, video_id, library_id);
CREATE INDEX IF NOT EXISTS idx_library_video_memberships_discovery
    ON library_video_memberships(library_id, is_hidden, discovery_key, video_id);

CREATE TABLE IF NOT EXISTS video_lifecycle_operations (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('remove-from-library', 'move-resource', 'delete-globally')),
    input_hash TEXT NOT NULL,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_lifecycle_operations_created
    ON video_lifecycle_operations(created_at);
`

const VIDEO_RESOURCES_TABLE_SQL = `
CREATE TABLE IF NOT EXISTS video_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id INTEGER NOT NULL,
    video_id INTEGER NOT NULL,
    root_id INTEGER,
    kind TEXT NOT NULL CHECK(kind IN ('local', 'direct', 'web', 'magnet', 'ed2k')),
    locator TEXT NOT NULL,
    resource_key TEXT NOT NULL,
    source_identity TEXT,
    strm_source_path TEXT,
    size_bytes INTEGER,
    duration_seconds INTEGER,
    file_mtime_ms INTEGER,
    display_name TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0, 1)),
    add_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (library_id, video_id)
        REFERENCES library_video_memberships(library_id, video_id) ON DELETE CASCADE,
    FOREIGN KEY (root_id, library_id)
        REFERENCES media_library_roots(id, library_id) ON DELETE RESTRICT,
    UNIQUE (library_id, resource_key),
    CHECK(
      (kind = 'local' AND source_identity IS NOT NULL AND strm_source_path IS NULL)
      OR (kind != 'local' AND strm_source_path IS NOT NULL AND source_identity IS NOT NULL)
      OR (kind != 'local' AND strm_source_path IS NULL AND source_identity IS NULL)
    )
);
`
const VIDEO_RESOURCES_INDEXES_SQL = `
CREATE INDEX IF NOT EXISTS idx_video_resources_video_id ON video_resources(video_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_video_resources_library_source_identity
    ON video_resources(library_id, source_identity) WHERE source_identity IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_video_resources_primary
    ON video_resources(library_id, video_id) WHERE is_primary = 1;
CREATE INDEX IF NOT EXISTS idx_video_resources_library_video
    ON video_resources(library_id, video_id, is_primary, id);
CREATE INDEX IF NOT EXISTS idx_video_resources_library_video_kind
    ON video_resources(library_id, video_id, kind, is_primary DESC, add_time, id);
CREATE INDEX IF NOT EXISTS idx_video_resources_library_kind
    ON video_resources(library_id, kind, video_id);
CREATE INDEX IF NOT EXISTS idx_video_resources_root ON video_resources(root_id);
CREATE INDEX IF NOT EXISTS idx_video_resources_strm_source_path
    ON video_resources(library_id, strm_source_path);
`

export const MEDIA_LIBRARY_VIDEO_RESOURCES_SCHEMA_SQL = VIDEO_RESOURCES_TABLE_SQL + VIDEO_RESOURCES_INDEXES_SQL

export const MEDIA_LIBRARY_PENDING_SCAN_RESOURCES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_scan_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id INTEGER NOT NULL,
    group_id INTEGER NOT NULL,
    root_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    normalized_path TEXT NOT NULL,
    source_kind TEXT NOT NULL DEFAULT 'local' CHECK(source_kind IN ('local', 'strm')),
    target_kind TEXT CHECK(target_kind IN ('direct', 'web', 'magnet', 'ed2k')),
    target_locator TEXT,
    target_key TEXT,
    size_bytes INTEGER,
    duration_seconds INTEGER,
    file_mtime_ms INTEGER,
    display_name TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id, library_id)
        REFERENCES pending_scan_groups(id, library_id) ON DELETE CASCADE,
    FOREIGN KEY (root_id, library_id)
        REFERENCES media_library_roots(id, library_id) ON DELETE RESTRICT,
    UNIQUE (library_id, normalized_path)
);
CREATE INDEX IF NOT EXISTS idx_pending_scan_resources_group
    ON pending_scan_resources(library_id, group_id);
CREATE INDEX IF NOT EXISTS idx_pending_scan_resources_root
    ON pending_scan_resources(library_id, root_id);
`

export const MEDIA_LIBRARY_PENDING_SCAN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_scan_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id INTEGER NOT NULL,
    normalized_code TEXT NOT NULL CHECK(length(normalized_code) > 0),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE,
    UNIQUE (library_id, normalized_code),
    UNIQUE (id, library_id)
);
CREATE INDEX IF NOT EXISTS idx_pending_scan_groups_library_updated
    ON pending_scan_groups(library_id, updated_at, id);

${MEDIA_LIBRARY_PENDING_SCAN_RESOURCES_SCHEMA_SQL}
`

/** Historical v15 migration only. Retired in v23. */
export const PENDING_RESOURCE_IDENTITIES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_resource_identities (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    library_id INTEGER NOT NULL,
    root_id INTEGER NOT NULL,
    file_path TEXT NOT NULL CHECK(length(trim(file_path)) > 0),
    normalized_path TEXT NOT NULL CHECK(length(normalized_path) > 0),
    source_kind TEXT NOT NULL CHECK(source_kind IN ('local', 'strm')),
    target_kind TEXT CHECK(target_kind IN ('direct', 'web', 'magnet', 'ed2k')),
    target_locator TEXT,
    target_key TEXT,
    filename_code TEXT NOT NULL CHECK(length(filename_code) > 0),
    nfo_code TEXT NOT NULL CHECK(length(nfo_code) > 0),
    size_bytes INTEGER,
    file_mtime_ms INTEGER,
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE,
    FOREIGN KEY (root_id, library_id)
        REFERENCES media_library_roots(id, library_id) ON DELETE CASCADE,
    UNIQUE (library_id, normalized_path),
    CHECK(
      (source_kind = 'local' AND target_kind IS NULL AND target_locator IS NULL AND target_key IS NULL)
      OR
      (source_kind = 'strm' AND target_kind IS NOT NULL AND target_locator IS NOT NULL
        AND target_key IS NOT NULL)
    )
);
CREATE INDEX IF NOT EXISTS idx_pending_resource_identities_library_updated
    ON pending_resource_identities(library_id, updated_at, id);
CREATE INDEX IF NOT EXISTS idx_pending_resource_identities_root
    ON pending_resource_identities(library_id, root_id, normalized_path);
`

export const MEDIA_LIBRARY_SCAN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS library_scan_runs (
    id TEXT PRIMARY KEY,
    library_id INTEGER NOT NULL,
    config_revision INTEGER NOT NULL,
    trigger TEXT NOT NULL CHECK(trigger IN ('manual', 'automatic', 'initial', 'root')),
    status TEXT NOT NULL
        CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled', 'unavailable')),
    started_at TEXT NOT NULL,
    finished_at TEXT,
    summary_json TEXT,
    audit_json TEXT,
    error_summary TEXT,
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_library_scan_runs_library_started
    ON library_scan_runs(library_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_library_scan_runs_status_started
    ON library_scan_runs(status, started_at);

CREATE TABLE IF NOT EXISTS media_library_scan_state (
    library_id INTEGER PRIMARY KEY,
    active_run_id TEXT,
    last_status TEXT CHECK(last_status IS NULL OR last_status IN
        ('queued', 'running', 'completed', 'failed', 'cancelled', 'unavailable')),
    last_started_at TEXT,
    last_finished_at TEXT,
    last_successful_at TEXT,
    last_summary_json TEXT,
    last_error TEXT,
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    FOREIGN KEY (library_id) REFERENCES media_libraries(id) ON DELETE CASCADE,
    FOREIGN KEY (active_run_id) REFERENCES library_scan_runs(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS library_unrecognized_files (
    library_id INTEGER NOT NULL,
    root_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    normalized_path TEXT NOT NULL,
    reason TEXT,
    scan_run_id TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (library_id, normalized_path),
    FOREIGN KEY (root_id, library_id)
        REFERENCES media_library_roots(id, library_id) ON DELETE CASCADE,
    FOREIGN KEY (scan_run_id) REFERENCES library_scan_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_library_unrecognized_files_root
    ON library_unrecognized_files(library_id, root_id, normalized_path);

CREATE TABLE IF NOT EXISTS library_root_cleanup_jobs (
    id TEXT PRIMARY KEY,
    library_id INTEGER NOT NULL,
    root_id INTEGER NOT NULL,
    state TEXT NOT NULL DEFAULT 'pending'
        CHECK(state IN ('pending', 'running', 'completed', 'failed', 'cancelled')),
    requested_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT,
    last_error TEXT,
    root_path TEXT NOT NULL,
    normalized_root_path TEXT NOT NULL,
    normalized_real_path TEXT,
    device_id TEXT,
    inode TEXT,
    config_revision INTEGER NOT NULL,
    FOREIGN KEY (root_id, library_id)
        REFERENCES media_library_roots(id, library_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_library_root_cleanup_jobs_active_root
    ON library_root_cleanup_jobs(root_id)
    WHERE state IN ('pending', 'running');
CREATE INDEX IF NOT EXISTS idx_library_root_cleanup_jobs_library_state
    ON library_root_cleanup_jobs(library_id, state, requested_at);

INSERT OR IGNORE INTO media_library_scan_state (library_id) VALUES (1);
`

/**
 * Scan audit storage/state constraints only: audit business fields and writer/page byte
 * budgets remain reader/writer responsibilities. No payload-size ceiling here.
 * Publishing requires the run's terminal update first, in the same transaction;
 * these triggers cannot enforce that callers use one transaction for both steps.
 */
export const SCAN_AUDIT_ENTRIES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS library_scan_audit_manifests (
    run_id TEXT NOT NULL PRIMARY KEY REFERENCES library_scan_runs(id) ON DELETE CASCADE,
    format_version INTEGER NOT NULL DEFAULT 1 CHECK(typeof(format_version) = 'integer' AND format_version = 1),
    state TEXT NOT NULL DEFAULT 'collecting'
        CHECK(state IN ('collecting', 'sealed', 'published', 'abandoned')),
    meta_json TEXT NOT NULL CHECK(json_valid(meta_json) AND json_type(meta_json) = 'object'),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sealed_at TEXT,
    published_at TEXT,
    CHECK(
        (state = 'collecting' AND sealed_at IS NULL AND published_at IS NULL)
        OR (state = 'sealed' AND sealed_at IS NOT NULL AND length(sealed_at) > 0 AND published_at IS NULL)
        OR (state = 'published' AND sealed_at IS NOT NULL AND length(sealed_at) > 0
            AND published_at IS NOT NULL AND length(published_at) > 0)
        OR (state = 'abandoned' AND published_at IS NULL)
    )
);

CREATE TABLE IF NOT EXISTS library_scan_audit_entries (
    run_id TEXT NOT NULL REFERENCES library_scan_audit_manifests(run_id) ON DELETE CASCADE,
    section TEXT NOT NULL CHECK(section IN (
        'files', 'removedResources', 'promotedResources', 'deletedVideos', 'pendingGroups'
    )),
    ordinal INTEGER NOT NULL CHECK(typeof(ordinal) = 'integer' AND ordinal >= 0 AND ordinal <= 9007199254740991),
    entry_key TEXT,
    entry_json TEXT NOT NULL CHECK(json_valid(entry_json) AND json_type(entry_json) = 'object'),
    entry_bytes INTEGER NOT NULL CHECK(typeof(entry_bytes) = 'integer'
        AND entry_bytes = length(CAST(entry_json AS BLOB))),
    PRIMARY KEY(run_id, section, ordinal),
    UNIQUE(run_id, section, entry_key),
    CHECK(
        (section = 'files' AND entry_key IS NOT NULL AND length(entry_key) > 0)
        OR (section <> 'files' AND entry_key IS NULL)
    )
) WITHOUT ROWID;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_manifest_insert_guard
BEFORE INSERT ON library_scan_audit_manifests
BEGIN
    SELECT RAISE(ABORT, 'Audit manifest must start collecting on a running JSON-free run')
    WHERE NEW.state <> 'collecting'
        OR EXISTS (SELECT 1 FROM library_scan_audit_manifests WHERE run_id = NEW.run_id)
        OR NOT EXISTS (
            SELECT 1 FROM library_scan_runs
            WHERE id = NEW.run_id AND status = 'running' AND audit_json IS NULL
        );
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_manifest_update_guard
BEFORE UPDATE ON library_scan_audit_manifests
BEGIN
    SELECT RAISE(ABORT, 'Audit manifest identity is immutable')
    WHERE NEW.run_id IS NOT OLD.run_id OR NEW.format_version IS NOT OLD.format_version
        OR NEW.created_at IS NOT OLD.created_at;
    SELECT RAISE(ABORT, 'Invalid audit manifest transition')
    WHERE NOT (
        (OLD.state = 'collecting' AND NEW.state IN ('sealed', 'abandoned'))
        OR (OLD.state = 'sealed' AND NEW.state IN ('published', 'abandoned'))
        OR (OLD.state = 'collecting' AND NEW.state = 'collecting' AND NEW.meta_json IS NOT OLD.meta_json)
    );
    SELECT RAISE(ABORT, 'Audit metadata can only change while collecting on a running run')
    WHERE NEW.meta_json IS NOT OLD.meta_json AND NOT (
        OLD.state = 'collecting' AND NEW.state = 'collecting'
        AND EXISTS (SELECT 1 FROM library_scan_runs WHERE id = OLD.run_id AND status = 'running')
    );
    SELECT RAISE(ABORT, 'Audit sealed timestamp is immutable after sealing')
    WHERE OLD.state = 'sealed' AND NEW.sealed_at IS NOT OLD.sealed_at;
    SELECT RAISE(ABORT, 'Abandoning cannot set a sealed timestamp')
    WHERE OLD.state = 'collecting' AND NEW.state = 'abandoned' AND NEW.sealed_at IS NOT OLD.sealed_at;
    SELECT RAISE(ABORT, 'Sealing requires a running run')
    WHERE NEW.state = 'sealed'
        AND NOT EXISTS (SELECT 1 FROM library_scan_runs WHERE id = OLD.run_id AND status = 'running');
    SELECT RAISE(ABORT, 'Publishing requires a finished terminal run')
    WHERE NEW.state = 'published' AND NOT EXISTS (
        SELECT 1 FROM library_scan_runs WHERE id = OLD.run_id
        AND status IN ('completed', 'failed', 'cancelled', 'unavailable')
        AND finished_at IS NOT NULL AND length(finished_at) > 0
    );
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_manifest_delete_guard
BEFORE DELETE ON library_scan_audit_manifests
BEGIN
    SELECT RAISE(ABORT, 'Only abandoned audit manifests can be deleted directly')
    WHERE OLD.state <> 'abandoned' AND EXISTS (SELECT 1 FROM library_scan_runs WHERE id = OLD.run_id);
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_entry_insert_guard
BEFORE INSERT ON library_scan_audit_entries
BEGIN
    SELECT RAISE(ABORT, 'Audit entries require a collecting manifest and running run')
    WHERE NOT EXISTS (
        SELECT 1 FROM library_scan_audit_manifests m JOIN library_scan_runs r ON r.id = m.run_id
        WHERE m.run_id = NEW.run_id AND m.state = 'collecting' AND r.status = 'running'
    );
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_entry_update_guard
BEFORE UPDATE ON library_scan_audit_entries
BEGIN
    SELECT RAISE(ABORT, 'Audit entry identity is immutable')
    WHERE NEW.run_id IS NOT OLD.run_id OR NEW.section IS NOT OLD.section
        OR NEW.ordinal IS NOT OLD.ordinal OR NEW.entry_key IS NOT OLD.entry_key;
    SELECT RAISE(ABORT, 'Audit entries require collecting manifests and running runs')
    WHERE NOT EXISTS (
        SELECT 1 FROM library_scan_audit_manifests m JOIN library_scan_runs r ON r.id = m.run_id
        WHERE m.run_id = OLD.run_id AND m.state = 'collecting' AND r.status = 'running'
    ) OR NOT EXISTS (
        SELECT 1 FROM library_scan_audit_manifests m JOIN library_scan_runs r ON r.id = m.run_id
        WHERE m.run_id = NEW.run_id AND m.state = 'collecting' AND r.status = 'running'
    );
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_entry_delete_guard
BEFORE DELETE ON library_scan_audit_entries
BEGIN
    SELECT RAISE(ABORT, 'Audit entry deletion requires a collecting manifest and running run')
    WHERE EXISTS (SELECT 1 FROM library_scan_audit_manifests WHERE run_id = OLD.run_id)
        AND NOT EXISTS (
            SELECT 1 FROM library_scan_audit_manifests m JOIN library_scan_runs r ON r.id = m.run_id
            WHERE m.run_id = OLD.run_id AND m.state = 'collecting' AND r.status = 'running'
        );
END;

CREATE TRIGGER IF NOT EXISTS library_scan_audit_run_update_guard
BEFORE UPDATE ON library_scan_runs
BEGIN
    SELECT RAISE(ABORT, 'Published audit runs are immutable')
    WHERE EXISTS (SELECT 1 FROM library_scan_audit_manifests WHERE run_id = OLD.id AND state = 'published');
    SELECT RAISE(ABORT, 'Audit entries and legacy JSON cannot coexist')
    WHERE NEW.audit_json IS NOT NULL
        AND EXISTS (SELECT 1 FROM library_scan_audit_manifests WHERE run_id = OLD.id);
END;
`

/** Immutable pre-multi-library pending-scan schema used by the V11 migration. */
export const LEGACY_PENDING_SCAN_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_scan_groups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    normalized_code TEXT NOT NULL UNIQUE CHECK(length(normalized_code) > 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_pending_scan_groups_updated_at
    ON pending_scan_groups(updated_at);

CREATE TABLE IF NOT EXISTS pending_scan_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    group_id INTEGER NOT NULL,
    file_path TEXT NOT NULL,
    normalized_path TEXT NOT NULL UNIQUE,
    scan_root TEXT NOT NULL,
    source_kind TEXT NOT NULL DEFAULT 'local' CHECK(source_kind IN ('local', 'strm')),
    target_kind TEXT CHECK(target_kind IN ('direct', 'web', 'magnet', 'ed2k')),
    target_locator TEXT,
    target_key TEXT,
    size_bytes INTEGER,
    duration_seconds INTEGER,
    file_mtime_ms INTEGER,
    display_name TEXT,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (group_id) REFERENCES pending_scan_groups(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pending_scan_resources_group
    ON pending_scan_resources(group_id);
CREATE INDEX IF NOT EXISTS idx_pending_scan_resources_root
    ON pending_scan_resources(scan_root);
`

export const PENDING_VIDEO_SCRAPES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS pending_video_scrapes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    selected_fields_json TEXT NOT NULL,
    applicable_fields_json TEXT NOT NULL,
    update_mode TEXT NOT NULL CHECK(update_mode IN ('replace', 'fillEmpty', 'replaceIfPresent')),
    request_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    batch_job_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pending_video_scrapes_created_at
    ON pending_video_scrapes(created_at);

CREATE TABLE IF NOT EXISTS pending_video_scrape_sources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pending_scrape_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    plugin_name TEXT NOT NULL,
    plugin_source TEXT NOT NULL CHECK(plugin_source IN ('builtin', 'user', 'composite')),
    plugin_version TEXT,
    plugin_config_json TEXT NOT NULL,
    source_name TEXT NOT NULL,
    selected_fields_json TEXT NOT NULL,
    selected_candidate_id INTEGER,
    FOREIGN KEY (pending_scrape_id) REFERENCES pending_video_scrapes(id) ON DELETE CASCADE,
    UNIQUE (pending_scrape_id, position)
);
CREATE INDEX IF NOT EXISTS idx_pending_video_scrape_sources_pending
    ON pending_video_scrape_sources(pending_scrape_id);

CREATE TABLE IF NOT EXISTS pending_video_scrape_candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source_id INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    result_json TEXT NOT NULL,
    source_url TEXT,
    normalized_source_url TEXT,
    FOREIGN KEY (source_id) REFERENCES pending_video_scrape_sources(id) ON DELETE CASCADE,
    UNIQUE (source_id, position)
);
CREATE INDEX IF NOT EXISTS idx_pending_video_scrape_candidates_source
    ON pending_video_scrape_candidates(source_id);

CREATE TABLE IF NOT EXISTS pending_video_scrape_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    candidate_id INTEGER NOT NULL,
    field TEXT NOT NULL CHECK(field IN ('cover', 'samples', 'actressAvatar')),
    position INTEGER NOT NULL DEFAULT 0,
    remote_url TEXT,
    staged_path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    size_bytes INTEGER,
    FOREIGN KEY (candidate_id) REFERENCES pending_video_scrape_candidates(id) ON DELETE CASCADE,
    UNIQUE (candidate_id, field, position)
);
CREATE INDEX IF NOT EXISTS idx_pending_video_scrape_resources_candidate
    ON pending_video_scrape_resources(candidate_id);
`

/** Immutable V11 decision schema. Fresh databases use the library-scoped scan schema below. */
export const PENDING_VIDEO_DECISIONS_SCHEMA_SQL = `
${LEGACY_PENDING_SCAN_SCHEMA_SQL}
${PENDING_VIDEO_SCRAPES_SCHEMA_SQL}
`

export const RELATED_LINKS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS video_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    UNIQUE (video_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_video_links_video
    ON video_links(video_id, position);

CREATE TABLE IF NOT EXISTS actress_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actress_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE,
    UNIQUE (actress_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_actress_links_actress
    ON actress_links(actress_id, position);

CREATE TABLE IF NOT EXISTS playlist_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    playlist_id INTEGER NOT NULL,
    label TEXT NOT NULL,
    url TEXT NOT NULL,
    normalized_url TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    UNIQUE (playlist_id, normalized_url)
);
CREATE INDEX IF NOT EXISTS idx_playlist_links_playlist
    ON playlist_links(playlist_id, position);
`

export const AGENT_RESOURCE_CLEANUP_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_resource_cleanup (
    run_id TEXT PRIMARY KEY,
    requested_at TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
`

export const AGENT_PLATFORM_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_runs (
    id TEXT PRIMARY KEY,
    use_case TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('created', 'running', 'waiting_user', 'settled', 'failed', 'cancelled', 'recovering', 'closed')),
    active_operation_id TEXT,
    config_revision TEXT NOT NULL,
    config_snapshot_json TEXT NOT NULL,
    runtime_id TEXT NOT NULL CHECK(runtime_id = 'pi'),
    runtime_session_ref_json TEXT,
    recovery_generation INTEGER NOT NULL DEFAULT 0,
    recovery_attempted_generation INTEGER NOT NULL DEFAULT -1,
    product_state_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    closed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_agent_runs_status_updated
    ON agent_runs(status, updated_at);

${AGENT_RESOURCE_CLEANUP_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS agent_operations (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    command_kind TEXT NOT NULL CHECK(command_kind IN ('prompt', 'steer', 'follow-up', 'compact', 'abort')),
    idempotency_key TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('accepted', 'settled', 'rejected', 'failed')),
    created_at TEXT NOT NULL,
    settled_at TEXT,
    error TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE,
    UNIQUE (run_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_agent_operations_run_status
    ON agent_operations(run_id, status, created_at);

CREATE TABLE IF NOT EXISTS agent_product_journal (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    operation_id TEXT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_product_journal_run_seq
    ON agent_product_journal(run_id, seq);

CREATE TABLE IF NOT EXISTS agent_execution_history (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    runtime_id TEXT NOT NULL CHECK(runtime_id = 'pi'),
    codec_version INTEGER NOT NULL,
    audit_json TEXT NOT NULL,
    recovery_ciphertext BLOB NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    retain_until TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_execution_history_run_seq
    ON agent_execution_history(run_id, seq);

CREATE TABLE IF NOT EXISTS agent_tool_ledger (
    call_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    operation_id TEXT,
    tool_name TEXT NOT NULL,
    args_digest TEXT NOT NULL,
    effect TEXT NOT NULL CHECK(effect IN ('read', 'write', 'network', 'install', 'credential-sensitive')),
    status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'interrupted', 'uncertain', 'denied')),
    result_json TEXT,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    reconciliation_json TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_tool_ledger_run_status
    ON agent_tool_ledger(run_id, status, started_at);

CREATE TABLE IF NOT EXISTS agent_approvals (
    request_id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    call_id TEXT NOT NULL,
    args_digest TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'denied', 'consumed')),
    permit_ciphertext BLOB,
    created_at TEXT NOT NULL,
    decided_at TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_approvals_run_status
    ON agent_approvals(run_id, status, created_at);

CREATE TABLE IF NOT EXISTS agent_artifacts (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    label TEXT NOT NULL,
    ref_json TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_agent_artifacts_run_created
    ON agent_artifacts(run_id, created_at);
`

export const AGENT_METADATA_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS agent_metadata_drafts (
    id TEXT PRIMARY KEY,
    run_id TEXT,
    entity_kind TEXT NOT NULL CHECK(entity_kind IN ('video', 'actress')),
    entity_id INTEGER NOT NULL,
    adapter_schema_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL CHECK(status IN ('ready', 'applied', 'routed_to_pending', 'discarded', 'failed')),
    revision INTEGER NOT NULL DEFAULT 1,
    requested_url TEXT NOT NULL,
    resolved_url TEXT,
    display_url TEXT NOT NULL,
    source_name TEXT,
    page_title TEXT,
    payload_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL DEFAULT '[]',
    review_json TEXT,
    review_token TEXT,
    apply_idempotency_key TEXT,
    outcome_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    applied_at TEXT,
    FOREIGN KEY (run_id) REFERENCES agent_runs(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_metadata_drafts_ready_target
    ON agent_metadata_drafts(entity_kind, entity_id) WHERE status = 'ready';
CREATE INDEX IF NOT EXISTS idx_agent_metadata_drafts_run
    ON agent_metadata_drafts(run_id, updated_at);

CREATE TABLE IF NOT EXISTS agent_metadata_draft_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    draft_id TEXT NOT NULL,
    field TEXT NOT NULL CHECK(field IN ('cover', 'samples', 'actressAvatar', 'avatar', 'gallery')),
    position INTEGER NOT NULL DEFAULT 0,
    remote_url TEXT,
    staged_path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    FOREIGN KEY (draft_id) REFERENCES agent_metadata_drafts(id) ON DELETE CASCADE,
    UNIQUE (draft_id, field, position)
);
CREATE INDEX IF NOT EXISTS idx_agent_metadata_draft_resources_draft
    ON agent_metadata_draft_resources(draft_id, field, position);
`

/** Catalog identity, writer credentials, one-time tokens, claims, and operation receipts. */
export const CATALOG_PROTOCOL_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS catalog_identity (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    catalog_id TEXT NOT NULL CHECK (length(catalog_id) = 36),
    server_id TEXT CHECK (server_id IS NULL OR length(server_id) = 36),
    writer_epoch INTEGER NOT NULL DEFAULT 0 CHECK (writer_epoch >= 0),
    frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_writer_credentials (
    writer_epoch INTEGER PRIMARY KEY CHECK (writer_epoch > 0),
    secret_digest TEXT NOT NULL CHECK (length(secret_digest) = 64),
    claim_id TEXT NOT NULL CHECK (length(claim_id) = 36),
    created_at TEXT NOT NULL,
    superseded_at TEXT
);

CREATE TABLE IF NOT EXISTS catalog_one_time_tokens (
    token_digest TEXT PRIMARY KEY CHECK (length(token_digest) = 64),
    kind TEXT NOT NULL CHECK (kind IN ('initialBind', 'handoff', 'deployRecover')),
    expires_at TEXT NOT NULL,
    issued_at TEXT NOT NULL,
    consumed_at TEXT,
    claim_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_catalog_one_time_tokens_kind
    ON catalog_one_time_tokens(kind, consumed_at);

CREATE TABLE IF NOT EXISTS catalog_writer_claims (
    claim_id TEXT PRIMARY KEY CHECK (length(claim_id) = 36),
    kind TEXT NOT NULL CHECK (kind IN ('initialBind', 'handoff', 'deployRecover')),
    candidate_secret_digest TEXT NOT NULL CHECK (length(candidate_secret_digest) = 64),
    status TEXT NOT NULL CHECK (status IN ('pending', 'waitingMaintenance', 'consumed', 'expired', 'superseded')),
    writer_epoch INTEGER,
    result_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_operation_receipts (
    operation_id TEXT PRIMARY KEY CHECK (length(operation_id) = 36),
    request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
    operation TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('applied', 'rejected', 'acceptedTask')),
    writer_epoch INTEGER NOT NULL,
    result_json TEXT,
    error_code TEXT,
    created_at TEXT NOT NULL
);
`

/** Schema 21 keeps the original manager credential and adds trusted devices. */
export const CATALOG_MULTI_DEVICE_MIGRATION_SQL = `
CREATE TABLE catalog_writer_credentials_v21 (
    claim_id TEXT PRIMARY KEY CHECK(length(claim_id) = 36),
    writer_epoch INTEGER NOT NULL CHECK(writer_epoch > 0),
    secret_digest TEXT NOT NULL CHECK(length(secret_digest) = 64),
    name TEXT NOT NULL DEFAULT '管理电脑' CHECK(length(name) BETWEEN 1 AND 80),
    created_at TEXT NOT NULL,
    superseded_at TEXT
);
INSERT INTO catalog_writer_credentials_v21 (claim_id, writer_epoch, secret_digest, created_at, superseded_at)
    SELECT claim_id, writer_epoch, secret_digest, created_at, superseded_at FROM catalog_writer_credentials;
DROP TABLE catalog_writer_credentials;
ALTER TABLE catalog_writer_credentials_v21 RENAME TO catalog_writer_credentials;
CREATE UNIQUE INDEX idx_catalog_active_device_secret ON catalog_writer_credentials(secret_digest) WHERE superseded_at IS NULL;
CREATE TABLE catalog_one_time_tokens_v21 (
    token_digest TEXT PRIMARY KEY CHECK(length(token_digest) = 64),
    kind TEXT NOT NULL CHECK(kind IN ('initialBind', 'handoff', 'deployRecover', 'deviceAdd')),
    expires_at TEXT NOT NULL, issued_at TEXT NOT NULL, consumed_at TEXT, claim_id TEXT
);
INSERT INTO catalog_one_time_tokens_v21 SELECT * FROM catalog_one_time_tokens;
DROP TABLE catalog_one_time_tokens;
ALTER TABLE catalog_one_time_tokens_v21 RENAME TO catalog_one_time_tokens;
CREATE INDEX idx_catalog_one_time_tokens_kind ON catalog_one_time_tokens(kind, consumed_at);
CREATE TABLE catalog_writer_claims_v21 (
    claim_id TEXT PRIMARY KEY CHECK(length(claim_id) = 36),
    kind TEXT NOT NULL CHECK(kind IN ('initialBind', 'handoff', 'deployRecover', 'deviceAdd')),
    candidate_secret_digest TEXT NOT NULL CHECK(length(candidate_secret_digest) = 64),
    status TEXT NOT NULL CHECK(status IN ('pending', 'waitingMaintenance', 'consumed', 'expired', 'superseded')),
    writer_epoch INTEGER, result_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
INSERT INTO catalog_writer_claims_v21 SELECT * FROM catalog_writer_claims;
DROP TABLE catalog_writer_claims;
ALTER TABLE catalog_writer_claims_v21 RENAME TO catalog_writer_claims;
`

/** Official schema 18 image upload slots and crash-recovery file jobs. */
export const CATALOG_IMAGE_UPLOAD_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS catalog_image_uploads (
    upload_id TEXT PRIMARY KEY CHECK (length(upload_id) = 36),
    purpose TEXT NOT NULL CHECK (purpose IN (
      'videoCover',
      'videoSample',
      'actressAvatar',
      'actressGallery',
      'classificationImage',
      'playlistCover',
      'noteScreenshot',
      'pendingScrapeStaging'
    )),
    content_type TEXT NOT NULL CHECK (content_type IN (
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/gif',
      'image/avif'
    )),
    writer_epoch INTEGER NOT NULL,
    catalog_id TEXT NOT NULL CHECK (length(catalog_id) = 36),
    status TEXT NOT NULL CHECK (status IN (
      'reserved',
      'writing',
      'ready',
      'consumed',
      'expired',
      'failed',
      'discarding'
    )),
    rel_path TEXT,
    byte_length INTEGER CHECK (byte_length IS NULL OR byte_length >= 0),
    sha256 TEXT CHECK (sha256 IS NULL OR length(sha256) = 64),
    width INTEGER CHECK (width IS NULL OR width > 0),
    height INTEGER CHECK (height IS NULL OR height > 0),
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    consumed_by_operation_id TEXT CHECK (
      consumed_by_operation_id IS NULL OR length(consumed_by_operation_id) = 36
    ),
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_catalog_image_uploads_status_expires
    ON catalog_image_uploads(status, expires_at);

CREATE TABLE IF NOT EXISTS catalog_image_file_jobs (
    job_id TEXT PRIMARY KEY CHECK (length(job_id) = 36),
    kind TEXT NOT NULL CHECK (kind IN (
      'uploadWrite',
      'promoteToFormal',
      'deleteOrphan',
      'deleteReplaced'
    )),
    upload_id TEXT,
    rel_path TEXT NOT NULL,
    target_rel_path TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'inProgress', 'done', 'failed')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (upload_id) REFERENCES catalog_image_uploads(upload_id)
);
CREATE INDEX IF NOT EXISTS idx_catalog_image_file_jobs_status
    ON catalog_image_file_jobs(status, kind);
`

/** Official schema 19 durable catalog tasks, 10-minute plans, and server root markers. */
export const CATALOG_TASK_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS catalog_tasks (
    task_id TEXT PRIMARY KEY CHECK (length(task_id) = 36),
    catalog_id TEXT NOT NULL CHECK (length(catalog_id) = 36),
    operation_id TEXT CHECK (operation_id IS NULL OR length(operation_id) = 36),
    library_id INTEGER,
    kind TEXT NOT NULL,
    state TEXT NOT NULL CHECK (state IN (
      'queued',
      'running',
      'cancelRequested',
      'succeeded',
      'failed',
      'cancelled',
      'needsInspection'
    )),
    task_revision INTEGER NOT NULL CHECK (task_revision > 0),
    progress_seq INTEGER NOT NULL CHECK (progress_seq >= 0),
    label TEXT,
    counts_json TEXT,
    error_code TEXT,
    run_id TEXT,
    snapshot_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_catalog_tasks_catalog_updated
    ON catalog_tasks(catalog_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_catalog_tasks_library_state
    ON catalog_tasks(library_id, state);
CREATE INDEX IF NOT EXISTS idx_catalog_tasks_state
    ON catalog_tasks(state);

CREATE TABLE IF NOT EXISTS catalog_maintenance_plans (
    plan_id TEXT PRIMARY KEY CHECK (length(plan_id) = 36),
    kind TEXT NOT NULL,
    digest TEXT NOT NULL CHECK (length(digest) = 64),
    payload_json TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_catalog_maintenance_plans_expires
    ON catalog_maintenance_plans(expires_at);

CREATE TABLE IF NOT EXISTS catalog_settings (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS catalog_root_markers (
    library_id INTEGER NOT NULL,
    root_id INTEGER NOT NULL,
    initialized_at TEXT NOT NULL,
    PRIMARY KEY (library_id, root_id),
    FOREIGN KEY (root_id, library_id) REFERENCES media_library_roots(id, library_id) ON DELETE CASCADE
);
`

/**
 * F/P/A generation columns for image-apply version envelopes.
 * Classification CREATE TABLE snapshots stay on V8; columns are added here.
 */
export const CATALOG_IMAGE_VERSION_COLUMNS_SQL = `
ALTER TABLE actresses ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE organizations ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE organizations ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE directors ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE directors ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE series ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE series ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
ALTER TABLE playlists ADD COLUMN generation INTEGER NOT NULL DEFAULT 1 CHECK (generation > 0);
ALTER TABLE playlists ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0);
`

/**
 * Foreground-only playlist import staging. TEMP tables are scoped to the current SQLite
 * connection, so an unfinished import cannot survive an application restart.
 */
export const PLAYLIST_IMPORT_SESSION_SCHEMA_SQL = `
CREATE TEMP TABLE IF NOT EXISTS playlist_import_session_events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    operation_id TEXT,
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TEMP TABLE IF NOT EXISTS playlist_import_jobs (
    run_id TEXT PRIMARY KEY,
    idempotency_key TEXT NOT NULL UNIQUE,
    input_hash TEXT NOT NULL,
    policy_version INTEGER NOT NULL DEFAULT 1,
    phase TEXT NOT NULL CHECK(phase IN (
      'discovering-list', 'resolving-identities', 'waiting_user',
      'ready-to-apply', 'applying', 'completed', 'failed', 'cancelled'
    )),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    source_url TEXT NOT NULL,
    normalized_source_url TEXT NOT NULL,
    source_host TEXT NOT NULL,
    destination_kind TEXT NOT NULL CHECK(destination_kind IN ('create', 'append')),
    requested_playlist_id INTEGER,
    requested_playlist_name TEXT,
    agent_suggested_playlist_name TEXT,
    resolved_playlist_id INTEGER,
    target_library_id INTEGER NOT NULL,
    target_library_name_snapshot TEXT NOT NULL,
    auto_create_unmatched_videos INTEGER NOT NULL DEFAULT 1
        CHECK(auto_create_unmatched_videos IN (0, 1)),
    save_detail_links INTEGER NOT NULL DEFAULT 1 CHECK(save_detail_links IN (0, 1)),
    save_source_playlist_link INTEGER NOT NULL DEFAULT 0
        CHECK(save_source_playlist_link IN (0, 1)),
    counters_json TEXT NOT NULL DEFAULT '{}',
    apply_idempotency_key TEXT,
    outcome_json TEXT,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    committed_at TEXT,
    CHECK(
      (destination_kind = 'create' AND requested_playlist_id IS NULL)
      OR (destination_kind = 'append' AND requested_playlist_id IS NOT NULL)
    )
);

CREATE TEMP TABLE IF NOT EXISTS playlist_import_pages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    page_key TEXT NOT NULL,
    page_order INTEGER NOT NULL CHECK(page_order >= 0),
    page_url TEXT NOT NULL,
    normalized_page_url TEXT NOT NULL,
    document_revision TEXT NOT NULL,
    initial_view_revision TEXT NOT NULL,
    enumeration_kind TEXT NOT NULL CHECK(enumeration_kind IN (
      'static-dom', 'virtual-scroll', 'load-more'
    )),
    enumeration_status TEXT NOT NULL CHECK(enumeration_status IN ('open', 'sealed')),
    container_contract_json TEXT,
    position_mode TEXT CHECK(position_mode IS NULL OR position_mode IN (
      'aria-posinset', 'attribute', 'overlap'
    )),
    sequence_digest TEXT,
    content_hash TEXT,
    evidence_ref TEXT NOT NULL,
    advance_json TEXT,
    observed_item_count INTEGER NOT NULL DEFAULT 0 CHECK(observed_item_count >= 0),
    declared_total_items INTEGER,
    declared_total_pages INTEGER,
    checkpointed_at TEXT NOT NULL,
    sealed_at TEXT,
    FOREIGN KEY (run_id) REFERENCES playlist_import_jobs(run_id) ON DELETE CASCADE,
    UNIQUE (run_id, page_key),
    UNIQUE (run_id, page_order)
);
CREATE TEMP TABLE IF NOT EXISTS playlist_import_scroll_batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    page_id INTEGER NOT NULL,
    batch_order INTEGER NOT NULL CHECK(batch_order >= 0),
    operation_key TEXT NOT NULL,
    view_revision TEXT NOT NULL,
    container_fingerprint TEXT NOT NULL,
    scroll_top REAL NOT NULL,
    scroll_height REAL NOT NULL,
    client_height REAL NOT NULL,
    ordered_occurrence_keys_json TEXT NOT NULL,
    rendered_item_count INTEGER NOT NULL CHECK(rendered_item_count >= 0),
    new_occurrence_count INTEGER NOT NULL CHECK(new_occurrence_count >= 0),
    batch_digest TEXT NOT NULL,
    accumulated_sequence_digest TEXT NOT NULL,
    first_anchor_key TEXT,
    last_anchor_key TEXT,
    at_start INTEGER NOT NULL CHECK(at_start IN (0, 1)),
    at_end INTEGER NOT NULL CHECK(at_end IN (0, 1)),
    terminal_probe_count INTEGER NOT NULL DEFAULT 0 CHECK(terminal_probe_count >= 0),
    evidence_ref TEXT NOT NULL,
    checkpointed_at TEXT NOT NULL,
    FOREIGN KEY (page_id) REFERENCES playlist_import_pages(id) ON DELETE CASCADE,
    UNIQUE (page_id, batch_order),
    UNIQUE (page_id, operation_key)
);
CREATE TEMP TABLE IF NOT EXISTS playlist_import_frontier (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    source_page_id INTEGER,
    kind TEXT NOT NULL CHECK(kind IN ('url', 'click', 'scroll')),
    target_json TEXT NOT NULL,
    canonical_key TEXT NOT NULL,
    order_hint INTEGER,
    status TEXT NOT NULL CHECK(status IN (
      'pending', 'in-flight', 'checkpointed', 'no-progress', 'denied'
    )),
    attempt_count INTEGER NOT NULL DEFAULT 0 CHECK(attempt_count >= 0),
    replay_chain_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES playlist_import_jobs(run_id) ON DELETE CASCADE,
    FOREIGN KEY (source_page_id) REFERENCES playlist_import_pages(id) ON DELETE CASCADE,
    UNIQUE (run_id, canonical_key)
);
CREATE TEMP TABLE IF NOT EXISTS playlist_import_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id TEXT NOT NULL,
    first_page_id INTEGER NOT NULL,
    source_position INTEGER NOT NULL CHECK(source_position >= 0),
    raw_code TEXT,
    normalized_code TEXT,
    title TEXT,
    detail_url TEXT NOT NULL,
    normalized_detail_url TEXT NOT NULL,
    state TEXT NOT NULL CHECK(state IN (
      'discovered', 'needs-detail', 'needs-user',
      'planned-reuse', 'planned-create', 'applied', 'failed'
    )),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    candidate_snapshot_json TEXT,
    detail_identity_json TEXT,
    detail_evidence_ref TEXT,
    resolution_kind TEXT CHECK(resolution_kind IS NULL OR resolution_kind IN (
      'direct-code', 'detail-url', 'source-id', 'business-identity',
      'target-library-tiebreak', 'user-existing', 'user-create', 'create-no-match'
    )),
    resolved_video_id INTEGER,
    error_code TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (run_id) REFERENCES playlist_import_jobs(run_id) ON DELETE CASCADE,
    FOREIGN KEY (first_page_id) REFERENCES playlist_import_pages(id) ON DELETE CASCADE,
    UNIQUE (run_id, normalized_detail_url),
    UNIQUE (run_id, source_position)
);
CREATE TEMP TABLE IF NOT EXISTS playlist_import_page_items (
    page_id INTEGER NOT NULL,
    item_id INTEGER NOT NULL,
    source_occurrence_key TEXT NOT NULL,
    source_position INTEGER NOT NULL CHECK(source_position >= 0),
    page_position INTEGER NOT NULL CHECK(page_position >= 0),
    raw_evidence_json TEXT NOT NULL,
    PRIMARY KEY (page_id, source_occurrence_key),
    FOREIGN KEY (page_id) REFERENCES playlist_import_pages(id) ON DELETE CASCADE,
    FOREIGN KEY (item_id) REFERENCES playlist_import_items(id) ON DELETE CASCADE,
    UNIQUE (page_id, page_position)
);
CREATE TEMP TABLE IF NOT EXISTS playlist_import_decisions (
    item_id INTEGER PRIMARY KEY,
    expected_item_revision INTEGER NOT NULL CHECK(expected_item_revision > 0),
    choice_kind TEXT NOT NULL CHECK(choice_kind IN ('existing', 'create')),
    chosen_video_id INTEGER,
    decided_at TEXT NOT NULL,
    FOREIGN KEY (item_id) REFERENCES playlist_import_items(id) ON DELETE CASCADE,
    CHECK(
      (choice_kind = 'existing' AND chosen_video_id IS NOT NULL)
      OR (choice_kind = 'create' AND chosen_video_id IS NULL)
    )
);
`

const BUILTIN_PLAYLIST_SEEDS_SQL = `
INSERT INTO playlists (name, system_kind, created_at) VALUES ('我喜欢', 'favorites', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
INSERT INTO playlists (name, system_kind, created_at) VALUES ('稍后观看', 'watch_later', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`

export const BUILTIN_PLAYLISTS_SQL = `
ALTER TABLE playlists ADD COLUMN system_kind TEXT CHECK(system_kind IN ('favorites', 'watch_later'));
ALTER TABLE playlists ADD COLUMN remove_after_play INTEGER NOT NULL DEFAULT 0 CHECK(remove_after_play IN (0, 1));
CREATE UNIQUE INDEX idx_playlists_system_kind ON playlists(system_kind) WHERE system_kind IS NOT NULL;
${BUILTIN_PLAYLIST_SEEDS_SQL}
`

/** Both a new catalog and an upgrade pass through the released playlist layout. */
export const PLAYLIST_ORDER_MIGRATION_SQL = `
DELETE FROM playlists WHERE system_kind='watch_later'
  AND COALESCE(trim(description),'')='' AND COALESCE(trim(cover_path),'')=''
  AND NOT EXISTS (SELECT 1 FROM playlist_video WHERE playlist_id=playlists.id)
  AND NOT EXISTS (SELECT 1 FROM playlist_links WHERE playlist_id=playlists.id);
CREATE TEMP TABLE previous_builtins AS SELECT id,system_kind FROM playlists WHERE system_kind IS NOT NULL;
WITH positions AS MATERIALIZED (
  SELECT playlist_id,video_id,row_number() OVER (ORDER BY added_at,position,video_id)-1 AS ordinal
  FROM playlist_video WHERE playlist_id=(SELECT id FROM previous_builtins WHERE system_kind='watch_later')
)
UPDATE playlist_video SET position=positions.ordinal FROM positions
WHERE playlist_video.playlist_id=positions.playlist_id AND playlist_video.video_id=positions.video_id;

DROP INDEX idx_playlists_system_kind;
ALTER TABLE playlists DROP COLUMN remove_after_play;
ALTER TABLE playlists DROP COLUMN system_kind;
ALTER TABLE playlists ADD COLUMN system_kind TEXT CHECK(system_kind='favorites');
ALTER TABLE playlists ADD COLUMN default_sort TEXT NOT NULL DEFAULT 'added_at' CHECK(default_sort IN ('added_at','manual'));
UPDATE playlists SET system_kind='favorites' WHERE id=(SELECT id FROM previous_builtins WHERE system_kind='favorites');
UPDATE playlists SET default_sort='manual' WHERE id=(SELECT id FROM previous_builtins WHERE system_kind='watch_later');
CREATE UNIQUE INDEX idx_playlists_system_kind ON playlists(system_kind) WHERE system_kind IS NOT NULL;
DROP TABLE previous_builtins;
`

export const SCHEMA_SQL = `
PRAGMA foreign_keys = ON;

${CLASSIFICATION_V8_SCHEMA_SQL}

${MEDIA_LIBRARY_CORE_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    code TEXT NOT NULL DEFAULT '',
    title TEXT,
    summary TEXT,
    cover_path TEXT,
    poster_path TEXT,
    original_title TEXT,
    rating INTEGER DEFAULT 0,
    release_date TEXT,
    maker_organization_id INTEGER,
    publisher_organization_id INTEGER,
    series_id INTEGER,
    director_id INTEGER,
    duration_seconds INTEGER,
    scraped_status INTEGER DEFAULT 0,
    last_scraped_at TEXT,
    updated_at TEXT,
    add_time DATETIME DEFAULT CURRENT_TIMESTAMP,
    generation INTEGER NOT NULL DEFAULT 1 CHECK(generation > 0),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    FOREIGN KEY (maker_organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
    FOREIGN KEY (publisher_organization_id) REFERENCES organizations(id) ON DELETE SET NULL,
    FOREIGN KEY (series_id) REFERENCES series(id) ON DELETE SET NULL,
    FOREIGN KEY (director_id) REFERENCES directors(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_videos_code ON videos(code);
CREATE UNIQUE INDEX IF NOT EXISTS idx_videos_business_identity
    ON videos(publisher_organization_id, upper(trim(code)), release_date)
    WHERE publisher_organization_id IS NOT NULL
      AND code IS NOT NULL AND length(trim(code)) > 0
      AND release_date IS NOT NULL AND length(trim(release_date)) > 0;
CREATE INDEX IF NOT EXISTS idx_videos_add_time ON videos(add_time);
CREATE INDEX IF NOT EXISTS idx_videos_release_date ON videos(release_date);
CREATE INDEX IF NOT EXISTS idx_videos_rating ON videos(rating);
CREATE INDEX IF NOT EXISTS idx_videos_scraped_status ON videos(scraped_status);
CREATE INDEX IF NOT EXISTS idx_videos_maker_organization_id ON videos(maker_organization_id);
CREATE INDEX IF NOT EXISTS idx_videos_publisher_organization_id ON videos(publisher_organization_id);
CREATE INDEX IF NOT EXISTS idx_videos_series_id ON videos(series_id);
CREATE INDEX IF NOT EXISTS idx_videos_director_id ON videos(director_id);

${MEDIA_LIBRARY_MEMBERSHIP_SCHEMA_SQL}

${MEDIA_LIBRARY_VIDEO_RESOURCES_SCHEMA_SQL}

${PENDING_LOCAL_FILE_DELETIONS_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS actresses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    main_name TEXT UNIQUE NOT NULL,
    avatar_path TEXT,
    avatar_source_path TEXT,
    avatar_crop_json TEXT,
    poster_path TEXT,
    birth_date TEXT,
    debut_date TEXT,
    height_cm INTEGER,
    bust_cm INTEGER,
    waist_cm INTEGER,
    hip_cm INTEGER,
    cup_size TEXT,
    blood_type TEXT,
    zodiac TEXT,
    nationality TEXT,
    profile_summary TEXT,
    scraped_status INTEGER NOT NULL DEFAULT 0 CHECK(scraped_status IN (0, 1, 2)),
    last_scraped_at TEXT,
    updated_at TEXT,
    gender TEXT CHECK(gender IN ('female', 'male')),
    revision INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_actresses_scraped_status ON actresses(scraped_status);
CREATE TRIGGER IF NOT EXISTS trg_actresses_revision_after_update
AFTER UPDATE ON actresses
WHEN NEW.revision = OLD.revision
BEGIN
    UPDATE actresses SET revision = OLD.revision + 1 WHERE id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS video_actress (
    video_id INTEGER NOT NULL,
    actress_id INTEGER NOT NULL,
    PRIMARY KEY (video_id, actress_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_video_actress_actress_id ON video_actress(actress_id);

CREATE TABLE IF NOT EXISTS tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL
);

CREATE TABLE IF NOT EXISTS video_tag (
    video_id INTEGER NOT NULL,
    tag_id INTEGER NOT NULL,
    origin TEXT NOT NULL DEFAULT 'manual' CHECK(origin IN ('manual', 'scraped')),
    source TEXT,
    created_at TEXT,
    PRIMARY KEY (video_id, tag_id),
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_video_tag_tag_id ON video_tag(tag_id,origin);
CREATE INDEX IF NOT EXISTS idx_video_tag_origin ON video_tag(origin);

${VIDEO_SOURCES_SCHEMA_SQL}

CREATE TABLE IF NOT EXISTS video_external_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    source TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
    rating_average REAL,
    rating_count INTEGER,
    fetched_at TEXT,
    source_url TEXT,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE,
    UNIQUE (video_id, source)
);

CREATE TABLE IF NOT EXISTS video_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL,
    type TEXT NOT NULL,
    position INTEGER DEFAULT 0,
    remote_url TEXT,
    local_path TEXT,
    width INTEGER,
    height INTEGER,
    is_primary INTEGER DEFAULT 0,
    created_at TEXT,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_video_assets_video_type ON video_assets(video_id, type);

CREATE TABLE IF NOT EXISTS playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    cover_path TEXT,
    system_kind TEXT CHECK(system_kind IN ('favorites', 'watch_later')),
    remove_after_play INTEGER NOT NULL DEFAULT 0 CHECK(remove_after_play IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_playlists_created_at ON playlists(created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_playlists_system_kind ON playlists(system_kind) WHERE system_kind IS NOT NULL;

CREATE TABLE IF NOT EXISTS playlist_video (
    playlist_id INTEGER NOT NULL,
    video_id INTEGER NOT NULL,
    position INTEGER DEFAULT 0,
    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (playlist_id, video_id),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE,
    FOREIGN KEY (video_id) REFERENCES videos(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlist_video_video_id ON playlist_video(video_id);

CREATE TABLE IF NOT EXISTS actress_names (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actress_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    locale TEXT,
    source TEXT,
    is_primary INTEGER DEFAULT 0,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE,
    UNIQUE (actress_id, name, type)
);
CREATE INDEX IF NOT EXISTS idx_actress_names_name ON actress_names(name);
CREATE UNIQUE INDEX IF NOT EXISTS idx_actress_names_one_main
    ON actress_names(actress_id)
    WHERE type = 'main';

CREATE TABLE IF NOT EXISTS actress_name_ownership (
    normalized_name TEXT PRIMARY KEY CHECK(length(normalized_name) > 0),
    actress_id INTEGER NOT NULL,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_actress_name_ownership_actress_id
    ON actress_name_ownership(actress_id);

CREATE TABLE IF NOT EXISTS pending_actress_name_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    actress_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    locale TEXT,
    source TEXT,
    is_primary INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE,
    UNIQUE (normalized_name, actress_id, name, type)
);
CREATE INDEX IF NOT EXISTS idx_pending_actress_name_claims_normalized
    ON pending_actress_name_claims(normalized_name);
CREATE INDEX IF NOT EXISTS idx_pending_actress_name_claims_actress_id
    ON pending_actress_name_claims(actress_id);

CREATE TABLE IF NOT EXISTS pending_actress_scrapes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actress_id INTEGER NOT NULL UNIQUE,
    revision INTEGER NOT NULL DEFAULT 1,
    target_actress_revision INTEGER NOT NULL,
    plugin_name TEXT NOT NULL,
    plugin_source TEXT NOT NULL CHECK(plugin_source IN ('builtin', 'user', 'composite')),
    plugin_version TEXT,
    query_name TEXT NOT NULL,
    selected_fields_json TEXT NOT NULL,
    applicable_fields_json TEXT NOT NULL,
    update_mode TEXT NOT NULL CHECK(update_mode IN ('replace', 'fillEmpty', 'replaceIfPresent')),
    result_json TEXT NOT NULL,
    warnings_json TEXT NOT NULL,
    batch_job_id TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_pending_actress_scrapes_created_at
    ON pending_actress_scrapes(created_at);

CREATE TABLE IF NOT EXISTS pending_actress_scrape_conflicts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pending_scrape_id INTEGER NOT NULL,
    normalized_name TEXT NOT NULL CHECK(length(normalized_name) > 0),
    name TEXT NOT NULL,
    name_type TEXT NOT NULL CHECK(name_type IN ('main', 'zh', 'en', 'alias')),
    FOREIGN KEY (pending_scrape_id) REFERENCES pending_actress_scrapes(id) ON DELETE CASCADE,
    UNIQUE (pending_scrape_id, normalized_name, name, name_type)
);
CREATE INDEX IF NOT EXISTS idx_pending_actress_scrape_conflicts_name
    ON pending_actress_scrape_conflicts(normalized_name);

CREATE TABLE IF NOT EXISTS pending_actress_scrape_resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pending_scrape_id INTEGER NOT NULL,
    field TEXT NOT NULL CHECK(field IN ('avatar', 'gallery')),
    position INTEGER NOT NULL DEFAULT 0,
    remote_url TEXT,
    staged_path TEXT NOT NULL,
    width INTEGER,
    height INTEGER,
    FOREIGN KEY (pending_scrape_id) REFERENCES pending_actress_scrapes(id) ON DELETE CASCADE,
    UNIQUE (pending_scrape_id, field, position)
);
CREATE INDEX IF NOT EXISTS idx_pending_actress_scrape_resources_pending
    ON pending_actress_scrape_resources(pending_scrape_id);

CREATE TABLE IF NOT EXISTS actress_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source TEXT,
    category TEXT,
    UNIQUE (name, source)
);

CREATE TABLE IF NOT EXISTS actress_tag (
    actress_id INTEGER NOT NULL,
    tag_id INTEGER NOT NULL,
    PRIMARY KEY (actress_id, tag_id),
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE,
    FOREIGN KEY (tag_id) REFERENCES actress_tags(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_actress_tag_tag_id ON actress_tag(tag_id);

CREATE TABLE IF NOT EXISTS actress_gallery_assets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actress_id INTEGER NOT NULL,
    type TEXT NOT NULL DEFAULT 'gallery',
    position INTEGER DEFAULT 0,
    remote_url TEXT,
    local_path TEXT,
    width INTEGER,
    height INTEGER,
    created_at TEXT,
    FOREIGN KEY (actress_id) REFERENCES actresses(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_actress_gallery_assets_actress_id
    ON actress_gallery_assets(actress_id);

${MEDIA_LIBRARY_PENDING_SCAN_SCHEMA_SQL}

${PENDING_VIDEO_SCRAPES_SCHEMA_SQL}

${MEDIA_LIBRARY_SCAN_SCHEMA_SQL}

${SCAN_AUDIT_ENTRIES_SCHEMA_SQL}

${RELATED_LINKS_SCHEMA_SQL}

${CATALOG_PROTOCOL_SCHEMA_SQL}

${CATALOG_IMAGE_UPLOAD_SCHEMA_SQL}

${CATALOG_IMAGE_VERSION_COLUMNS_SQL}

${CATALOG_TASK_SCHEMA_SQL}

${AGENT_PLATFORM_SCHEMA_SQL}

${AGENT_METADATA_SCHEMA_SQL}

${BUILTIN_PLAYLIST_SEEDS_SQL}

`

const PLAYBACK_RESOURCE_COLUMNS_SQL = `
ALTER TABLE video_resources ADD COLUMN version_key TEXT;
ALTER TABLE video_resources ADD COLUMN version_label TEXT;
ALTER TABLE video_resources ADD COLUMN edition TEXT CONSTRAINT playback_edition CHECK(edition IN ('original','decensored','leaked'));
ALTER TABLE video_resources ADD COLUMN projection TEXT CONSTRAINT playback_projection CHECK(projection IN ('flat','vr','vr180','vr360'));
ALTER TABLE video_resources ADD COLUMN part_number INTEGER CHECK(part_number BETWEEN 1 AND 999);
ALTER TABLE video_resources ADD COLUMN quality TEXT;
ALTER TABLE video_resources ADD COLUMN grouping_locked INTEGER NOT NULL DEFAULT 0 CHECK(grouping_locked IN (0,1));
ALTER TABLE video_resources ADD COLUMN is_missing INTEGER NOT NULL DEFAULT 0 CHECK(is_missing IN (0,1));
`

const PLAYBACK_RESOURCE_RULES_SQL = `
CREATE INDEX idx_playback_member ON video_resources(library_id,video_id,version_key,part_number);

CREATE TRIGGER personal_no_transfer BEFORE UPDATE OF library_id, video_id ON video_resources
WHEN (NEW.library_id<>OLD.library_id OR NEW.video_id<>OLD.video_id)
AND EXISTS (SELECT 1 FROM media_libraries WHERE id IN (OLD.library_id,NEW.library_id) AND production_type='personal')
BEGIN SELECT RAISE(ABORT,'个人拍摄资源不支持迁移、拆分或合并'); END;

-- Ordinary removal of the last source is rejected by the write module. Explicit
-- root/library cleanup removes records only, preserving files on the volume.
CREATE TRIGGER personal_cleanup_after_detach AFTER DELETE ON video_resources
WHEN EXISTS (SELECT 1 FROM media_libraries WHERE id=OLD.library_id AND production_type='personal')
AND NOT EXISTS (SELECT 1 FROM video_resources WHERE video_id=OLD.video_id)
BEGIN DELETE FROM videos WHERE id=OLD.video_id; END;
`

// Only explicitly enrolled roots have a row. NULL source keeps the original local identity
// authoritative until the administrator confirms the new mount.
export const NETWORK_ROOT_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS catalog_network_roots (
    root_id INTEGER PRIMARY KEY REFERENCES media_library_roots(id) ON DELETE CASCADE,
    root_uuid TEXT NOT NULL UNIQUE,
    binding_id TEXT NOT NULL UNIQUE,
    source TEXT,
    local_device TEXT,
    local_inode TEXT,
    verified_mount TEXT,
    last_issue TEXT,
    last_device TEXT,
    last_inode TEXT,
    empty_permit TEXT,
    empty_mount TEXT,
    last_count INTEGER NOT NULL DEFAULT 0,
    verified_at TEXT,
    CHECK ((local_device IS NULL) = (local_inode IS NULL))
);
CREATE TABLE IF NOT EXISTS catalog_network_root_history (
    id INTEGER PRIMARY KEY,
    root_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    binding_id TEXT NOT NULL,
    source TEXT,
    previous_source TEXT,
    device TEXT,
    inode TEXT,
    recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`

/** V23. An ungrouped resource stands for a whole, independently selectable edition. */
export const LIBRARY_PLAYBACK_MIGRATION_SQL = `
ALTER TABLE media_libraries ADD COLUMN production_type TEXT NOT NULL DEFAULT 'studio'
  CHECK(production_type IN ('studio','personal'));
ALTER TABLE videos ADD COLUMN original_censorship TEXT CHECK(original_censorship IN ('censored','uncensored'));
${PLAYBACK_RESOURCE_COLUMNS_SQL}
${PLAYBACK_RESOURCE_RULES_SQL}

CREATE TRIGGER personal_single_library BEFORE INSERT ON library_video_memberships
WHEN NOT EXISTS (SELECT 1 FROM library_video_memberships WHERE library_id=NEW.library_id AND video_id=NEW.video_id)
AND (
  ((SELECT production_type FROM media_libraries WHERE id=NEW.library_id)='personal'
    AND ((SELECT code FROM videos WHERE id=NEW.video_id)<>'' OR EXISTS (
      SELECT 1 FROM library_video_memberships WHERE video_id=NEW.video_id)))
  OR EXISTS (SELECT 1 FROM library_video_memberships m JOIN media_libraries l ON l.id=m.library_id
    WHERE m.video_id=NEW.video_id AND l.production_type='personal')
)
BEGIN SELECT RAISE(ABORT,'个人拍摄影片不能跨库或使用番号'); END;

CREATE TRIGGER personal_forbid_code BEFORE UPDATE OF code ON videos
WHEN NEW.code<>'' AND EXISTS (SELECT 1 FROM library_video_memberships m JOIN media_libraries l
  ON l.id=m.library_id WHERE m.video_id=NEW.id AND l.production_type='personal')
BEGIN SELECT RAISE(ABORT,'个人拍摄影片不使用番号'); END;
`

// Older edition and projection CHECKs were unnamed. Keep every
// stored value and the AUTOINCREMENT high-water mark, even after deletions.
export const REBUILD_PLAYBACK_RESOURCES_SQL = `
${VIDEO_RESOURCES_TABLE_SQL.replace('IF NOT EXISTS video_resources', 'video_resources_new')}
${PLAYBACK_RESOURCE_COLUMNS_SQL.replaceAll('ALTER TABLE video_resources ', 'ALTER TABLE video_resources_new ')}
INSERT INTO video_resources_new SELECT id, library_id, video_id, root_id, kind, locator, resource_key,
  source_identity, strm_source_path, size_bytes, duration_seconds, file_mtime_ms, display_name, is_primary,
  add_time, version_key, version_label, edition, projection, part_number, quality, grouping_locked, is_missing
  FROM video_resources;
UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='video_resources'),0))
  WHERE name='video_resources_new';
DROP TABLE video_resources;
ALTER TABLE video_resources_new RENAME TO video_resources;
${VIDEO_RESOURCES_INDEXES_SQL}
${PLAYBACK_RESOURCE_RULES_SQL}
`

// Rank complete versions before any disc is removed, matching groupPlayback and playbackTitle.
function originalNoteVersions(videoId: string) {
  return `SELECT id, part_number,
      COALESCE(NULLIF(trim(label), ''), '版本 ' || dense_rank() OVER (
        PARTITION BY library_id ORDER BY preferred DESC, first_disc
      )) AS display_label
    FROM (
      SELECT id, library_id, part_number, max(is_primary) OVER edition AS preferred,
        first_value(id) OVER discs AS first_disc, first_value(version_label) OVER discs AS label
      FROM video_resources WHERE video_id = ${videoId}
      WINDOW edition AS (PARTITION BY library_id, coalesce(version_key, id)),
             discs AS (edition ORDER BY coalesce(part_number, 1), id)
    )`
}

export const VIDEO_NOTES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS video_notes (
    generation INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    video_id INTEGER REFERENCES videos(id) ON DELETE SET NULL,
    resource_id INTEGER REFERENCES video_resources(id) ON DELETE SET NULL,
    original_title TEXT,
    original_code TEXT,
    original_version TEXT,
    original_part INTEGER,
    needs_review INTEGER NOT NULL DEFAULT 0 CHECK(needs_review IN (0,1)),
    start_ms INTEGER CHECK(start_ms >= 0),
    end_ms INTEGER CHECK(end_ms IS NULL OR (start_ms IS NOT NULL AND end_ms > start_ms)),
    cover_ms INTEGER CHECK(cover_ms IS NULL OR (start_ms IS NOT NULL AND end_ms IS NOT NULL AND cover_ms >= start_ms AND cover_ms < end_ms)),
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    favorite INTEGER NOT NULL DEFAULT 0 CHECK(favorite IN (0,1)),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(revision > 0),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_video_notes_deleted ON video_notes(deleted_at, created_at DESC, generation DESC);
CREATE INDEX IF NOT EXISTS idx_video_notes_video ON video_notes(video_id);
CREATE INDEX IF NOT EXISTS idx_video_notes_resource ON video_notes(resource_id, start_ms);

CREATE TABLE IF NOT EXISTS video_note_tag (
    note_id TEXT NOT NULL REFERENCES video_notes(id) ON DELETE CASCADE,
    tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE RESTRICT,
    PRIMARY KEY (note_id, tag_id)
);
CREATE INDEX IF NOT EXISTS idx_video_note_tag_tag ON video_note_tag(tag_id, note_id);

CREATE TRIGGER IF NOT EXISTS prune_unused_note_tag AFTER DELETE ON video_note_tag
BEGIN
  DELETE FROM tags WHERE id = OLD.tag_id
    AND NOT EXISTS (SELECT 1 FROM video_tag WHERE tag_id = OLD.tag_id)
    AND NOT EXISTS (SELECT 1 FROM video_note_tag WHERE tag_id = OLD.tag_id);
END;

-- Opaque identity of an edition of a resource, independent of a note, file path
-- or device. Never keeps a resource alive. Explicit backup remapping preserves it.
CREATE TABLE IF NOT EXISTS video_note_sources (
  resource_id INTEGER PRIMARY KEY REFERENCES video_resources(id) ON DELETE CASCADE,
  offset_ms INTEGER NOT NULL DEFAULT 0,
  source_key TEXT NOT NULL DEFAULT (lower(hex(randomblob(16))))
);

-- A removed source can still be identified within a batch. Keep no paths or media rows alive.
CREATE TABLE IF NOT EXISTS video_note_detached_sources (
  note_id TEXT PRIMARY KEY REFERENCES video_notes(id) ON DELETE CASCADE,
  source_key TEXT NOT NULL
);
CREATE TRIGGER IF NOT EXISTS video_note_remember_source BEFORE UPDATE OF resource_id, video_id ON video_notes
WHEN OLD.video_id IS NOT NULL AND (NEW.video_id IS NULL OR (OLD.resource_id IS NOT NULL AND NEW.resource_id IS NULL))
BEGIN
  INSERT OR IGNORE INTO video_note_detached_sources(note_id, source_key)
    SELECT OLD.id, source_key FROM video_note_sources WHERE resource_id = OLD.resource_id;
  INSERT OR IGNORE INTO video_note_detached_sources(note_id, source_key)
    SELECT OLD.id, 'film:' || id || ':' || generation FROM videos WHERE id = OLD.video_id AND OLD.start_ms IS NULL;
END;
CREATE TRIGGER IF NOT EXISTS video_note_forget_source AFTER UPDATE OF video_id ON video_notes
WHEN NEW.video_id IS NOT NULL AND OLD.video_id IS NULL BEGIN
  DELETE FROM video_note_detached_sources WHERE note_id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS video_note_review_offsets (
  note_id TEXT PRIMARY KEY REFERENCES video_notes(id) ON DELETE CASCADE,
  offset_ms INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS video_note_clear_offset AFTER UPDATE OF needs_review ON video_notes
WHEN NEW.needs_review = 0 BEGIN
  DELETE FROM video_note_review_offsets WHERE note_id = NEW.id;
END;

CREATE TABLE IF NOT EXISTS video_note_screenshots (
  note_id TEXT NOT NULL REFERENCES video_notes(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  caption TEXT NOT NULL,
  display INTEGER NOT NULL DEFAULT 0,
  origin TEXT NOT NULL,
  image_path TEXT,
  missing_path TEXT,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  PRIMARY KEY (note_id, id),
  UNIQUE (note_id, position)
);
CREATE INDEX IF NOT EXISTS idx_video_note_screenshot_path ON video_note_screenshots(image_path);

CREATE TABLE IF NOT EXISTS video_note_storage_history (
  day TEXT PRIMARY KEY,
  delta INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS video_note_usage_added AFTER INSERT ON video_note_screenshots
WHEN NEW.image_path IS NOT NULL AND (SELECT count(*) FROM video_note_screenshots WHERE image_path = NEW.image_path) = 1
BEGIN
  INSERT INTO video_note_storage_history(day, delta) VALUES(date('now'), NEW.bytes)
    ON CONFLICT(day) DO UPDATE SET delta = delta + excluded.delta;
END;
CREATE TRIGGER IF NOT EXISTS video_note_usage_removed AFTER DELETE ON video_note_screenshots
WHEN OLD.image_path IS NOT NULL AND NOT EXISTS (SELECT 1 FROM video_note_screenshots WHERE image_path = OLD.image_path)
BEGIN
  INSERT INTO video_note_storage_history(day, delta) VALUES(date('now'), -OLD.bytes)
    ON CONFLICT(day) DO UPDATE SET delta = delta + excluded.delta;
END;

CREATE TRIGGER IF NOT EXISTS video_note_usage_missing AFTER UPDATE OF image_path ON video_note_screenshots
WHEN OLD.image_path IS NOT NULL AND NEW.image_path IS NULL AND NOT EXISTS (
  SELECT 1 FROM video_note_screenshots WHERE image_path = OLD.image_path
)
BEGIN
  INSERT INTO video_note_storage_history(day, delta) VALUES(date('now'), -OLD.bytes)
    ON CONFLICT(day) DO UPDATE SET delta = delta + excluded.delta;
END;

CREATE TRIGGER IF NOT EXISTS video_note_release_screenshot AFTER DELETE ON video_note_screenshots
WHEN OLD.image_path IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM video_note_screenshots WHERE image_path = OLD.image_path
) AND NOT EXISTS (SELECT 1 FROM clip_playlists WHERE cover_path = OLD.image_path)
BEGIN
  INSERT INTO catalog_image_file_jobs(job_id, kind, rel_path, status, created_at, updated_at)
    VALUES ('note' || lower(hex(randomblob(16))), 'deleteReplaced', OLD.image_path, 'pending',
      strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
END;

CREATE TABLE IF NOT EXISTS clip_playlists (
  cover_path TEXT,
  rule TEXT,
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS clip_playlist_notes (
  playlist_id TEXT NOT NULL REFERENCES clip_playlists(id) ON DELETE CASCADE,
  note_id TEXT NOT NULL REFERENCES video_notes(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  PRIMARY KEY (playlist_id, note_id),
  UNIQUE (playlist_id, position)
);
CREATE INDEX IF NOT EXISTS idx_clip_playlist_notes_note ON clip_playlist_notes(note_id);

-- Preserve display labels on resource and film deletion without storing paths or URLs.
CREATE TRIGGER IF NOT EXISTS video_note_review_position
AFTER UPDATE OF size_bytes, file_mtime_ms, kind, locator, duration_seconds ON video_resources
BEGIN
  UPDATE video_notes SET needs_review = 1, revision = revision + 1
   WHERE resource_id = NEW.id AND (
     OLD.kind <> NEW.kind OR (OLD.kind <> 'local' AND OLD.locator <> NEW.locator)
     OR (OLD.kind = 'local' AND (
       (OLD.size_bytes IS NOT NULL AND OLD.size_bytes <> NEW.size_bytes)
       OR (OLD.file_mtime_ms IS NOT NULL AND OLD.file_mtime_ms <> NEW.file_mtime_ms)))
     OR (NEW.duration_seconds > 0 AND OLD.duration_seconds IS NOT NEW.duration_seconds
       AND (start_ms >= NEW.duration_seconds * 1000 OR end_ms > NEW.duration_seconds * 1000))
   );
END;
CREATE TRIGGER IF NOT EXISTS video_note_detach_film BEFORE DELETE ON videos
WHEN EXISTS (SELECT 1 FROM video_notes WHERE video_id = OLD.id)
BEGIN
  UPDATE video_notes SET original_version = versions.display_label, original_part = versions.part_number,
    resource_id = NULL
  FROM (${originalNoteVersions('OLD.id')}) AS versions
  WHERE video_notes.resource_id = versions.id;
  UPDATE video_notes SET video_id = NULL, original_title = OLD.title, original_code = OLD.code,
    revision = revision + 1 WHERE video_id = OLD.id;
END;
CREATE TRIGGER IF NOT EXISTS video_note_detach_clip BEFORE DELETE ON video_resources
BEGIN
  UPDATE video_notes SET original_version = (
      SELECT display_label FROM (${originalNoteVersions('OLD.video_id')}) WHERE id = OLD.id
    ), original_part = OLD.part_number,
    original_title = COALESCE((SELECT title FROM videos WHERE id = OLD.video_id), original_title),
    original_code = COALESCE((SELECT code FROM videos WHERE id = OLD.video_id), original_code),
    video_id = NULL, resource_id = NULL, revision = revision + 1
    WHERE resource_id = OLD.id;
END;

INSERT OR IGNORE INTO video_note_sources(resource_id) SELECT id FROM video_resources;
CREATE TRIGGER IF NOT EXISTS video_note_source_added AFTER INSERT ON video_resources BEGIN
  INSERT OR IGNORE INTO video_note_sources(resource_id) VALUES (NEW.id);
END;
CREATE TRIGGER IF NOT EXISTS video_note_source_changed
AFTER UPDATE OF video_id, library_id, locator, kind, source_identity, root_id, size_bytes, file_mtime_ms ON video_resources
WHEN OLD.video_id IS NOT NEW.video_id OR OLD.library_id IS NOT NEW.library_id OR OLD.locator IS NOT NEW.locator
  OR OLD.kind IS NOT NEW.kind OR OLD.source_identity IS NOT NEW.source_identity OR OLD.root_id IS NOT NEW.root_id
  OR OLD.size_bytes IS NOT NEW.size_bytes OR OLD.file_mtime_ms IS NOT NEW.file_mtime_ms
BEGIN
  UPDATE video_note_sources SET source_key = lower(hex(randomblob(16))) WHERE resource_id = NEW.id;
END;
`
