-- Pass 4: leases so one delivery or review is worked on by one consumer at a
-- time, a next-attempt time the cron respects, and requeue counters so work
-- whose handler keeps dying (out of memory, wall-clock kill) ends as failed.

ALTER TABLE deliveries ADD COLUMN lease_until INTEGER;      -- unix ms; a consumer holds the row until then
ALTER TABLE deliveries ADD COLUMN next_attempt_at INTEGER;  -- unix ms; earliest time a retry may run
ALTER TABLE deliveries ADD COLUMN requeues INTEGER NOT NULL DEFAULT 0;

ALTER TABLE reviews ADD COLUMN lease_until INTEGER;
ALTER TABLE reviews ADD COLUMN requeues INTEGER NOT NULL DEFAULT 0;

ALTER TABLE items ADD COLUMN requeues INTEGER NOT NULL DEFAULT 0;   -- cron re-enqueues of the current step
ALTER TABLE ink ADD COLUMN requeues INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ink ADD COLUMN touched_at INTEGER;              -- unix ms; last retry or requeue of the inspection
