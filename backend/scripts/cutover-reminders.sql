\set ON_ERROR_STOP on
BEGIN;
CREATE TEMP TABLE reminder_import (LIKE reminder_logs INCLUDING INDEXES) ON COMMIT DROP;
\copy reminder_import(id,booking_id,user_id,court_id,booking_date,start_time,end_time,lead_hours,status,dedup_key,reminded_at,created_at) FROM 'reminders.csv' WITH (FORMAT csv, HEADER true)
\ir import-reminder-logs.sql
COMMIT;
