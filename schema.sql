CREATE TABLE IF NOT EXISTS recordings (
    id TEXT PRIMARY KEY,
    source_name TEXT NOT NULL,
    metadata_json TEXT NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS measurements (
    recording_id TEXT NOT NULL REFERENCES recordings(id),
    time_us INTEGER NOT NULL CHECK (time_us >= 0),
    pack_num INTEGER NOT NULL CHECK (pack_num >= 0),
    ax REAL NOT NULL,
    ay REAL NOT NULL,
    az REAL NOT NULL,
    wx REAL NOT NULL,
    wy REAL NOT NULL,
    wz REAL NOT NULL,
    PRIMARY KEY (recording_id, time_us),
    UNIQUE (recording_id, pack_num)
) WITHOUT ROWID;
