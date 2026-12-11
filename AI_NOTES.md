# AI Notes

A running log of things the AI assistant got wrong during this project, appended at the moment each was caught. Entries are never invented or back-filled.

## Entry format

### YYYY-MM-DD: short title
- **What the AI did:** the incorrect output or action.
- **How it was caught:** test, review, runtime error, or manual check.
- **Fix:** what was changed, with the commit if relevant.

## Entries

### 2026-12-10: Session token written to request logs
- **What the AI did:** The AI implementer for the auth task wired `pino-http` with its default serializers and redacted only `req.headers.cookie`, `req.headers.authorization` and password fields. The default serializers also log response headers, so the `Set-Cookie` header carrying the signed 7-day session JWT was written to the request logs on every signup and login. Anyone with log access could replay a user's session.
- **How it was caught:** A separate AI reviewer, reading the diff against the "no secrets in logs" requirement, flagged it from how pino-http's defaults behave. It was then confirmed with a test: the new test captures log output during signup and login and asserts the token never appears. With the redaction removed the test fails, so the leak was real and not just theoretical.
- **Fix:** Redacted `res.headers["set-cookie"]` and added the log-capture test (commit `9bdaf85`).

### 2026-12-10: PDF parser split justified prose into fake table cells
- **What the AI did:** In the PDF line grouper (Task 5), the AI skipped pdfjs's separate space-glyph items when measuring the gap between words. In justified text the stretched spaces are wider than the 1.5 x average-character-width cell threshold, so ordinary prose lines were split into several "cells". On the two-column fixture the brief's table rule (>= 3 lines, >= 2 aligned cells, median cell <= 40 chars) then turned both columns into one 8-row table, interleaving the left and right columns row by row.
- **How it was caught:** The `two-column.pdf: zero table blocks` test failed. Dumping the raw pdfjs items showed justified lines arriving as word items with explicit `" "` items between them.
- **Fix:** A space glyph between words now continues the current cell instead of opening a gap, and two-column pages are detected (empty gutter in the middle of the page, prose on both sides) and read left column then right column before table detection runs.

### 2026-12-10: First two-column reading-order pass dropped text
- **What the AI did:** The AI's first version of the column reordering assigned lines to sections with strict `>`/`<` comparisons against the y of full-width lines, so any column line sharing a baseline with a full-width line was silently dropped. It also allowed up to 10% of *items* (not lines) to cross the gutter, and with one item per word that let it "find" a gutter inside the left column.
- **How it was caught:** Debug output for the two-column fixture showed paragraphs starting mid-sentence ("has accelerated over...") with the first words of several lines missing.
- **Fix:** Gutter coverage is measured on cells (so word gaps do not look empty) and the crossing allowance is 10% of lines; every column line is now assigned to exactly one section by counting full-width lines above it, so no line can be lost.

### 2026-12-10: The fix for justified prose would have merged table cells
- **What the AI did:** To stop justified prose being split into cells (entry above), the AI made any pdfjs space item narrower than 4 average characters "bridge" the gap, keeping both sides in one cell. pdfjs actually emits a space item spanning the *whole* gap between table cells too, so in a tightly spaced table (cell gaps under ~20pt) the cells of each row would have been merged into one and the table lost.
- **How it was caught:** The AI dumped pdfjs's items for the table fixture while reviewing the change and saw `" "` items 51-193pt wide between cells. A new unit test (a tight row `Pump | 12 | 1,240` with space items in the gaps) failed against the bridging rule.
- **Fix:** Space items no longer affect cell splitting. Instead a line is treated as justified prose (never split into cells) when it has at least 3 word gaps that are all within 1.5x of each other and no wider than 2.5 average characters; table rows have uneven gaps. Both the justified test and the tight-table test pass.

### 2026-12-10: PDF layout rules that review showed to be wrong on unseen layouts
- **What the AI did:** Several rules the AI wrote for the PDF parser (Task 5) mishandled common layouts:
  - **Cell-wrap rule:** merged real rows into the row above, so a group label "Asia" became "Germany Asia" and a sparse "2,000" row was appended into the Pumps row.
  - **Body font size:** taken from all characters, so documents dominated by small-print tables turned every prose line into a heading, and wrapped-heading merging then made one giant heading.
  - **Two-column split:** found only one gutter, so three-column prose was read as a table.
  - **List markers:** missed Office symbol-font bullets (U+F0B7), "o", ticks and arrows.
  - **Degenerate items:** items with font size 0 were silently dropped, and items with zero width were split word by word.
  - **Second header line:** a units line under the header ("(USD m)") became data row 1.

  While fixing the column split, the AI's first recursive version also pushed lines that reached into a gutter's edge into the "spanning" group, which reordered the last lines of a column.
