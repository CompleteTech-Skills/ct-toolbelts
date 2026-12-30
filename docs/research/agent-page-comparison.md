# Agent page search comparison

## Status and scope

This note records an offline run of `runAgentPageComparison` from
`experiments/agent-page-comparison.ts`, which feeds the first five results from
`startAgentQuery` (`packages/core/src/agent-query-pages.ts`) into
`compareSearches` and `comparisonMarkdown` from
`experiments/index-comparison.ts`. It is held pending #186 and #83.

- **Corpus:** 25 synthetic index entries (`SYNTHETIC_INDEX_ENTRIES` from
  `test/fixtures/search-choice-samples.mjs`), cloned separately for
  `startAgentQuery`, `startLocalQuery`, and `plainTextSearch`.
- **Jobs:** 21 known-answer jobs from `SEARCH_CHOICE_SAMPLES` (14 `literal`
  mapped to `same`, 7 `paraphrase` mapped to `different`). The 6 `no-search`
  samples are excluded from the comparison.
- **Measured text:** The real rendered text of `session.firstPage.text`
  (`limit: 5`), including the header line (`Results 1-N of M (...)` with
  continuation hints when `M > 5`), JSON-encoded references, kind/category
  labels, `matched:` explanations, and any hidden-match filter notice.
- **Hit calculation:** Uses `session.firstPage.refs` (visible result
  references on page 1 only, capped at 5). Hidden matches reported in a filter
  notice and sixth or later matches on later pages do not count as hits.
- **Token estimates:** All token figures are **estimates** computed by
  `estimateItemSize` (`packages/core/src/item-size.ts`), which uses one token
  per four Unicode code points rounded up. They are not tokenizer measurements.
- **Limits:** No live model trials were run, no ranking was changed, and no real
  agent behavior is measured or implied.

## Comparison output

# Index comparison

| Job | Wording | Index hit | Index tokens | Plain hit | Plain tokens | Worse |
| --- | --- | --- | --- | --- | --- | --- |
| single-pdf-literal | same | yes | 99 | yes | 41 | yes |
| single-pdf-paraphrase | different | yes | 77 | yes | 41 | yes |
| single-screenshot-literal | same | yes | 144 | yes | 67 | yes |
| single-screenshot-paraphrase | different | yes | 136 | yes | 67 | yes |
| single-contrast-literal | same | yes | 133 | yes | 68 | yes |
| single-tracker-literal | same | yes | 121 | yes | 60 | yes |
| single-house-style-literal | same | yes | 186 | yes | 119 | yes |
| single-house-style-paraphrase | different | yes | 180 | yes | 120 | yes |
| single-release-notes-literal | same | yes | 207 | yes | 120 | yes |
| single-release-notes-paraphrase | different | yes | 145 | yes | 46 | yes |
| single-pr-convention-literal | same | yes | 179 | yes | 116 | yes |
| single-pr-convention-paraphrase | different | yes | 142 | yes | 74 | yes |
| single-commit-convention-literal | same | yes | 109 | yes | 24 | yes |
| several-release-literal | same | yes | 215 | yes | 90 | yes |
| several-release-paraphrase | different | yes | 190 | yes | 71 | yes |
| several-docs-publish-literal | same | yes | 200 | yes | 111 | yes |
| several-web-audit-literal | same | yes | 257 | yes | 116 | yes |
| several-pr-review-literal | same | yes | 208 | yes | 110 | yes |
| several-pr-review-paraphrase | different | yes | 151 | yes | 91 | yes |
| several-perf-debug-literal | same | yes | 217 | yes | 109 | yes |
| several-partial-release-docs | same | yes | 231 | yes | 117 | yes |

## Totals by wording

| Wording | Jobs | Index hits | Plain hits | Index tokens | Plain tokens |
| --- | --- | --- | --- | --- | --- |
| same | 14 | 14 | 14 | 2506 | 1268 |
| different | 7 | 7 | 7 | 1021 | 510 |
| all | 21 | 21 | 21 | 3527 | 1778 |

## Where the index did worse

- single-pdf-literal (same): same hit result (hit), more tokens (99 > 41)
- single-pdf-paraphrase (different): same hit result (hit), more tokens (77 > 41)
- single-screenshot-literal (same): same hit result (hit), more tokens (144 > 67)
- single-screenshot-paraphrase (different): same hit result (hit), more tokens (136 > 67)
- single-contrast-literal (same): same hit result (hit), more tokens (133 > 68)
- single-tracker-literal (same): same hit result (hit), more tokens (121 > 60)
- single-house-style-literal (same): same hit result (hit), more tokens (186 > 119)
- single-house-style-paraphrase (different): same hit result (hit), more tokens (180 > 120)
- single-release-notes-literal (same): same hit result (hit), more tokens (207 > 120)
- single-release-notes-paraphrase (different): same hit result (hit), more tokens (145 > 46)
- single-pr-convention-literal (same): same hit result (hit), more tokens (179 > 116)
- single-pr-convention-paraphrase (different): same hit result (hit), more tokens (142 > 74)
- single-commit-convention-literal (same): same hit result (hit), more tokens (109 > 24)
- several-release-literal (same): same hit result (hit), more tokens (215 > 90)
- several-release-paraphrase (different): same hit result (hit), more tokens (190 > 71)
- several-docs-publish-literal (same): same hit result (hit), more tokens (200 > 111)
- several-web-audit-literal (same): same hit result (hit), more tokens (257 > 116)
- several-pr-review-literal (same): same hit result (hit), more tokens (208 > 110)
- several-pr-review-paraphrase (different): same hit result (hit), more tokens (151 > 91)
- several-perf-debug-literal (same): same hit result (hit), more tokens (217 > 109)
- several-partial-release-docs (same): same hit result (hit), more tokens (231 > 117)

