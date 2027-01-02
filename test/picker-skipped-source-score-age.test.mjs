import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerSkippedSourceScoreAgeView } from "../packages/picker/src/picker-skipped-source-score-age.ts";

const cachedListing = (listingUrl, scores) => ({ listingUrl, scores });
const score = (source, label, value, listingUrl, max) => ({
  source,
  label,
  value,
  listingUrl,
  ...(max === undefined ? {} : { max }),
});

test("labels skipped cached scores by exact source and listing, keeping other sites separate", () => {
  const view = pickerSkippedSourceScoreAgeView({
    rows: [
      {
        id: "merged",
        name: "Merged helper",
        scores: [
          score("alpha", "Stars", 12, "https://alpha.test/a"),
          score("alpha", "Rating", 4, "https://alpha.test/a", 5),
          score("beta", "Downloads", 900, "https://beta.test/a"),
        ],
      },
    ],
    selectedIds: ["merged"],
    cachedPages: [
      {
        source: "alpha",
        page: 1,
        fetchedAt: 1_700_000_000_000,
        listings: [
          cachedListing("https://alpha.test/a", [
            { label: "Stars", value: 12 },
            { label: "Rating", value: 4, max: 5 },
          ]),
        ],
      },
      {
        source: "alpha",
        page: 1,
        fetchedAt: 1_700_000_000_000,
        listings: [
          cachedListing("https://alpha.test/other", [
            { label: "Stars", value: 12 },
          ]),
        ],
      },
    ],
    skipped: [
      {
        source: "alpha",
        reason: "limit-reached",
        message: "quota",
        retryAt: 1_700_000_100_000,
      },
    ],
  });

  assert.deepEqual(
    accessibilityProblems({
      title: "Search results",
      body: [view],
      announcement: null,
    }),
    [],
  );
  const html = renderNodes([view]);
  assert.match(
    html,
    /alpha: Stars 12 \(cached; fetched 2023-11-14T22:13:20.000Z; source skipped \(retry at 2023-11-14T22:15:00.000Z\)\)/,
  );
  assert.match(
    html,
    /alpha: Rating 4 \/ 5 \(cached; fetched 2023-11-14T22:13:20.000Z/,
  );
  assert.match(html, /beta: Downloads 900/);
  assert.doesNotMatch(html, /beta: Downloads 900 \(cached/);
  assert.match(html, /checked/);
});

test("merged listings from pages of different ages have unknown provenance", () => {
  const html = renderNodes([
    pickerSkippedSourceScoreAgeView({
      rows: [
        {
          id: "merged",
          name: "Merged",
          scores: [score("alpha", "Stars", 8, "https://alpha.test/a")],
        },
      ],
      cachedPages: [
        {
          source: "alpha",
          page: 1,
          fetchedAt: 1_700_000_000_000,
          listings: [
            cachedListing("https://alpha.test/a", [
              { label: "Stars", value: 8 },
            ]),
          ],
        },
        {
          source: "alpha",
          page: 2,
          fetchedAt: 1_700_000_100_000,
          listings: [
            cachedListing("https://alpha.test/a", [
              { label: "Stars", value: 8 },
            ]),
          ],
        },
      ],
      skipped: [{ source: "alpha", reason: "timeout", message: "timed out" }],
    }),
  ]);
  assert.match(
    html,
    /alpha: Stars 8 \(cached; fetch time unknown; source skipped\)/,
  );
  assert.doesNotMatch(html, /fetched 2023/);
});

test("a successful current source and an empty cache receive no cached-age claim", () => {
  const html = renderNodes([
    pickerSkippedSourceScoreAgeView({
      rows: [
        {
          id: "returned",
          name: "Returned",
          scores: [score("alpha", "Stars", 3, "https://alpha.test/a")],
        },
        {
          id: "empty",
          name: "No cache",
          scores: [score("beta", "Rank", 2, "https://beta.test/a")],
        },
      ],
      selectedIds: ["returned"],
      cachedPages: [],
      skipped: [{ source: "beta", reason: "offline", message: "offline" }],
    }),
  ]);
  assert.match(html, /alpha: Stars 3/);
  assert.doesNotMatch(html, /alpha: Stars 3 \(cached/);
  assert.match(
    html,
    /beta: Rank 2 \(cached; fetch time unknown; source skipped\)/,
  );
  assert.match(html, /checked/);
});

test("an exact timestamp requires matching source, listing URL, and score", () => {
  const html = renderNodes([
    pickerSkippedSourceScoreAgeView({
      rows: [
        {
          id: "r",
          name: "Result",
          scores: [score("alpha", "Stars", 5, "https://alpha.test/right")],
        },
      ],
      cachedPages: [
        {
          source: "other",
          page: 1,
          fetchedAt: 100,
          listings: [
            cachedListing("https://alpha.test/right", [
              { label: "Stars", value: 5 },
            ]),
          ],
        },
        {
          source: "alpha",
          page: 2,
          fetchedAt: 100,
          listings: [
            cachedListing("https://alpha.test/wrong", [
              { label: "Stars", value: 5 },
            ]),
          ],
        },
        {
          source: "alpha",
          page: 3,
          fetchedAt: 100,
          listings: [
            cachedListing("https://alpha.test/right", [
              { label: "Stars", value: 6 },
            ]),
          ],
        },
      ],
      skipped: [{ source: "alpha", reason: "offline", message: "offline" }],
    }),
  ]);
  assert.match(html, /fetch time unknown/);
});