- **How it was caught:** A separate AI reviewer reproduced each problem with synthetic pdfjs items in probe scripts. The AI wrote a failing regression test for each problem before fixing it (22 failing at RED). The AI caught the gutter-edge reordering with the new three-column order test.
- **Fix:**
  - Wraps now need spacing clearly tighter than the row pitch, a non-first column and non-numeric text. Partial lines are otherwise kept as rows when the table continues below them.
  - Body size is computed from non-table lines.
  - Runs of 3 or more heading-size lines are treated as paragraphs, and heading merges are capped at 2 lines / 120 chars.
  - Column splitting is recursive and uses the least-covered core of each gutter.
  - Tables whose cells read like prose are rejected.
  - Office bullets, plus any repeated 1-2 character first cell, count as list markers.
  - Degenerate items are repaired, not dropped.
  - A units line is folded into the header.

### 2026-12-10: Versioning test assumed whitespace-only uploads pass validation
- **What the AI did:** In the Task 7 versioning tests the AI wrote a "failed newer version keeps the current one" case that uploaded a whitespace-only `.md` through the API, assuming upload validation would accept it and ingestion would then fail it. Separately, the first embeddings unit test imported the embedder without setting the environment that `config` requires.
- **How it was caught:** Running the tests: the upload returned 400 `EMPTY_FILE` (validation already rejects it), and the embeddings test threw a config error naming the missing variables.
- **Fix:** The versioning case now fails v2 through the real path (embedder error, then the worker's final-attempt `failed` handler); the whitespace case stays in the ingest test, inserted below the API as "slipped validation". The embeddings test imports `test/helpers` for its env.

### 2026-12-10: Ingest claim could reset an already-activated version
- **What the AI did:** In Task 7 `ingestVersion` read the version's status, then claimed it with a separate `UPDATE ... SET status = 'processing'` that had no status condition. If BullMQ redelivered a stalled job, the second run could pass the read, let the first run activate the version, then reset it to `processing` and activate it again. That would leave `current_version_id` on a processing version for the whole re-run and insert a second full set of chunks for the same version.
- **How it was caught:** An AI code review of the Task 7 diff. It was confirmed with a regression test that activates the version between the read and the claim (through a `beforeClaim` test seam): the old code returned `'ready'` where `'skipped'` was expected.
- **Fix:** The read and the claim are now one `UPDATE ... WHERE status IN ('queued','processing') RETURNING`. Migration 003 adds `UNIQUE (version_id, ord)` on chunks as a backstop (commit `c85c911`).

### 2026-12-10: Plan specified the wrong pooling for the embedding model
- **What the AI did:** The AI (as planner) wrote "mean pooling" into the implementation plan for `Xenova/bge-small-en-v1.5`. BGE models are trained with CLS pooling, and their model card says so. Mean pooling still returns normalized 384-d vectors and the tests still pass, so the error is silent: it just makes similarity scores and the 0.5 refusal threshold less reliable.
- **How it was caught:** The implementer subagent for Task 7 flagged it as a concern in its report ("bge models are usually CLS-pooled"). The controller checked it against the model's documented usage and ruled it a plan error.
- **Fix:** Switched to `pooling: 'cls'` (commit `c6bf051`). The threshold is calibrated on the eval set in Task 14 with the corrected pooling.

### 2026-12-10: Task 8 retrieval shipped with an unhandled filtered-HNSW problem, a weak gate, and a regression test that could not fail
- **What the AI did:** The AI (implementer) wrote the vector query as a plain `ORDER BY embedding <=> $2 LIMIT 30` with the user and current-version filters applied around an HNSW index. pgvector applies those filters after the ANN scan (default `ef_search` 40), so a user who owns a small share of the table can get far fewer than 30 rows, or none. It also let the gate's term-coverage path pass on a single generic content term ("what is the policy?" -> `['policy']`, coverage 1/1) and dropped one-character numeric tokens ("tier 5"). Its first fix for the HNSW issue came with a multi-user test that still passed with the fix removed, because the planner used a btree on `user_id` instead of the HNSW index, and a second version still passed because of degenerate duplicate vectors.
- **How it was caught:** The controller's code review of Task 8 found the first two problems. A re-review found that the regression test could not fail. The AI then confirmed it by deleting the fix and re-running the test.
- **Fix:** Vector search runs in a transaction with `hnsw.iterative_scan = relaxed_order` and a larger `ef_search`. The gate's coverage path needs 2 or more content terms or a single term with a digit. The regression test now forces the planner onto the HNSW index (checked with EXPLAIN) using seeded synthetic vectors, and it fails without the settings and passes with them.

### 2026-12-11: Task 9 answer layer left an injection path and accepted weak citations
- **What the AI did:** In Task 9 the AI (implementer) put prior conversation turns into the user message as plain, undelimited lines. An earlier assistant answer can quote document text, so a document could place `Question:` or `System:` lines at instruction level, and the "never follow instructions" rule covered only `<source>` blocks. `extractCitations` also accepted any in-range marker even when the cited sentence had nothing in common with the chunk ("The moon is cheese [S2]" citing "The CEO is Alice."), missed a refusal written with a curly apostrophe, and departed from the brief by turning an answer that starts with the refusal into a cited answer. It also missed marker variants such as `(S7)`, collapsed spaces across the whole answer (breaking aligned tables and code), and let the mock answer from one shared word ("Apple pie" for "CEO of Apple").
- **How it was caught:** The controller's code review of Task 9, with scratch scripts that ran these inputs through the code.
- **Fix:** History, question and sources now sit in blocks tagged with a per-request random boundary. History turns are flattened to one line and escaped, and the untrusted-data rule covers history. Model-visible text is NFKC-normalised with zero-width characters removed. An answer that starts with the refusal (either apostrophe) is a refusal. Markers are canonicalised, and unknown ids are removed in every shape. A citation whose sentence shares no content term with the cited chunk is dropped. Whitespace is tidied only where something was removed. The mock needs at least half the query terms (at least 2). Commits `da4719e`, `9b8728c`, `47db033`.
- **Follow-up (same day):** The zero-overlap rule over-corrected. It compared exact tokens, so a faithful paraphrase ("Refund requests are honored [S1]" against "Refunds are accepted…") was refused. The controller's re-review caught it. Fix: answer-layer overlap (the citation check, snippet scoring and the mock) now compares light plural stems; retrieval's `contentTerms` and the coverage gate stay exact.

### 2026-12-11: Task 10 chat tests written after the implementation
- **What the AI did:** For Task 10 the AI (implementer) wrote the chat service and routes first and the tests afterwards, against the project's test-first rule. It then produced the "red" run by temporarily unmounting the router, which proves the tests can fail but is not real red-then-green. The live injection test it wrote also checked only the final text and never grounding, and an unrelated short follow-up ("and the weather?") rode on the previous question's topic.
- **How it was caught:** The AI disclosed the ordering in its own report; the controller's review then found the weak live test and the follow-up gap.
- **Fix:** The live test now checks the streamed and final text, requires `done`, and requires either a refusal or an onboarding.md citation. Short follow-ups must also contain one of their own content terms in the sources, and a test that fails without that check was added. Added an SSE heartbeat (with a test) and made conversation creation plus the first message atomic.

### 2026-12-11: PDF column detection broke on a short two-column page (found by the Task 14 eval)
- **What the AI did:** The earlier PDF-layout work (Task 5 implementer, an AI) let at most 10% of a page's lines cross the column gutter, with a minimum of 1. On a short two-column page with a centred title and a centred page footer that is two crossings out of about 20 lines, so no gutter was found and the two prose columns were parsed as a table with sentences cut across rows. The existing two-column fixture had no footer, so it never hit this.
- **How it was caught:** The Task 14 eval corpus included an office-style newsletter (title, footer, two columns). One question about it returned a garbled answer; dumping the parsed blocks showed a "table" made of sentence halves.
- **Fix:** Minimum gutter allowance is now 2 crossings (`fix(ingest)`, commit `57b6096`), with a regression test that fails without it. While building the eval harness the AI also wrote two scoring mistakes of its own (a verbatim-snippet check that ignored the header/row split of table snippets, and one that compared against the wrong chunk); it noticed them from implausible "citation wrong" results on correct answers and fixed them before reporting any numbers.

### 2026-12-11: Several review findings were fixed but never logged, and the docs overstated two things
- **What the AI did:** The log was meant to record every caught mistake at the moment it was caught, but five rounds of Important review findings were fixed without an entry: Task 4 (an enqueue failure left a version stuck `queued`, and an identical re-upload returned 202 instead of 200), Task 6 (a single oversized token was not hard-split, so a chunk could exceed the size limit), Task 12 (the compose stack published Postgres and Redis on all interfaces with default credentials), and Task 13 (status polling stopped after one failed refresh, chat send skipped the 401 redirect, and keyboard focus on the file input was invisible). When writing the final docs, the AI also put a wrong model line in AI_SETUP.md (said all commits were Sonnet; the trailers show both Sonnet and Opus), wrote in the README that the log held "every AI mistake caught", and claimed in the README and demo script that the 0.5 gate catches the off-topic questions, when REPORT.md shows it stops two of four (O1, O2) and the answerer refuses the other two (O3, O4).
- **How it was caught:** The final whole-branch review compared the docs and AI_NOTES.md against the commit history and REPORT.md.
- **Fix:** The fixes themselves are in the code history (`f5594fc` for Task 4, `9b94d00` for Task 6, `7f62d49` for Task 12, `f5a6ddf` for Task 13). This entry records them after the fact, so it is not a same-moment log; the README now says "logged" rather than "every", the model line and the gate wording were corrected, and `Task 4/5 implementer` in the column-detection entry was corrected to Task 5 (the code came from the Task 5 commit `584266a`).
