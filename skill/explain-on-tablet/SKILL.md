---
name: explain-on-tablet
description: Writes an explanation of anything (a code change, PR, system, paper, or a topic like trigonometry) as a short pen-and-paper lesson for the user's e-ink tablet, with a quiz answered by hand, sends it with inkloop, and later marks the handwritten answers and re-explains what was unclear. Use when the user asks to explain, teach or walk through something "on the tablet", "on the Supernote", "on paper" or "for a pen review", or asks to pick up or mark a lesson that was sent this way. For an on-screen HTML explanation of a diff, use explain-diff instead.
metadata:
  compatibility: Needs the inkloop skill or inkloop MCP tools to send and to pick up.
---

# Explain on the tablet

Nicholas reads the lesson on a Supernote tablet and writes on it with a pen: he circles what confuses him, writes questions in the margin, and answers a quiz by hand. Hours later his ink comes back as a structured review. You mark the quiz and explain again whatever did not land. The page cannot react, so the feedback loop is you.

This skill covers what to write and what to do with the answers. Sending and fetching are the **inkloop** skill (or the inkloop MCP tools): follow its rules, including never waiting for a review.

## 1. Understand before you write

- **A code change, PR or system:** read the diff and explore the surrounding code broadly. The background section depends on knowing what was there before.
- **A topic** (trigonometry, a paper, a protocol): decide what he most likely knows already from how he asked. If the scope is too wide for one lesson, pick the core idea and say what you left for a follow-up.

## 2. Write the lesson

Markdown, **6 to 8 tablet pages** including the quiz. Budget most of a page for each twelve-line answer. Cut prose to make room for diagrams and space to work. Split a bigger subject into two lessons and send part one.

Four sections, in this order, each under its own `##` heading:

1. **Background.** What exists or what he needs to know first. Start with a short paragraph a beginner needs, marked "skip if familiar", then the narrow background that matters for this lesson.
2. **Intuition.** The essence, not the details. One concrete example with toy data or small numbers, carried all the way through. This is the section that matters most.
3. **Walkthrough.** For code: the changes grouped in an order that makes sense, not file order, with only the lines that matter. For a topic: one worked example, step by step, then the general rule.
4. **Quiz.** Five questions, covered in step 3.

Write with the clarity and flow of Martin Kleppmann: classic style, concrete before abstract, smooth transitions between sections. Define a term the first time it appears.

**Keep each explanation on one page.** Give each worked step a short `###` heading, then its setup, diagram or calculation, and takeaway. Inkloop measures the section up to the next heading and moves it intact to a fresh page if it fits. A longer section can still split. Aim for one figure and about 80 words per step. Split a long derivation at a meaningful intermediate result, then repeat that result at the start of the next step. Never make him flip back to read a key or compare two halves of a drawing.

**Draw the intuition.** When the idea involves a path, timing, scale or shape, show it with a top-level `diagram` fence. Inkloop draws crisp black-and-white vectors. Pick the view that answers his question. Reuse the same example data and labels in the walkthrough. Put one sentence directly under the fence that tells him what to trace, compare or predict. Leave out ASCII art, Mermaid, HTML and remote images.

Use `diagram flow` for branches or dependencies. Write one connection per line. Repeated names connect automatically. A trailing question mark gives a decision rounded ends. Use `diagram flow lr` for a short left-to-right chain.

```markdown
~~~diagram flow
In cache? -> Use copy: yes
In cache? -> Fetch article: no
Fetch article -> Reply
Use copy -> Reply
~~~

Trace the **no** branch. Even when the cache is empty, the reader has already paid for the lookup.
```

Use `diagram sequence` for a conversation in time. The first mention of each participant sets the column order. Use two to four participants with short names. Solid `->` and dashed `-->` arrows work in both modes. Aim for six or fewer connections, with at most twelve.

```markdown
~~~diagram sequence
Reader -> Cache: Ask for page
Cache -> Origin: Fetch
Origin --> Cache: Article
Cache --> Reader: 50 ms total
~~~

On a hit, the two arrows between Cache and Origin disappear.
```

Use `diagram bars` for magnitudes. Give each row a name and a nonnegative value in the same unit.

```markdown
~~~diagram bars
Cache hit: 10 ms
No cache: 40 ms
Cache miss: 50 ms
~~~

Compare the bottom two bars. A miss costs 10 ms more than going straight to the origin.
```

Use `diagram sketch` for geometry, annotated graphs and spatial relationships. Coordinates run right and down from the top left, from 0 to 300 across and up to 380 down. Height follows the drawing. `line`, `dash` and `arrow` take pairs of x and y coordinates. Other commands are `dot x y`, `circle x y radius`, `box left top width height text` and `label x y text` (centred). Leave space around labels. Keep formulas in the accompanying Markdown.

