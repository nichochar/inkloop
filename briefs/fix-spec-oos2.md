# Tiny edit to the requirements doc only

Edit `/workspace/inkloop/docs/spec-core-idea-and-requirements.md` only. Do not change proposed-solution.md or any other file. No deploy, no code.

**The issue:** OOS-2 currently says "On-device AI chat or any software running on the tablet." That is too broad for a requirements document that will go through alternatives analysis. Nicholas previously liked the *idea* of an explicit on-tablet "I'm done / Approve / Revise" action; that is already open question Q1. Declaring *all* on-device software out of scope would unfairly close a reasonable answer to Q1 (for example a small tablet action that signals a review is finished). On-device AI chat *is* out of scope for v1.

**Change OOS-2** so that:
- On-device AI chat is out of scope for v1.
- A tablet-side action or plugin is not required for v1, and is not forbidden either; whether v1 needs an explicit on-tablet "done" signal remains Q1.
- Do not prescribe a plugin, an SDK, or any implementation.

If Q1's wording should mention that this is why OOS-2 does not ban tablet-side software, you may add one short clause. Keep MUST/SHOULD/MAY and the rest of the document unchanged. Do not add time or effort estimates. Do not introduce Cloudflare, Typst, Python, or other solution technology into the spec.
