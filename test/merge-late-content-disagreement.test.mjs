import assert from "node:assert/strict";
import test from "node:test";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { resolveMergedSkillOrigin } from "../packages/core/src/merged-skill-origin.ts";

const SKILL_NAME = "fixture-late-content-skill";
const REPO = "github.com/example-org/late-content-skills";
const DISTRACTOR_REPO = "github.com/example-other/distractor-skills";
const FOLDER_OLD = "skills/origin-old";
const FOLDER_NEW = "skills/origin-new";
const FOLDER_DISTRACTOR = "skills/origin-distractor";

const HASH_ORIGINAL = "sha256:synthetic-late-content-v1";
const HASH_NEW = "sha256:synthetic-late-content-v2";
const HASH_SHARED = "sha256:synthetic-late-content-shared";
const HASH_DISTRACTOR = "sha256:synthetic-late-content-distractor";

const URLS = {
  oldOrigin: "https://old-origin.example.test/skills/late-content",
  newOrigin: "https://new-origin.example.test/skills/late-content",
  hiddenStay: "https://catalog-stay.example.test/skills/late-content",
  hiddenDepart: "https://catalog-depart.example.test/skills/late-content",
  distractorOrigin: "https://distractor.example.test/skills/late-content",
  distractorNameOnly: "https://name-only.example.test/skills/late-content",
};

const META_STAY = { label: "staying-site-meta", revision: 1 };
const META_DEPART_V1 = { label: "departed-site-meta-v1", revision: 1 };
const META_DEPART_V2 = { label: "departed-site-meta-v2", revision: 2 };
const META_DISTRACTOR = { label: "same-name-distractor-meta", revision: 9 };

function listing(source, listingUrl, overrides = {}) {
  return {
    source,
    name: SKILL_NAME,
    listingUrl,
    ...overrides,
  };
}

function findGroupByUrl(groups, listingUrl) {
  const matches = groups.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(
    matches.length,
    1,
    `expected exactly one group containing ${listingUrl}`,
  );
  return matches[0];
}

function assertAccounting(input, groups) {
  const inputUrls = input.map((item) => item.listingUrl).sort();
  const mergedUrls = groups.flatMap((group) =>
    group.listings.map((item) => item.listingUrl),
  );
  assert.equal(new Set(inputUrls).size, input.length, "input URLs are unique");
  assert.equal(
    mergedUrls.length,
    input.length,
    "every listing is accounted for",
  );
  assert.deepEqual([...mergedUrls].sort(), inputUrls);
}

function mergeAndCheckOrder(snapshot) {
  const before = structuredClone(snapshot);
  const forward = mergeListings(snapshot);
  const reversed = mergeListings([...snapshot].reverse());
  assert.deepEqual(snapshot, before, "mergeListings must not mutate input");
  assert.deepEqual(reversed, forward, "reversed arrival order must match");
  assertAccounting(snapshot, forward);
  return forward;
}

function metadataLabels(group) {
  return group.listings
    .map((item) => item.extra?.label ?? null)
    .filter((label) => label !== null)
    .sort();
}

