# Search comparison at equal estimated token budgets

## Scope and method

This offline experiment reuses the 21 searchable jobs and 25 synthetic entries
from `test/fixtures/search-choice-samples.mjs`, along with the existing
unrestricted `compareSearches` baseline. The local index query and plain text
search each receive the same per-job result text budget. Each side keeps the
longest leading sequence of complete result lines whose joined text fits
`estimateItemSize`; lines are never split. Hit means any retained result ID is
in that job's acceptable ID list. With multiple acceptable IDs, any one is a
hit.

The estimate is one token per four Unicode code points, rounded up. All figures
below are estimates, not tokenizer measurements or measured agent token use.
The search ranking was not changed. The six `no-search` samples are kept out of
the hit denominator: `none-sql-join-literal`, `none-sql-join-paraphrase`,
`none-iso-date-literal`, `none-iso-date-paraphrase`, `none-summary-literal`,
and `none-sort-json-paraphrase`.

## Reproducible comparison

The unrestricted baseline has 21/21 index hits and 21/21 plain hits, with
2,617 and 1,778 estimated result tokens respectively. Budgets below apply
separately to each search response for each job. “Unused” is the sum of the
per-job budget minus the estimate of retained text, so it includes unused
capacity when a next complete line does not fit.

|        Budget per job | Index hits | Plain hits | Index lost baseline hits | Plain lost baseline hits | Index gains | Plain gains | Index est. tokens | Plain est. tokens | Index unused | Plain unused |
| --------------------: | ---------: | ---------: | -----------------------: | -----------------------: | ----------: | ----------: | ----------------: | ----------------: | -----------: | -----------: |
|                    20 |       0/21 |       5/21 |                       21 |                       16 |           0 |           5 |                 0 |               118 |          420 |          302 |
|                    40 |      21/21 |      20/21 |                        0 |                        1 |           1 |           0 |               641 |               494 |          199 |          346 |
|                    80 |      21/21 |      21/21 |                        0 |                        0 |           0 |           0 |             1,298 |             1,329 |          382 |          351 |
| 10,000 (unrestricted) |      21/21 |      21/21 |                        0 |                        0 |           0 |           0 |             2,617 |             1,778 |      207,383 |      208,222 |

At budget 20, index loses baseline hits on all jobs. Plain also loses baseline
hits on `single-pdf-paraphrase`, `single-screenshot-literal`,
`single-screenshot-paraphrase`, `single-contrast-literal`,
`single-house-style-literal`, `single-house-style-paraphrase`,
`single-release-notes-literal`, `single-release-notes-paraphrase`,
`single-pr-convention-literal`, `single-pr-convention-paraphrase`,
`single-commit-convention-literal`, `several-docs-publish-literal`,
`several-web-audit-literal`, `several-pr-review-literal`,
`several-pr-review-paraphrase`, and `several-perf-debug-literal`. Plain gains
relative to index on `single-pdf-literal`, `single-tracker-literal`,
`several-release-literal`, `several-release-paraphrase`, and
`several-partial-release-docs`.

At budget 40, neither method loses an index baseline hit; plain loses the
baseline hit on `single-release-notes-literal`, where index gains relative to
plain. At budgets 80 and 10,000 there are no hit losses or relative gains. The
unrestricted run reproduces the baseline hits exactly.

The large unused totals at 10,000 are expected: no response uses that much
budget. At smaller budgets, unused capacity often reflects the next entire
result line exceeding the remaining budget, including an oversized first line.

## Reproduction

From the repository root on Node.js 22.19 or later, run:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/search-equal-token-budget.test.mjs
```

The test covers exact fits, an oversized first line, Unicode, multiple
acceptable IDs, the unrestricted baseline, gains and losses, and the separate
no-search samples. No live search or agent behavior is measured.