```markdown
~~~diagram sketch
line 70 140 230 140 230 20 70 140
line 218 140 218 128 230 128
label 150 154 4
label 244 80 3
label 142 70 5
label 99 130 θ
~~~

Start at θ and look across the triangle. The opposite side is 3 and the hypotenuse is 5, so $\sin\theta = 3/5$.
```

**Other tools on the page**

- **Maths:** write LaTeX, `$\sin^2\theta + \cos^2\theta = 1$` inline and `$$...$$` on its own lines for a display formula. A derivation goes in one display block with `\begin{aligned} ... &= ... \\ ... \end{aligned}`, one step per line. Matrices, `cases`, `\frac`, `\sqrt`, sums and integrals all work; `\newcommand`, colour and `\boxed` do not, and a formula that cannot be typeset prints as its LaTeX source. Keep display formulas short: the column is narrow, and a long one is shrunk or broken across lines. Unicode in plain text (sin²θ, √2) still works for a passing mention.
- **Code:** short excerpts, 15 lines at most each, with the changed lines only.
- **Key ideas:** a blockquote that starts with a bold label, for example `> **Key idea.** ...`. Use two or three, not ten.
- Leave the right margin alone; it is where he writes.

**Invite the pen.** Near the top, one line: "Circle anything unclear and write questions in the margin; I will answer them when I pick this up."

## 3. Write a quiz for a pen

Five questions of medium difficulty: answerable only by someone who understood the substance, with no trick questions. Number them Q1 to Q5. Mix the two forms:

- **Multiple choice** (three of the five): one question, three or four options as task-list items, exactly one correct. Wrong options should be mistakes a person would really make.
- **Written** (two of the five). Put an empty answer fence directly after the question. Allow six lines for a sentence (plain `answer`) and twelve for a calculation or sketch (`answer lines=12`). Add `math` for a formula or derivation so the models reading his answer expect a formula. Handwritten maths comes back as LaTeX beside the plain reading either way.

```markdown
**Q2. The hub restarts halfway through a delivery. What happens to it?**

- [ ] It is lost
- [ ] It is retried, and may be delivered twice
- [ ] It is retried, and is delivered exactly once

**Q4. Work out $\sin\theta$ for a right triangle with legs 3 and 4, $\theta$ opposite the 3.**

~~~answer lines=12 math
~~~
```

End with **"What is still unclear?"** and an `answer lines=8` box.

**Do not print the answers.** Put the answer key in the item's context so it comes back with the review, whichever session picks it up: for each question, the correct option's text or the expected answer, and one line on why. Keep it short.

## 4. Send

Send as markdown with the review profile, kind `explainer`, a title that names the subject, and the answer key as context. With the CLI:

```sh
inkloop send lesson.md --title "Lesson: idempotent deliveries" --kind explainer \
  --thread "lesson/idempotent-deliveries" \
  --context-json '{"answer_key": {"Q1": "LRU. It evicts the least recently used entry.", "Q2": "..."}}'
```

Use a `--thread` key for the subject so follow-ups are linked. For a code change, also add the repo and PR to the context. Then do what the inkloop skill says: one status check, report the full item id and the page count, and stop.

## 5. When he asks you to pick it up

Fetch the review the way the inkloop skill describes. Then, in this order:

1. **Mark the quiz.** Take the answer key from the review's `context`. For each multiple-choice question, the ticked box is in `fields`. A box read as `ambiguous`, two boxes ticked, or none: open the crop and look before deciding. For written answers, read the transcription **and the crop**; handwriting readings are guesses, and for numbers and formulas the crop decides. Mark on understanding, not wording. A right answer by a wrong method is worth saying so.
2. **Answer his marks.** Each circled passage, margin question and underline is a place the lesson failed or interested him. Answer each one directly, quoting what he marked.
3. **Read "What is still unclear?"** and answer it.
4. **Report**, in chat, briefly: the score, each wrong answer with the correct one and a one-paragraph explanation aimed at the mistake he made, then the answers to his marks. Do not repeat the lesson.
5. **Offer a follow-up sheet** when he missed two or more, or his marks cluster on one idea: a one or two page lesson on just that idea with two new questions, sent with the same `--thread`. Ask before sending it.

If the review has no quiz answers at all, he read without doing the quiz: answer his marks and ask whether he wants the answers.

## Checks before sending

- Each step makes sense on one page. If the local checkout is available, preview with `node scripts/local.ts typeset lesson.md <outdir> "<same title as send>" explainer` from its root. Inspect the page images, split any step that runs over and fix diagram warnings before sending.
- No answers, hints or "correct" labels in the document; the key is in the context.
- Every answer box sits directly under its question.
- Each diagram uses a supported fence with short labels and a takeaway right below it. No links he must follow. Maths is in `$...$` or `$$...$$`, with no macros.
- Each multiple-choice question has exactly one correct option.
