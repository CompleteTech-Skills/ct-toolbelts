import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseMergedIndexLabels } from "../packages/core/src/index-label-import-feedback.ts";
import { mergedSkillToListing } from "../packages/core/src/index-search-batches.ts";

function merged(listings) {
  return {
    id: "listing-repeated-example",
    name: "example",
    origin: { repo: "github.com/example/skills", path: "skill" },
    foundOn: [...new Set(listings.map((item) => item.source))],
    listings,
  };
}

function source(sourceName, listingUrl, overrides = {}) {
  return {
    source: sourceName,
    name: "example",
    listingUrl,
    scores: [],
    ...overrides,
  };
}

test("preserves existing shape without listingIndex for unique source and listingUrl pairs", () => {
  const input = merged([
    source("alpha", "https://alpha.example/skill", {
      tags: ["one", ` ${"a".repeat(121)} `],
      categories: ["cat-a"],
    }),
    source("alpha", "https://alpha.example/other", {
      tags: [" one "],
      categories: ["cat-b"],
    }),
    source("beta", "https://alpha.example/skill", {
      tags: ["two"],
      categories: ["cat-c"],
    }),
  ]);
  const snapshot = structuredClone(input);

  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, false);
  const [tags, categories] = feedback.fields;

  assert.deepEqual(tags.overlong, [
    {
      source: "alpha",
      listingUrl: "https://alpha.example/skill",
      position: 1,
      original: ` ${"a".repeat(121)} `,
      label: "a".repeat(121),
    },
  ]);
  for (const field of [tags, categories]) {
    for (const entry of field.distinctLabels) {
      for (const pos of entry.positions) {
        assert.equal(Object.hasOwn(pos, "listingIndex"), false);
      }
    }
    for (const pos of field.repeated) {
      assert.equal(Object.hasOwn(pos, "listingIndex"), false);
    }
    for (const pos of field.overlong) {
      assert.equal(Object.hasOwn(pos, "listingIndex"), false);
    }
  }
  assert.deepEqual(input, snapshot);
});

test("includes listingIndex for repeated URLs with overlapping trimmed tags", () => {
  const sharedUrl = "https://alpha.example/skill";
  const overlong = "t".repeat(121);
  const input = merged([
    source("alpha", sharedUrl, {
      tags: [" docs ", "unique-a", ` ${overlong} `],
    }),
    source("beta", "https://beta.example/skill", {
      tags: ["docs"],
    }),
    source("alpha", sharedUrl, {
      tags: ["docs", "unique-b", overlong],
    }),
  ]);
  const snapshot = structuredClone(input);

  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, false);
  const [tags] = feedback.fields;

  assert.deepEqual(tags.reasons, ["label-too-long"]);
  assert.equal(tags.distinctCount, 4);

  const docsGroup = tags.distinctLabels.find((item) => item.label === "docs");
  assert.ok(docsGroup);
  assert.deepEqual(docsGroup.positions, [
    {
      source: "alpha",
      listingUrl: sharedUrl,
      listingIndex: 0,
      position: 0,
      original: " docs ",
      label: "docs",
    },
    {
      source: "beta",
      listingUrl: "https://beta.example/skill",
      position: 0,
      original: "docs",
      label: "docs",
    },
    {
      source: "alpha",
      listingUrl: sharedUrl,
      listingIndex: 2,
      position: 0,
      original: "docs",
      label: "docs",
    },
  ]);

  assert.deepEqual(
    tags.overlong.map((item) => [
      item.source,
      item.listingIndex,
      item.position,
      item.original,
    ]),
    [
      ["alpha", 0, 2, ` ${overlong} `],
      ["alpha", 2, 2, overlong],
    ],
  );

  assert.deepEqual(
    tags.repeated.map((item) => [
      item.label,
      item.source,
      item.listingIndex,
      item.position,
    ]),
    [
      ["docs", "alpha", 0, 0],
      ["docs", "beta", undefined, 0],
      ["docs", "alpha", 2, 0],
      [overlong, "alpha", 0, 2],
      [overlong, "alpha", 2, 2],
    ],
  );
  assert.deepEqual(input, snapshot);
});

test("distinguishes different categories at the same slot across repeated listings", () => {
  const sharedUrl = "https://alpha.example/skill";
  const overlongCat = "c".repeat(121);
  const input = merged([
    source("alpha", sharedUrl, {
      categories: ["testing"],
    }),
    source("alpha", sharedUrl, {
      categories: [overlongCat],
    }),
  ]);

  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, false);
  const [, categories] = feedback.fields;

  assert.deepEqual(categories.reasons, ["label-too-long"]);
  assert.equal(categories.distinctCount, 2);
  assert.deepEqual(categories.repeated, []);
  assert.deepEqual(categories.overlong, [
    {
      source: "alpha",
      listingUrl: sharedUrl,
      listingIndex: 1,
      position: 0,
      original: overlongCat,
      label: overlongCat,
    },
  ]);
  assert.deepEqual(categories.distinctLabels, [
    {
      label: "testing",
      positions: [
        {
          source: "alpha",
          listingUrl: sharedUrl,
          listingIndex: 0,
          position: 0,
          original: "testing",
          label: "testing",
        },
      ],
    },
    {
      label: overlongCat,
      positions: [
        {
          source: "alpha",
          listingUrl: sharedUrl,
          listingIndex: 1,
          position: 0,
          original: overlongCat,
          label: overlongCat,
        },
      ],
    },
  ]);
});

