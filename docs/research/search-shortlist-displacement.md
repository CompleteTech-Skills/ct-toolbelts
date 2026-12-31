# Search shortlist displacement report

## Status and scope

Held pending #186 and #83. This reproducible local report analyzes **synthetic
evidence only** from the checked-in fixture in
`test/fixtures/search-choice-samples.mjs` (25 synthetic index entries and 21
searchable sample jobs; the 6 `no-search` samples are excluded from the
hit-rate denominator).

It reuses:

- `compareSearches` and `plainTextSearch` from `experiments/index-comparison.ts`
- `startLocalQuery` from `packages/core/src/local-query-pages.ts`
- `estimateItemSize` from `packages/core/src/item-size.ts` (one estimated
  token per four Unicode code points, rounded up; not a tokenizer measurement)

No search ranking was tuned, no model was called, and no live agent behavior is
measured or implied.

## Checked-in synthetic corpus result

Running `buildSearchShortlistDisplacementReport()` in
`experiments/search-shortlist-displacement.ts` produces:

| Jobs | Index hits | Plain hits | Top-five loss jobs | Index est. tokens | Plain est. tokens | Loss-job index est. tokens | Loss-job plain est. tokens |
| ---: | ---------: | ---------: | -----------------: | ----------------: | ----------------: | -------------------------: | -------------------------: |
|   21 |         21 |         21 |                  0 |              2617 |              1778 |                          0 |                          0 |

### Jobs where index lost a plain top-five hit

None (0 top-five hit losses on this synthetic corpus).

### Recurring displacements across loss jobs

None (no non-answer ID displaced hits in two or more jobs).

### Excluded no-search jobs

- `none-sql-join-literal`
- `none-sql-join-paraphrase`
- `none-iso-date-literal`
- `none-iso-date-paraphrase`
- `none-summary-literal`
- `none-sort-json-paraphrase`

## Displacement classification rules

When applied to a corpus where index search misses the top five on a job that
plain text search hits (`plain.hit === true && index.hit === false`),
`analyzeShortlistDisplacements` records:

- **Missing acceptable IDs:** every acceptable ID for the job, its 1-based rank
  in the plain top five (if present), its 1-based rank in the full available
  index result list (via `options.indexAll` or the returned `ids`), and a status
  distinguishing:
  - `below-cutoff`: present in the available index results at rank > 5 (with
    `positionsBelowCutoff = indexRank - 5`, so rank 6 is `below-cutoff (+1)`).
  - `absent`: not present in the available index results (`indexRank: null`).
- **Newly entered non-answer IDs:** unique IDs in the index top five that are
  neither acceptable IDs nor present in the plain text top five, preserving
  their 1-based index rank. Short result lists (`indexTopFiveIds.length < 5`)
  are flagged with `indexShortList: true` and never padded with synthetic IDs.
- **Recurring displacements:** non-answer IDs that newly entered the top five in
  two or more loss jobs, sorted by loss-job count descending then ID ascending,
  alongside the summed estimated token costs for both searches across those
  jobs.

## Reproduction

From the repository root on Node.js 22.19 or later, run:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/search-shortlist-displacement.test.mjs
```

The test suite exercises multiple acceptable answers (absent vs rank 6 below
cutoff), inline full-list fallback without `indexAll`, repeated distractors
across jobs with summed estimated token costs, short result lists (2/5 and
0/5), and the zero-loss checked-in synthetic corpus reconciled against
`compareSearches`.
