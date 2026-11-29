# Inkloop smoke test

**Goal:** confirm that `inkloop push --upload` typesets a plan at the Manta 3:4 page size and lands it in Dropbox `Plans/` so the tablet can open it.

## Checklist

- [ ] PDF appears in `/Supernote/Document/Plans/`
- [ ] Page size is 460.8 × 614.4 pt with a wide right margin
- [ ] Open it on the Manta, add one mark, close, then sync
- [ ] The watcher writes a review to `/Inkloop/outbox/` without duplicating an existing one

## Notes

This is a short live smoke test, not a real design review.