test("late content disagreement moves the departed hidden listing and drops its attribution and metadata from the old origin", () => {
  // Snapshot 1: one known origin and two independent repo-less listings matching its content.
  const initialSnapshot = [
    listing("old-origin", URLS.oldOrigin, {
      repo: REPO,
      path: FOLDER_OLD,
      contentHash: HASH_ORIGINAL,
    }),
    listing("hidden-stay", URLS.hiddenStay, {
      contentHash: HASH_ORIGINAL,
      extra: META_STAY,
    }),
    listing("hidden-depart", URLS.hiddenDepart, {
      contentHash: HASH_ORIGINAL,
      extra: META_DEPART_V1,
    }),
  ];

  const initialMerged = mergeAndCheckOrder(initialSnapshot);
  assert.equal(initialMerged.length, 1);
  assert.deepEqual(initialMerged[0].origin, { repo: REPO, path: FOLDER_OLD });
  assert.deepEqual(initialMerged[0].foundOn, [
    "hidden-depart",
    "hidden-stay",
    "old-origin",
  ]);
  assert.deepEqual(metadataLabels(initialMerged[0]), [
    "departed-site-meta-v1",
    "staying-site-meta",
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(initialMerged[0]), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_OLD,
    foundOn: ["hidden-depart", "hidden-stay", "old-origin"],
  });

  // Snapshot 2: the departed hidden listing changes content before the new known folder arrives.
  const detachedSnapshot = [
    listing("old-origin", URLS.oldOrigin, {
      repo: REPO,
      path: FOLDER_OLD,
      contentHash: HASH_ORIGINAL,
    }),
    listing("hidden-stay", URLS.hiddenStay, {
      contentHash: HASH_ORIGINAL,
      extra: META_STAY,
    }),
    listing("hidden-depart", URLS.hiddenDepart, {
      contentHash: HASH_NEW,
      extra: META_DEPART_V2,
    }),
  ];

  const detachedMerged = mergeAndCheckOrder(detachedSnapshot);
  assert.equal(detachedMerged.length, 2);

  const oldAfterDetach = findGroupByUrl(detachedMerged, URLS.oldOrigin);
  const departAfterDetach = findGroupByUrl(detachedMerged, URLS.hiddenDepart);
  assert.notEqual(oldAfterDetach.id, departAfterDetach.id);
  assert.deepEqual(oldAfterDetach.foundOn, ["hidden-stay", "old-origin"]);
  assert.deepEqual(metadataLabels(oldAfterDetach), ["staying-site-meta"]);
  assert.equal(
    oldAfterDetach.listings.some(
      (item) => item.listingUrl === URLS.hiddenDepart,
    ),
    false,
  );
  assert.deepEqual(departAfterDetach.origin, null);
  assert.deepEqual(departAfterDetach.foundOn, ["hidden-depart"]);
  assert.deepEqual(metadataLabels(departAfterDetach), [
    "departed-site-meta-v2",
  ]);
  assert.deepEqual(resolveMergedSkillOrigin(departAfterDetach), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["hidden-depart"],
  });

  // Snapshot 3: a second known folder arrives carrying the new content evidence.
  const splitSnapshot = [
    listing("old-origin", URLS.oldOrigin, {
      repo: REPO,
      path: FOLDER_OLD,
      contentHash: HASH_ORIGINAL,
    }),
    listing("new-origin", URLS.newOrigin, {
      repo: REPO,
      path: FOLDER_NEW,
      contentHash: HASH_NEW,
    }),
    listing("hidden-stay", URLS.hiddenStay, {
      contentHash: HASH_ORIGINAL,
      extra: META_STAY,
    }),
    listing("hidden-depart", URLS.hiddenDepart, {
      contentHash: HASH_NEW,
      extra: META_DEPART_V2,
    }),
  ];

  const splitMerged = mergeAndCheckOrder(splitSnapshot);
  assert.equal(splitMerged.length, 2);

  const oldGroup = findGroupByUrl(splitMerged, URLS.oldOrigin);
  const newGroup = findGroupByUrl(splitMerged, URLS.newOrigin);
  assert.notEqual(oldGroup.id, newGroup.id);

  assert.deepEqual(oldGroup.origin, { repo: REPO, path: FOLDER_OLD });
  assert.deepEqual(oldGroup.foundOn, ["hidden-stay", "old-origin"]);
  assert.deepEqual(metadataLabels(oldGroup), ["staying-site-meta"]);
  assert.equal(
    oldGroup.listings.some((item) => item.listingUrl === URLS.hiddenDepart),
    false,
  );
  assert.deepEqual(resolveMergedSkillOrigin(oldGroup), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_OLD,
    foundOn: ["hidden-stay", "old-origin"],
  });

  assert.deepEqual(newGroup.origin, { repo: REPO, path: FOLDER_NEW });
  assert.deepEqual(newGroup.foundOn, ["hidden-depart", "new-origin"]);
  assert.deepEqual(metadataLabels(newGroup), ["departed-site-meta-v2"]);
  assert.deepEqual(resolveMergedSkillOrigin(newGroup), {
    status: "resolved",
    repo: REPO,
    path: FOLDER_NEW,
    foundOn: ["hidden-depart", "new-origin"],
  });
});

