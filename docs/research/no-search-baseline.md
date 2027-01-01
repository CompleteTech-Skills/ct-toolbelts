# No-search baseline

## Status and scope

HOLD pending #186 and #83. This standalone note records what the two retrieval
methods return when forced to search the six ordinary `no-search` samples
explicitly omitted from
[sample-search-comparison.md](sample-search-comparison.md).

- **Corpus:** The 25 synthetic index entries (`SYNTHETIC_INDEX_ENTRIES`) in
  `test/fixtures/search-choice-samples.mjs`, passed identically to
  `startLocalQuery` (`packages/core/src/local-query-pages.ts`, `limit: 5`) and
  `plainTextSearch` (`experiments/index-comparison.ts`).
- **Inputs:** Only the six samples whose `expectedIntent` is `"no-search"`.
  Because each sample has `query: null` and empty `acceptableResultIds`, this
  experiment passes each sample's `request` text to both methods.
- **Formatting and cost:** Estimated tokens use `estimateItemSize`
  (`packages/core/src/item-size.ts`), which counts one token per four Unicode
  code points rounded up. `startLocalQuery` formats each result with
  `hit.line` joined by `"\n"`; `plainTextSearch` formats `name: description`
  joined by `"\n"`.
- **Separation from hit rates:** These observations are kept separate from
  the 21-job known-answer hit-rate comparison in `sample-search-comparison.md`.
  `compareSearches` validation, the existing fixture, and the original report
  are unchanged.
- **What this measures:** Forcing retrieval for this experiment measures
  possible distraction if a search is run on an everyday request, and says
  nothing about an agent's decision to search. No agents, models, or network
  calls are used.

## Baseline output

# No-search distraction baseline

| Sample | Wording | Index distracting | Index first 5 IDs | Index tokens | Plain distracting | Plain first 5 IDs | Plain tokens | Disagreement |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| none-sql-join-literal | literal | yes | skill:query-planner | 27 | yes | belt:docs-publish-kit, belt:perf-debug-kit, belt:web-audit-kit, skill:accessibility-report, skill:release-notes-guide | 120 | no |
| none-sql-join-paraphrase | paraphrase | yes | skill:pdf-table-extract, tool:pdf-extract | 55 | yes | belt:pr-review-kit, tool:pdf-extract, belt:docs-publish-kit, belt:perf-debug-kit, belt:release-kit | 108 | no |
| none-iso-date-literal | literal | yes | belt:perf-debug-kit, skill:incident-template | 58 | yes | belt:perf-debug-kit, belt:web-audit-kit, skill:incident-template, tool:pdf-extract, tool:screenshot-capture | 108 | no |
| none-iso-date-paraphrase | paraphrase | yes | tool:contrast-check, belt:docs-publish-kit, belt:pr-review-kit, belt:release-kit, belt:web-audit-kit | 150 | yes | belt:docs-publish-kit, belt:perf-debug-kit, belt:pr-review-kit, belt:release-kit, belt:web-audit-kit | 113 | no |
| none-summary-literal | literal | yes | skill:pdf-table-extract, skill:site-build, skill:unit-runner | 82 | yes | skill:pdf-table-extract, skill:site-build, skill:unit-runner | 61 | no |
| none-sort-json-paraphrase | paraphrase | yes | skill:pdf-table-extract, skill:release-notes-guide, skill:site-build | 89 | yes | skill:release-notes-guide, skill:site-build, belt:docs-publish-kit, skill:accessibility-report, skill:browser-shot | 119 | no |

## Totals

| Samples | Index distracted | Plain distracted | Both distracted | Neither distracted | Disagreements | Index tokens | Plain tokens |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 6 | 6 | 6 | 6 | 0 | 0 | 461 | 629 |

## Disagreements

None

## Reading the results

Both methods returned distracting results on all six `no-search` samples when
forced to retrieve using the raw request text, so there were no zero-result
cases and no distraction disagreements between the two methods on this fixture.
Zero-result cases and method disagreements are exercised synthetically in
`test/comparison-no-search-baseline.test.mjs`.

On this set, `startLocalQuery` returned 16 results totaling 461 estimated
tokens, while `plainTextSearch` returned 28 results totaling 629 estimated
tokens. `startLocalQuery` used more estimated tokens on two samples
(`none-iso-date-paraphrase` at 150 vs 113 and `none-summary-literal` at 82 vs
61) because its formatted lines are longer, and fewer on the other four samples
where it returned fewer results than `plainTextSearch`.

## Reproduction

Run the focused offline test:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/comparison-no-search-baseline.test.mjs
```
