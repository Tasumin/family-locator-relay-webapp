CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text UNIQUE NOT NULL,
 display_name text NOT NULL, password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS households (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, owner_id uuid NOT NULL REFERENCES users(id),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS circles (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id) ON DELETE CASCADE,
 name text NOT NULL
);
CREATE TABLE IF NOT EXISTS circle_members (
 circle_id uuid NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 sharing boolean NOT NULL DEFAULT false,
 PRIMARY KEY(circle_id,user_id)
);
CREATE TABLE IF NOT EXISTS invites (
 digest text PRIMARY KEY, circle_id uuid NOT NULL REFERENCES circles(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
 digest text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS devices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 name text NOT NULL, secret_digest text UNIQUE NOT NULL, enabled boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS devices_user ON devices(user_id);
CREATE TABLE IF NOT EXISTS latest_locations (
 device_id uuid PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE, observed_at timestamptz NOT NULL,
 lat double precision NOT NULL, lon double precision NOT NULL, speed_kmh real, accuracy_m real, altitude_m real, battery smallint
);
CREATE TABLE IF NOT EXISTS location_raw (
 device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 observed_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 lat double precision NOT NULL CHECK(lat BETWEEN -90 AND 90),
 lon double precision NOT NULL CHECK(lon BETWEEN -180 AND 180),
 speed_kmh real, accuracy_m real, altitude_m real, battery smallint, heading real,
 PRIMARY KEY(device_id,observed_at)
);
SELECT create_hypertable('location_raw','observed_at',chunk_time_interval=>interval '1 day',if_not_exists=>true);
CREATE MATERIALIZED VIEW IF NOT EXISTS location_1m WITH (timescaledb.continuous) AS
 SELECT device_id,time_bucket(interval '1 minute',observed_at) AS bucket,
 count(*) AS samples,count(speed_kmh) AS speed_samples,sum(speed_kmh::double precision) AS speed_sum,
 min(speed_kmh) AS speed_min,max(speed_kmh) AS speed_max,
 min(altitude_m) AS altitude_min,max(altitude_m) AS altitude_max,avg(altitude_m) AS altitude_avg,
 min(battery) AS battery_min,max(battery) AS battery_max,avg(accuracy_m) AS accuracy_avg
 FROM location_raw GROUP BY device_id,bucket WITH NO DATA;
CREATE MATERIALIZED VIEW IF NOT EXISTS location_5m WITH (timescaledb.continuous) AS
 SELECT device_id,time_bucket(interval '5 minutes',observed_at) AS bucket,
 count(*) AS samples,count(speed_kmh) AS speed_samples,sum(speed_kmh::double precision) AS speed_sum,
 min(speed_kmh) AS speed_min,max(speed_kmh) AS speed_max,
 min(altitude_m) AS altitude_min,max(altitude_m) AS altitude_max,avg(altitude_m) AS altitude_avg,
 min(battery) AS battery_min,max(battery) AS battery_max,avg(accuracy_m) AS accuracy_avg
 FROM location_raw GROUP BY device_id,bucket WITH NO DATA;
-- Overlapping refresh windows cover late uploads during the pilot.
-- No destructive retention is enabled until finalized trips and deletion are validated.
SELECT add_continuous_aggregate_policy('location_1m',start_offset=>interval '7 days',end_offset=>interval '1 minute',schedule_interval=>interval '5 minutes',if_not_exists=>true);
SELECT add_continuous_aggregate_policy('location_5m',start_offset=>interval '7 days',end_offset=>interval '5 minutes',schedule_interval=>interval '15 minutes',if_not_exists=>true);
CREATE TABLE IF NOT EXISTS trips (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
 started_at timestamptz NOT NULL, ended_at timestamptz NOT NULL CHECK(ended_at>=started_at),
 distance_m double precision NOT NULL, elapsed_seconds double precision NOT NULL, moving_seconds double precision NOT NULL,
 speed_min_kmh real, speed_max_kmh real, avg_moving_kmh real, avg_trip_kmh real,
 altitude_min_m real, altitude_max_m real, altitude_avg_m real,
 sample_count integer NOT NULL, route jsonb NOT NULL,
 UNIQUE(device_id,started_at)
);
