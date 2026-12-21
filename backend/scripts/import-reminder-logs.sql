-- Input: temp table reminder_import populated by the operator in this transaction.
-- Source outbox and legacy notifications must have drained before cutover.
LOCK TABLE reminder_logs IN SHARE ROW EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM reminder_import WHERE status IS DISTINCT FROM 'SENT') THEN
    RAISE EXCEPTION 'Unfinished reminders. Drain/reconcile before import.';
  END IF;
  IF EXISTS (
    SELECT FROM reminder_import i JOIN reminder_logs r USING (dedup_key)
    WHERE (i.booking_id,i.user_id,i.court_id,i.booking_date,i.start_time,i.end_time,i.lead_hours,i.status)
       IS DISTINCT FROM
          (r.booking_id,r.user_id,r.court_id,r.booking_date,r.start_time,r.end_time,r.lead_hours,r.status)
  ) THEN
    RAISE EXCEPTION 'Conflicting reminder identity. Reconcile offline.';
  END IF;
END $$;
INSERT INTO reminder_logs
  (id,booking_id,user_id,court_id,booking_date,start_time,end_time,lead_hours,status,dedup_key,reminded_at,created_at)
SELECT id,booking_id,user_id,court_id,booking_date,start_time,end_time,lead_hours,status,dedup_key,reminded_at,created_at
FROM reminder_import ON CONFLICT (dedup_key) DO NOTHING;
SELECT count(*) AS matched FROM reminder_import JOIN reminder_logs USING (dedup_key);