test("tracks repeated identical rows and updates listingIndex when input order is reversed", () => {
  const sharedUrl = "https://alpha.example/skill";
  const longTag = "x".repeat(121);
  const identical = () =>
    source("alpha", sharedUrl, {
      tags: ["shared", longTag],
    });
  const other = () =>
    source("gamma", "https://gamma.example/skill", {
      tags: ["shared", "only-gamma"],
    });

  const forward = diagnoseMergedIndexLabels(
    merged([identical(), other(), identical()]),
  );
  const reversed = diagnoseMergedIndexLabels(
    merged([identical(), other(), identical()].reverse()),
  );

  assert.equal(forward.fits, false);
  assert.equal(reversed.fits, false);
  assert.deepEqual(
    forward.fields[0].overlong.map((item) => [
      item.listingIndex,
      item.position,
    ]),
    [
      [0, 1],
      [2, 1],
    ],
  );
  assert.deepEqual(
    reversed.fields[0].overlong.map((item) => [
      item.listingIndex,
      item.position,
    ]),
    [
      [0, 1],
      [2, 1],
    ],
  );

  const asymmetric = [
    source("alpha", sharedUrl, { tags: ["shared"] }),
    source("gamma", "https://gamma.example/skill", { tags: ["only-gamma"] }),
    source("alpha", sharedUrl, { tags: ["shared", longTag] }),
  ];
  const asymmetricForward = diagnoseMergedIndexLabels(merged(asymmetric));
  const asymmetricReversed = diagnoseMergedIndexLabels(
    merged([...asymmetric].reverse()),
  );

  assert.deepEqual(
    asymmetricForward.fields[0].overlong.map((item) => item.listingIndex),
    [2],
  );
  assert.deepEqual(
    asymmetricReversed.fields[0].overlong.map((item) => item.listingIndex),
    [0],
  );
  assert.deepEqual(
    asymmetricForward.fields[0].repeated.map((item) => item.listingIndex),
    [0, 2],
  );
  assert.deepEqual(
    asymmetricReversed.fields[0].repeated.map((item) => item.listingIndex),
    [0, 2],
  );
});

test("includes listingIndex even when the duplicate row contributes to the other field", () => {
  const sharedUrl = "https://alpha.example/skill";
  const input = merged([
    source("alpha", sharedUrl, { tags: ["docs"] }),
    source("alpha", sharedUrl, { categories: ["automation"] }),
  ]);

  const feedback = diagnoseMergedIndexLabels(input);
  assert.equal(feedback.fits, true);
  assert.equal(
    feedback.fields[0].distinctLabels[0].positions[0].listingIndex,
    0,
  );
  assert.equal(
    feedback.fields[1].distinctLabels[0].positions[0].listingIndex,
    1,
  );
  assert.deepEqual(feedback.listing, mergedSkillToListing(input));
});

test("correcting one row makes diagnosis and mergedSkillToListing agree at the 20-label and 120-character limits", () => {
  const sharedUrl = "https://alpha.example/skill";
  const firstLabels = Array.from({ length: 19 }, (_, i) => `tag-${i}`);
  const limit120 = "z".repeat(120);
  const input = merged([
    source("alpha", sharedUrl, { tags: firstLabels }),
    source("alpha", sharedUrl, { tags: ["tag-0", "extra-1", `${limit120}x`] }),
  ]);

  const before = diagnoseMergedIndexLabels(input);
  assert.equal(before.fits, false);
  assert.deepEqual(before.fields[0].reasons, [
    "label-too-long",
    "too-many-labels",
  ]);
  assert.equal(before.fields[0].distinctCount, 21);
  assert.deepEqual(
    before.fields[0].overlong.map((item) => [item.listingIndex, item.position]),
    [[1, 2]],
  );
  assert.throws(() => mergedSkillToListing(input), TypeError);

  // Correct only row 1: keep the repeated label and trim the 20th label to 120 chars.
  input.listings[1].tags = [" tag-0 ", ` ${limit120} `];

  const after = diagnoseMergedIndexLabels(input);
  assert.equal(after.fits, true);
  assert.equal(after.fields[0].distinctCount, 20);
  assert.deepEqual(after.fields[0].reasons, []);
  assert.deepEqual(after.fields[0].overlong, []);
  assert.deepEqual(after.fields[0].repeated, [
    {
      source: "alpha",
      listingUrl: sharedUrl,
      listingIndex: 0,
      position: 0,
      original: "tag-0",
      label: "tag-0",
    },
    {
      source: "alpha",
      listingUrl: sharedUrl,
      listingIndex: 1,
      position: 0,
      original: " tag-0 ",
      label: "tag-0",
    },
  ]);
  assert.deepEqual(after.listing, mergedSkillToListing(input));
  assert.equal(after.listing?.tags?.length, 20);
  assert.ok(after.listing?.tags?.includes(limit120));
});

test("rejects malformed merged input without side effects", () => {
  assert.throws(() => diagnoseMergedIndexLabels(null), TypeError);
  assert.throws(() => diagnoseMergedIndexLabels({}), TypeError);
});
