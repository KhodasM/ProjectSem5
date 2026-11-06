CREATE TABLE IF NOT EXISTS measurements (
    time_ms INTEGER PRIMARY KEY CHECK (time_ms >= 0),
    position_x REAL NOT NULL,
    position_y REAL NOT NULL,
    position_z REAL NOT NULL,
    roll REAL NOT NULL,
    pitch REAL NOT NULL,
    yaw REAL NOT NULL,
    acceleration_x REAL NOT NULL,
    acceleration_y REAL NOT NULL,
    acceleration_z REAL NOT NULL
) WITHOUT ROWID;