## Presentation cost vs startLocalQuery (estimated tokens)

All token figures are estimates computed by `estimateItemSize` (one token per four Unicode code points rounded up), not tokenizer measurements.

| Job | Wording | Agent page tokens (est.) | Local line tokens (est.) | Extra presentation (est.) | Plain tokens (est.) | Visible/Total | More hint | Worse flipped |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| single-pdf-literal | same | 99 | 55 | +44 | 41 | 2/2 | no | no |
| single-pdf-paraphrase | different | 77 | 55 | +22 | 41 | 2/2 | no | no |
| single-screenshot-literal | same | 144 | 88 | +56 | 67 | 3/3 | no | no |
| single-screenshot-paraphrase | different | 136 | 142 | -6 | 67 | 5/5 | no | no |
| single-contrast-literal | same | 133 | 90 | +43 | 68 | 3/3 | no | no |
| single-tracker-literal | same | 121 | 80 | +41 | 60 | 3/3 | no | no |
| single-house-style-literal | same | 186 | 156 | +30 | 119 | 5/6 | yes | no |
| single-house-style-paraphrase | different | 180 | 162 | +18 | 120 | 5/9 | yes | no |
| single-release-notes-literal | same | 207 | 158 | +49 | 120 | 5/6 | yes | no |
| single-release-notes-paraphrase | different | 145 | 120 | +25 | 46 | 4/4 | no | no |
| single-pr-convention-literal | same | 179 | 149 | +30 | 116 | 5/9 | yes | no |
| single-pr-convention-paraphrase | different | 142 | 129 | +13 | 74 | 4/4 | no | no |
| single-commit-convention-literal | same | 109 | 97 | +12 | 24 | 3/3 | no | no |
| several-release-literal | same | 215 | 146 | +69 | 90 | 5/7 | yes | no |
| several-release-paraphrase | different | 190 | 146 | +44 | 71 | 5/7 | yes | no |
| several-docs-publish-literal | same | 200 | 146 | +54 | 111 | 5/6 | yes | no |
| several-web-audit-literal | same | 257 | 152 | +105 | 116 | 5/8 | yes | no |
| several-pr-review-literal | same | 208 | 144 | +64 | 110 | 5/9 | yes | no |
| several-pr-review-paraphrase | different | 151 | 118 | +33 | 91 | 4/4 | no | no |
| several-perf-debug-literal | same | 217 | 137 | +80 | 109 | 5/7 | yes | no |
| several-partial-release-docs | same | 231 | 147 | +84 | 117 | 5/8 | yes | no |

- Total estimated tokens: `startAgentQuery` page 3527, `startLocalQuery` lines 2617 (+910 extra presentation), `plainTextSearch` 1778.
- Jobs with a continuation hint (`more available; next offset 5`): 11 of 21.
- Jobs with a hidden-match notice: 0 of 21.
- Jobs where extra presentation text flipped `worse` from `no` to `yes`: 0 of 21.

## Reading the results

Both `startAgentQuery` and `plainTextSearch` found at least one acceptable
result in the first five visible results on all 21 jobs (14/14 `same`, 7/7
`different`). Because `startLocalQuery` already used more estimated tokens than
`plainTextSearch` on every job (2617 vs 1778), adding rendered page formatting
did not flip any job's `worse` classification (0 of 21 flipped).

Overall, the rendered agent page used 3527 estimated tokens — 910 more than
`startLocalQuery` (2617) and 1749 more than `plainTextSearch` (1778). The extra
presentation text changed the cost comparison noticeably on several jobs:

- **Largest increases over `startLocalQuery`:** Multi-word queries with
  continuation hints (`more available; next offset 5`) and longer `matched:`
  field lists saw the biggest jumps:
  - `several-web-audit-literal`: 257 vs 152 estimated tokens (+105), 5/8 visible.
  - `several-partial-release-docs`: 231 vs 147 estimated tokens (+84), 5/8 visible.
  - `several-perf-debug-literal`: 217 vs 137 estimated tokens (+80), 5/7 visible.
  - `several-release-literal`: 215 vs 146 estimated tokens (+69), 5/7 visible.
- **Smaller than `startLocalQuery`:** On `single-screenshot-paraphrase`, the
  rendered agent page used 136 estimated tokens vs 142 for `startLocalQuery`
  (-6), because `startAgentQuery` replaces full entry descriptions with compact
  JSON-encoded references and `matched:` explanations. That is still more than
  `plainTextSearch` (67 estimated tokens), so `worse` remained `yes`.
- **Continuation hints:** 11 of the 21 jobs had more than five matches and
  carried the `more available; next offset 5` continuation hint in the rendered
  page header.
- **Hidden notices:** None of the 21 unfiltered jobs triggered a filter-hidden
  notice. When filters hide a matching entry, the notice text adds estimated
  tokens without adding to `firstPage.refs`, as verified in the test suite.

## Reproduction

Run the focused offline test:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/agent-page-comparison.test.mjs
```
