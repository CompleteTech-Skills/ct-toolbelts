import assert from "node:assert/strict";
import test from "node:test";
import { compareQueryResultVersions } from "../packages/core/src/query-result-version-drift.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function entry(id, { name = id, category, description } = {}) {
  return {
    id,
    name,
    kind: marked("tool"),
    sources: marked(["https://example.test/index"]),
    private: false,
    mayBeSaved: true,
    ...(category === undefined ? {} : { category }),
    ...(description === undefined ? {} : { description }),
  };
}

test("reports a simultaneous visible and hidden exchange with unchanged totals", () => {
  const before = [
    entry("becomes-visible", {
      name: "Catalog helper",
      category: marked("security"),
    }),
    entry("becomes-hidden", {
      name: "Catalog helper",
      category: marked("testing-and-quality"),
    }),
  ];
  const after = [
    entry("becomes-visible", {
      name: "Catalog helper",
      category: marked("testing-and-quality"),
    }),
    entry("becomes-hidden", {
      name: "Catalog helper",
      category: marked("security"),
    }),
  ];
  const query = {
    text: "catalog helper",
    filters: { category: "testing-and-quality" },
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeTotal, 1);
  assert.equal(drift.afterTotal, 1);
  assert.equal(drift.beforeHiddenTotal, 1);
  assert.equal(drift.afterHiddenTotal, 1);
  assert.deepEqual(drift.hiddenDepartures, [
    {
      id: "becomes-visible",
      name: "Catalog helper",
      line: "Catalog helper [tool; security]",
      hiddenBy: ["category"],
      reason: "unhidden",
      newRank: 1,
    },
  ]);
  assert.equal(drift.newlyHidden[0].id, "becomes-hidden");
});

test("explains a corrected worked-out category using the prior hidden evidence", () => {
  const before = [
    entry("worked-category", {
      name: "Audit catalog",
      category: marked("security", "worked-out"),
    }),
  ];
  const after = [
    entry("worked-category", {
      name: "Audit catalog",
      category: marked("testing-and-quality", "corrected"),
    }),
  ];
  const query = {
    text: "audit catalog",
    filters: { category: "testing-and-quality" },
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.deepEqual(drift.hiddenDepartures, [
    {
      id: "worked-category",
      name: "Audit catalog",
      line: "Audit catalog [tool; security (worked out)]",
      hiddenBy: ["category"],
      reason: "unhidden",
      newRank: 1,
    },
  ]);
});

test("reports hidden departures beyond the hidden preview", () => {
  const before = Array.from({ length: 8 }, (_, index) =>
    entry(`hidden-${index}`, {
      name: "Shared catalog",
      category: marked("security"),
    }),
  );
  const after = before.filter((item) => item.id !== "hidden-7");
  const query = {
    text: "shared catalog",
    filters: { category: "testing-and-quality" },
  };

  const drift = compareQueryResultVersions(before, after, query);

  assert.equal(drift.beforeHiddenTotal, 8);
  assert.equal(drift.afterHiddenTotal, 7);
  assert.deepEqual(drift.hiddenDepartures, [
    {
      id: "hidden-7",
      name: "Shared catalog",
      line: "Shared catalog [tool; security]",
      hiddenBy: ["category"],
      reason: "removed",
    },
  ]);
});

test("reports loss of the text match and leaves a no-change replay empty", async (t) => {
  const hidden = entry("text-lost", {
    name: "Catalog helper",
    category: marked("security"),
  });
  const query = {
    text: "catalog helper",
    filters: { category: "testing-and-quality" },
  };
  const lost = compareQueryResultVersions(
    [hidden],
    [
      entry("text-lost", {
        name: "Different item",
        category: marked("security"),
      }),
    ],
    query,
  );
  assert.deepEqual(lost.hiddenDepartures, [
    {
      id: "text-lost",
      name: "Catalog helper",
      line: "Catalog helper [tool; security]",
      hiddenBy: ["category"],
      reason: "no-longer-matches",
    },
  ]);

  await t.test("replay has no hidden departures", () => {
    const replay = compareQueryResultVersions([hidden], [hidden], query);
    assert.deepEqual(replay.hiddenDepartures, []);
  });
});
