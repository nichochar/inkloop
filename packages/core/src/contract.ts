/**
 * How to write a document that reviews well on the tablet. This is the one
 * source of truth: the hub's MCP server instructions embed it, and section 1
 * of `skill/inkloop/SKILL.md` must contain it verbatim (a core test checks).
 * Edit it here, then paste it into the skill.
 */
export const DOCUMENT_CONTRACT = `- **Short.** Aim for under 10 tablet pages (about 250-300 words each, so under ~3000 words). Cut background Nicholas already knows.
- Markdown with clear \`##\` headings: he anchors notes to them. Short paragraphs, plain tables, code only where it matters.
- **One idea per page or less.** Start each worked example or explanation with a \`###\` heading. Keep its setup, figure and takeaway together. Inkloop moves the whole section to a fresh page when needed if it fits there. Split longer ideas into named steps yourself.
- **Draw diagrams** with a top-level Markdown fence. Use \`diagram flow\` for paths and decisions, or \`diagram sequence\` for messages over time. Write one connection per line, e.g. \`Client -> Hub: POST /items\` and \`Hub --> Client: 202\` (dashed). Reuse names exactly. Use \`diagram bars\` for comparisons (one \`Cache hit: 8 ms\` per line, same unit) or \`diagram sketch\` for geometry (300 wide, origin top left, e.g. \`line 40 90 160 10 160 90 40 90\`, \`label 100 103 base\`). Keep labels short. Put the sentence that explains what to notice immediately below the fence. Avoid ASCII art and Mermaid.
- **No remote images** are fetched. Inline small ones as \`data:\` URIs or leave them out.
- **Maths** is LaTeX: \`$...$\` inline (no space just inside the dollars, so \`$5 and $10\` stays prose) and \`$$...$$\` for display. Fractions, roots, sums, integrals, matrices, \`cases\`, \`aligned\`, \`\\text\`, \`\\mathbb\` and the usual symbols work; macros (\`\\newcommand\`), colour and \`\\boxed\` do not. A formula that cannot be typeset prints as its LaTeX source.
- To ask questions, give him something to write in:
  - \`- [ ] option\` (a GFM task list item) becomes a tickable box. Good for choices and approvals.
  - Put an empty \`answer\` fence right after its question for six ruled handwriting lines. Give calculations and sketches twelve lines with \`answer lines=12\`. Add \`math\` when expecting a formula.
- Every page gets a Done box automatically; do not add one.
- Put the decision you need first. Number questions so his answers are easy to match.`;

/** What every client must know about timing and handwriting, in one place for the same reason. */
export const REVIEW_RULES = `- A review takes **hours, sometimes days**: Nicholas reads on the tablet and ticks Done when he is finished. Send once, tell the user the full item id (\`itm_...\`), and end your turn. **Never wait, sleep or poll** for the review.
- Pick a review up only when asked, with the item id.
- Every reading of his handwriting is a model's guess with a confidence. The crop image is ground truth: when confidence is not \`high\`, or a note reads oddly, look at the crop before acting. \`null\` means illegible, never guess it. Handwritten maths also comes back as \`latex\`, held to the same confidence: a formula that looks right can still be misread.
- \`unclassified\` ink is ink no model could place: look at those crops too, never drop them silently.
- When a reading is uncertain and the change matters, ask the user instead of guessing.
- Crops are his handwriting: keep them private.`;
