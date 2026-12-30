# Sample search comparison

## Status and scope

This note records an offline run of `compareSearches` from
`experiments/index-comparison.ts` over the shared synthetic fixture in
`test/fixtures/search-choice-samples.mjs`. It is held pending #186 and #83.

- **Corpus:** 25 synthetic index entries (`SYNTHETIC_INDEX_ENTRIES`), passed
  identically to both `startLocalQuery` (`packages/core/src/local-query-pages.ts`,
  `limit: 5`) and `plainTextSearch` (`experiments/index-comparison.ts`).
- **Jobs:** 21 samples with known acceptable result IDs from
  `SEARCH_CHOICE_SAMPLES` (14 `literal` mapped to `same`, 7 `paraphrase` mapped
  to `different`). The 6 ordinary `no-search` samples are excluded from the
  hit-rate denominator.
- **Response size:** Estimated tokens are computed by `estimateItemSize`
  (`packages/core/src/item-size.ts`), which uses one token per four Unicode
  code points rounded up. This is a shared estimate, not a tokenizer
  measurement.
- **Limits:** Ranking was not adjusted, no models were called, and no real agent
  behavior is measured or implied.

## Comparison output

# Index comparison

| Job | Wording | Index hit | Index tokens | Plain hit | Plain tokens | Worse |
| --- | --- | --- | --- | --- | --- | --- |
| single-pdf-literal | same | yes | 55 | yes | 41 | yes |
| single-pdf-paraphrase | different | yes | 55 | yes | 41 | yes |
| single-screenshot-literal | same | yes | 88 | yes | 67 | yes |
| single-screenshot-paraphrase | different | yes | 142 | yes | 67 | yes |
| single-contrast-literal | same | yes | 90 | yes | 68 | yes |
| single-tracker-literal | same | yes | 80 | yes | 60 | yes |
| single-house-style-literal | same | yes | 156 | yes | 119 | yes |
| single-house-style-paraphrase | different | yes | 162 | yes | 120 | yes |
| single-release-notes-literal | same | yes | 158 | yes | 120 | yes |
| single-release-notes-paraphrase | different | yes | 120 | yes | 46 | yes |
| single-pr-convention-literal | same | yes | 149 | yes | 116 | yes |
| single-pr-convention-paraphrase | different | yes | 129 | yes | 74 | yes |
| single-commit-convention-literal | same | yes | 97 | yes | 24 | yes |
| several-release-literal | same | yes | 146 | yes | 90 | yes |
| several-release-paraphrase | different | yes | 146 | yes | 71 | yes |
| several-docs-publish-literal | same | yes | 146 | yes | 111 | yes |
| several-web-audit-literal | same | yes | 152 | yes | 116 | yes |
| several-pr-review-literal | same | yes | 144 | yes | 110 | yes |
| several-pr-review-paraphrase | different | yes | 118 | yes | 91 | yes |
| several-perf-debug-literal | same | yes | 137 | yes | 109 | yes |
| several-partial-release-docs | same | yes | 147 | yes | 117 | yes |

## Totals by wording

| Wording | Jobs | Index hits | Plain hits | Index tokens | Plain tokens |
| --- | --- | --- | --- | --- | --- |
| same | 14 | 14 | 14 | 1745 | 1268 |
| different | 7 | 7 | 7 | 872 | 510 |
| all | 21 | 21 | 21 | 2617 | 1778 |

## Where the index did worse

- single-pdf-literal (same): same hit result (hit), more tokens (55 > 41)
- single-pdf-paraphrase (different): same hit result (hit), more tokens (55 > 41)
- single-screenshot-literal (same): same hit result (hit), more tokens (88 > 67)
- single-screenshot-paraphrase (different): same hit result (hit), more tokens (142 > 67)
- single-contrast-literal (same): same hit result (hit), more tokens (90 > 68)
- single-tracker-literal (same): same hit result (hit), more tokens (80 > 60)
- single-house-style-literal (same): same hit result (hit), more tokens (156 > 119)
- single-house-style-paraphrase (different): same hit result (hit), more tokens (162 > 120)
- single-release-notes-literal (same): same hit result (hit), more tokens (158 > 120)
- single-release-notes-paraphrase (different): same hit result (hit), more tokens (120 > 46)
- single-pr-convention-literal (same): same hit result (hit), more tokens (149 > 116)
- single-pr-convention-paraphrase (different): same hit result (hit), more tokens (129 > 74)
- single-commit-convention-literal (same): same hit result (hit), more tokens (97 > 24)
- several-release-literal (same): same hit result (hit), more tokens (146 > 90)
- several-release-paraphrase (different): same hit result (hit), more tokens (146 > 71)
- several-docs-publish-literal (same): same hit result (hit), more tokens (146 > 111)
- several-web-audit-literal (same): same hit result (hit), more tokens (152 > 116)
- several-pr-review-literal (same): same hit result (hit), more tokens (144 > 110)
- several-pr-review-paraphrase (different): same hit result (hit), more tokens (118 > 91)
- several-perf-debug-literal (same): same hit result (hit), more tokens (137 > 109)
- several-partial-release-docs (same): same hit result (hit), more tokens (147 > 117)

## Reading the results

Both paths found at least one acceptable answer in the first five results on all
21 jobs (14/14 `same`, 7/7 `different`). There were no hit regressions on this
small synthetic set.

However, `startLocalQuery` used more estimated tokens on every job (2617 vs
1778 overall, 839 more tokens). Two effects explain the gap:

1. **Longer result lines:** `startLocalQuery` formats each line with
   `[kind; category] - description`, whereas `plainTextSearch` formats only
   `name: description`.
2. **More returned hits in the top five:** `startLocalQuery` searches
   `tasks`, `useCases`, `category`, and `sourceTags` in addition to `name` and
   `description`, and stems simple plurals. Examples where it returned more
   entries than `plainTextSearch`:
   - `single-commit-convention-literal` (`commit message convention`): 3 hits vs
     1 hit (97 vs 24 estimated tokens).
   - `single-release-notes-paraphrase` (`version announcement release notes`):
     4 hits vs 2 hits (120 vs 46 estimated tokens).
   - `single-screenshot-paraphrase` (`rendered web page image`): 5 hits vs
     3 hits (142 vs 67 estimated tokens).
   - `several-release-paraphrase` (`prepare release tests notes`): 5 hits vs
     3 hits (146 vs 71 estimated tokens).

## Reproduction

Run the focused offline test:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/sample-search-comparison.test.mjs
```
