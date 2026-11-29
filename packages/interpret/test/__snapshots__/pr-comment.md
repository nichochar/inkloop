<!-- inkloop:review rev_1 -->
### Handwritten review: Cache invalidation plan

Revision 2 · 5 annotations, 5 form fields, 1 unclassified mark

**a1** · L3-L6 · struck through → replace
> `on every write`

**Note:** `Only on schema change` _(low confidence)_ _(also read as: `Only on scheme change`)_ · [crop](https://hub.example/files/rev_1/crops/a1.png?sig=x)

**a2** · L8-L11 · underlined → emphasize · _medium confidence_
> `cache.fetch(user_id)`
>
> <sub>not found in the printed text; check the crop</sub>

[crop](https://hub.example/files/rev_1/crops/a2.png?sig=x)

**a3** · L13-L15 · margin note → question · _medium confidence_

**Note:** _unreadable_ · [crop](https://hub.example/files/rev_1/crops/a3.png?sig=x)

**a4** · page 2 · highlighted → emphasize · _medium confidence_
> `net revenue rose 4%`
>
> <sub>read from the page image, not checked against text</sub>

[crop](https://hub.example/files/rev_1/crops/a4.png?sig=x)

**a5** · L13-L15 · bracketed → comment

**Note:** `rollout <= 1 wk *max*` · [crop](https://hub.example/files/rev_1/crops/a5.png?sig=x)

#### Form answers

- [x] Ship behind a flag (p2)
- [ ] Write the migration (p2)
- [?] Tell the on-call team (p2): unclear mark, see [crop](https://hub.example/files/rev_1/crops/field-cb3.png?sig=x)
- What is the rollback plan? (p2): `Revert the flag, then purge get_user keys` (medium confidence), [crop](https://hub.example/files/rev_1/crops/field-ans1.png?sig=x)
- Anything else? (p2): no answer written

#### Unclassified ink

- page 1 · [crop](https://hub.example/files/rev_1/crops/ink-p1c5.png?sig=x)

<sub>Doc a1b2c3 · claude-haiku-5-5, gemini-3.1-flash-lite, claude-sonnet-5-5. Two models read 3 of 4 handwritten notes; 1 was read by one model only because the other gave no answer. Notes are model readings of handwriting; the crops are the ground truth. Confidence is shown where it is not high.</sub>
