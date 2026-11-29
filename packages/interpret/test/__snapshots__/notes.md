# Cache invalidation plan

Highlights and notes from 29 November 2026.

## Page 1

> on every write

Only on schema change _(uncertain reading)_

> cache.fetch(user\_id) _(approximate)_

_One more mark on this page without text; see the annotated PDF._

## Page 2

_(handwritten note, not legible; see the annotated PDF)_

> net revenue rose 4% _(wording read from the page image)_

> Rollout happens in two stages over a week.

rollout \<= 1 wk \*max\*

## Answers

- [x] Ship behind a flag
- [ ] Write the migration
- [?] Tell the on-call team
- **What is the rollback plan?** Revert the flag, then purge get\_user keys
- **Anything else?** _(no answer)_