test("hidden listings follow only unambiguous current content evidence", () => {
  const ambiguousSnapshot = [
    listing("old-origin", URLS.oldOrigin, {
      repo: REPO,
      path: FOLDER_OLD,
      contentHash: HASH_SHARED,
    }),
    listing("new-origin", URLS.newOrigin, {
      repo: REPO,
      path: FOLDER_NEW,
      contentHash: HASH_SHARED,
    }),
    listing("hidden-stay", URLS.hiddenStay, {
      contentHash: HASH_ORIGINAL,
      extra: META_STAY,
    }),
    listing("hidden-depart", URLS.hiddenDepart, {
      contentHash: HASH_SHARED,
      extra: META_DEPART_V2,
    }),
  ];

  const ambiguousMerged = mergeAndCheckOrder(ambiguousSnapshot);
  assert.equal(ambiguousMerged.length, 4);

  const oldGroup = findGroupByUrl(ambiguousMerged, URLS.oldOrigin);
  const newGroup = findGroupByUrl(ambiguousMerged, URLS.newOrigin);
  const stayGroup = findGroupByUrl(ambiguousMerged, URLS.hiddenStay);
  const departGroup = findGroupByUrl(ambiguousMerged, URLS.hiddenDepart);
  assert.equal(
    new Set([oldGroup.id, newGroup.id, stayGroup.id, departGroup.id]).size,
    4,
  );

  assert.deepEqual(oldGroup.foundOn, ["old-origin"]);
  assert.deepEqual(metadataLabels(oldGroup), []);
  assert.deepEqual(newGroup.foundOn, ["new-origin"]);
  assert.deepEqual(metadataLabels(newGroup), []);

  assert.deepEqual(stayGroup.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(stayGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["hidden-stay"],
  });
  assert.deepEqual(departGroup.origin, null);
  assert.deepEqual(resolveMergedSkillOrigin(departGroup), {
    status: "unresolved",
    reason: "no-original-repository",
    foundOn: ["hidden-depart"],
  });
});

