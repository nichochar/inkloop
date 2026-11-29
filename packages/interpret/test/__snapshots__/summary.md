# Handwritten review: Cache invalidation plan

Doc a1b2c3, revision 2, 2 pages. 3 annotations, 5 form fields, 1 unclassified mark.
Models: claude-haiku-5-5, gemini-3.1-flash-lite, claude-sonnet-5-5. Two models read 2 of 3 handwritten notes; 1 was read by one model only because the other gave no answer.
Note texts are model readings of handwriting; the crop images are the ground truth. Confidence is shown only where it is not high.

## Annotations

1. **a1** (p1, L3-L6): struck through, intent: replace
   Marked: "on every write"
   Note: "Only on schema change"
   Crop: a1.png

2. **a2** (p1, L8-L11): underlined, intent: emphasize
   Marked: "cache.get(user_id)"
   In: "def get_user(user_id): return cache.get(user_id) or db.load(user_id)"
   Crop: a2.png

3. **a3** (p2, L13-L15): margin note, intent: question (medium confidence about the mark and its target)
   Note: "is a week enough?" (medium confidence); also read as "is 1 week enough?"
   Crop: a3.png

## Form answers

- [x] Ship behind a flag (p2)
- [ ] Write the migration (p2)
- [?] Tell the on-call team (p2): unclear mark, see crop field-cb3.png
- What is the rollback plan? (p2): "Revert the flag, then purge get_user keys" (medium confidence), crop field-ans1.png
- Anything else? (p2): no answer written

## Unclassified ink

Ink that could not be tied to a mark or a note:
- p1: ink-p1c5.png