test("keeps concrete origins separate with reversed arrival and same-name distractors", () => {
  const distractorListings = [
    listing("distractor-origin", URLS.distractorOrigin, {
      repo: DISTRACTOR_REPO,
      path: FOLDER_DISTRACTOR,
      contentHash: HASH_DISTRACTOR,
      extra: META_DISTRACTOR,
    }),
    listing("distractor-name-only", URLS.distractorNameOnly),
  ];

  const snapshots = [
    {
      label: "initial-with-distractors",
      expectedGroups: 3,
      expectedOldFoundOn: ["hidden-depart", "hidden-stay", "old-origin"],
      expectedOldMeta: ["departed-site-meta-v1", "staying-site-meta"],
      expectedNewFoundOn: null,
      listings: [
        listing("old-origin", URLS.oldOrigin, {
          repo: REPO,
          path: FOLDER_OLD,
          contentHash: HASH_ORIGINAL,
        }),
        listing("hidden-stay", URLS.hiddenStay, {
          contentHash: HASH_ORIGINAL,
          extra: META_STAY,
        }),
        listing("hidden-depart", URLS.hiddenDepart, {
          contentHash: HASH_ORIGINAL,
          extra: META_DEPART_V1,
        }),
        ...distractorListings,
      ],
    },
    {
      label: "split-with-distractors",
      expectedGroups: 4,
      expectedOldFoundOn: ["hidden-stay", "old-origin"],
      expectedOldMeta: ["staying-site-meta"],
      expectedNewFoundOn: ["hidden-depart", "new-origin"],
      listings: [
        listing("old-origin", URLS.oldOrigin, {
          repo: REPO,
          path: FOLDER_OLD,
          contentHash: HASH_ORIGINAL,
        }),
        listing("new-origin", URLS.newOrigin, {
          repo: REPO,
          path: FOLDER_NEW,
          contentHash: HASH_NEW,
        }),
        listing("hidden-stay", URLS.hiddenStay, {
          contentHash: HASH_ORIGINAL,
          extra: META_STAY,
        }),
        listing("hidden-depart", URLS.hiddenDepart, {
          contentHash: HASH_NEW,
          extra: META_DEPART_V2,
        }),
        ...distractorListings,
      ],
    },
    {
      label: "ambiguous-with-distractors",
      expectedGroups: 6,
      expectedOldFoundOn: ["old-origin"],
      expectedOldMeta: [],
      expectedNewFoundOn: ["new-origin"],
      listings: [
        listing("old-origin", URLS.oldOrigin, {
          repo: REPO,
          path: FOLDER_OLD,
          contentHash: HASH_SHARED,
        }),
        listing("new-origin", URLS.newOrigin, {
          repo: REPO,
          path: FOLDER_NEW,
          contentHash: HASH_SHARED,
        }),
        listing("hidden-stay", URLS.hiddenStay, {
          contentHash: HASH_ORIGINAL,
          extra: META_STAY,
        }),
        listing("hidden-depart", URLS.hiddenDepart, {
          contentHash: HASH_SHARED,
          extra: META_DEPART_V2,
        }),
        ...distractorListings,
      ],
    },
  ];

  for (const snapshot of snapshots) {
    const merged = mergeAndCheckOrder(snapshot.listings);
    assert.equal(merged.length, snapshot.expectedGroups, snapshot.label);

    const oldGroup = findGroupByUrl(merged, URLS.oldOrigin);
    const distractorOriginGroup = findGroupByUrl(merged, URLS.distractorOrigin);
    const distractorNameOnlyGroup = findGroupByUrl(
      merged,
      URLS.distractorNameOnly,
    );

    assert.deepEqual(oldGroup.foundOn, snapshot.expectedOldFoundOn);
    assert.deepEqual(metadataLabels(oldGroup), snapshot.expectedOldMeta);
    assert.deepEqual(distractorOriginGroup.origin, {
      repo: DISTRACTOR_REPO,
      path: FOLDER_DISTRACTOR,
    });
    assert.deepEqual(distractorOriginGroup.foundOn, ["distractor-origin"]);
    assert.deepEqual(metadataLabels(distractorOriginGroup), [
      "same-name-distractor-meta",
    ]);
    assert.deepEqual(distractorNameOnlyGroup.origin, null);
    assert.deepEqual(distractorNameOnlyGroup.foundOn, ["distractor-name-only"]);
    assert.notEqual(oldGroup.id, distractorOriginGroup.id);
    assert.notEqual(oldGroup.id, distractorNameOnlyGroup.id);
    assert.notEqual(distractorOriginGroup.id, distractorNameOnlyGroup.id);

    if (snapshot.expectedNewFoundOn !== null) {
      const newGroup = findGroupByUrl(merged, URLS.newOrigin);
      assert.deepEqual(newGroup.origin, { repo: REPO, path: FOLDER_NEW });
      assert.deepEqual(newGroup.foundOn, snapshot.expectedNewFoundOn);
      assert.notEqual(oldGroup.id, newGroup.id);
      assert.notEqual(newGroup.id, distractorOriginGroup.id);
      assert.notEqual(newGroup.id, distractorNameOnlyGroup.id);
    }
  }
});

test("empty content evidence detaches the departed listing without joining another empty-hash origin", () => {
  const snapshot = [
    listing("old-origin", URLS.oldOrigin, {
      repo: REPO,
      path: FOLDER_OLD,
      contentHash: HASH_ORIGINAL,
    }),
    listing("new-origin", URLS.newOrigin, {
      repo: REPO,
      path: FOLDER_NEW,
      contentHash: "",
    }),
    listing("hidden-stay", URLS.hiddenStay, {
      contentHash: HASH_ORIGINAL,
      extra: META_STAY,
    }),
    listing("hidden-depart", URLS.hiddenDepart, {
      contentHash: "",
      extra: META_DEPART_V2,
    }),
  ];

  const merged = mergeAndCheckOrder(snapshot);
  assert.equal(merged.length, 3);

  const oldGroup = findGroupByUrl(merged, URLS.oldOrigin);
  const newGroup = findGroupByUrl(merged, URLS.newOrigin);
  const departGroup = findGroupByUrl(merged, URLS.hiddenDepart);
  assert.equal(new Set([oldGroup.id, newGroup.id, departGroup.id]).size, 3);
  assert.deepEqual(oldGroup.foundOn, ["hidden-stay", "old-origin"]);
  assert.deepEqual(metadataLabels(oldGroup), ["staying-site-meta"]);
  assert.deepEqual(newGroup.foundOn, ["new-origin"]);
  assert.deepEqual(departGroup.origin, null);
  assert.deepEqual(departGroup.foundOn, ["hidden-depart"]);
  assert.deepEqual(metadataLabels(departGroup), ["departed-site-meta-v2"]);
});
