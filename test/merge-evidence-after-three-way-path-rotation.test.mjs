import assert from "node:assert/strict";
import test from "node:test";
import { combineSearchResults } from "../packages/core/src/combined-search-results.ts";
import { CrossPageListings } from "../packages/core/src/cross-page-listings.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { searchAllSources } from "../packages/core/src/parallel-search.ts";

const skillName = "release-helper";
const sourceNames = ["alpha", "beta", "gamma"];
const repoA = "github.com/example-org/skills-a";
const repoB = "github.com/example-org/skills-b";
const pathA = "skills/release-helper";
const pathB = "tools/release-helper";
const hashA = "content-verified-alpha";
const hashB = "content-verified-beta";

function listing(source, slug, overrides = {}) {
  return {
    source,
    name: skillName,
    listingUrl: `https://${source}.example/${slug}`,
    scores: [],
    ...overrides,
  };
}

function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let index = 0; index < items.length; index += 1) {
    const head = items[index];
    const rest = [...items.slice(0, index), ...items.slice(index + 1)];
    for (const tail of permutations(rest)) {
      out.push([head, ...tail]);
    }
  }
  return out;
}

function completionGate() {
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  return { waiting, release };
}

async function fetchSnapshotInOrder(pages, completionOrder) {
  const gates = new Map(pages.map((entry) => [entry.source, completionGate()]));
  const sources = pages.map((entry) => ({
    source: entry.source,
    async search() {
      await gates.get(entry.source).waiting;
      return {
        ok: true,
        results: structuredClone(entry.results),
        more: entry.more,
      };
    },
  }));
  const pending = searchAllSources(
    sources,
    { text: skillName },
    { timeLimitMs: 1_000 },
  );
  for (const name of completionOrder) {
    gates.get(name).release();
    await new Promise((resolve) => setImmediate(resolve));
  }
  const searchResult = await pending;
  return {
    searchResult,
    combined: combineSearchResults(searchResult),
  };
}

function groupForUrl(results, listingUrl) {
  const matches = results.filter((group) =>
    group.listings.some((item) => item.listingUrl === listingUrl),
  );
  assert.equal(matches.length, 1, `expected one group for ${listingUrl}`);
  return matches[0];
}

function compareStrings(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertSnapshotMatchesMerge(
  label,
  snapshotResults,
  allListings,
  expectedGroupCount,
) {
  const direct = mergeListings(allListings);
  assert.deepEqual(snapshotResults, direct, `${label}: matches mergeListings`);
  assert.equal(
    snapshotResults.length,
    expectedGroupCount,
    `${label}: distinct result count`,
  );

  const flattened = snapshotResults.flatMap((group) => group.listings);
  assert.equal(
    flattened.length,
    allListings.length,
    `${label}: total listing count preserved`,
  );
  assert.equal(
    new Set(flattened.map((item) => item.listingUrl)).size,
    allListings.length,
    `${label}: original listing URLs remain unique`,
  );

  for (const group of snapshotResults) {
    const expectedSources = [
      ...new Set(group.listings.map((item) => item.source)),
    ].sort(compareStrings);
    assert.deepEqual(
      group.foundOn,
      expectedSources,
      `${label}: retained site attribution`,
    );
    assert.equal(
      group.foundOn.length,
      new Set(group.foundOn).size,
      `${label}: no duplicate sites in foundOn`,
    );
    if (group.origin !== null) {
      assert.equal(
        group.origin.repo,
        group.origin.repo.toLowerCase(),
        `${label}: origin repo normalized lowercase`,
      );
    }
  }
}

function assertGroupMembership(
  label,
  results,
  anchorUrl,
  expectedOrigin,
  expectedMembers,
) {
  const group = groupForUrl(results, anchorUrl);
  assert.deepEqual(group.origin, expectedOrigin, `${label}: origin`);
  assert.deepEqual(
    group.foundOn,
    [...new Set(expectedMembers.map((member) => member.source))].sort(
      compareStrings,
    ),
    `${label}: foundOn`,
  );
  assert.deepEqual(
    group.listings
      .map((item) => ({
        listingUrl: item.listingUrl,
        source: item.source,
        path: item.path,
      }))
      .sort((left, right) => compareStrings(left.listingUrl, right.listingUrl)),
    expectedMembers
      .map((member) => ({
        listingUrl: member.listingUrl,
        source: member.source,
        path: member.path,
      }))
      .sort((left, right) => compareStrings(left.listingUrl, right.listingUrl)),
    `${label}: membership, source attribution, and provider path`,
  );
}

const urlAlpha = "https://alpha.example/entry";
const urlBeta = "https://beta.example/entry";
const urlGamma = "https://gamma.example/entry";

test("three-site rotation becomes ambiguous then restores unique origin across all completion orders", async () => {
  const snapshots = [
    {
      name: "page-1-unique-match",
      expectedGroupCount: 2,
      expectedMore: ["alpha", "beta", "gamma"],
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [listing("gamma", "entry", { contentHash: hashA })],
        },
      ],
      verify(results, label) {
        assertGroupMembership(
          `${label} alpha+gamma`,
          results,
          urlAlpha,
          { repo: repoA, path: pathA },
          [
            { listingUrl: urlAlpha, source: "alpha", path: pathA },
            { listingUrl: urlGamma, source: "gamma", path: undefined },
          ],
        );
        assertGroupMembership(
          `${label} beta`,
          results,
          urlBeta,
          { repo: repoB, path: pathB },
          [{ listingUrl: urlBeta, source: "beta", path: pathB }],
        );
        assert.notEqual(
          groupForUrl(results, urlAlpha).id,
          groupForUrl(results, urlBeta).id,
        );
      },
    },
    {
      name: "page-2-ambiguous-content",
      expectedGroupCount: 3,
      expectedMore: ["alpha", "beta", "gamma"],
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [listing("gamma", "entry", { contentHash: hashA })],
        },
      ],
      verify(results, label) {
        assertGroupMembership(
          `${label} alpha`,
          results,
          urlAlpha,
          { repo: repoA, path: pathA },
          [{ listingUrl: urlAlpha, source: "alpha", path: pathA }],
        );
        assertGroupMembership(
          `${label} beta`,
          results,
          urlBeta,
          { repo: repoB, path: pathB },
          [{ listingUrl: urlBeta, source: "beta", path: pathB }],
        );
        assertGroupMembership(`${label} gamma`, results, urlGamma, null, [
          { listingUrl: urlGamma, source: "gamma", path: undefined },
        ]);
      },
    },
    {
      name: "page-3-restored-unique-origin",
      expectedGroupCount: 1,
      expectedMore: [],
      pages: [
        {
          source: "alpha",
          more: false,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: false,
          results: [
            listing("beta", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "gamma",
          more: false,
          results: [listing("gamma", "entry", { contentHash: hashA })],
        },
      ],
      verify(results, label) {
        assertGroupMembership(
          `${label} all-three`,
          results,
          urlAlpha,
          { repo: repoA, path: pathA },
          [
            { listingUrl: urlAlpha, source: "alpha", path: pathA },
            { listingUrl: urlBeta, source: "beta", path: pathA },
            { listingUrl: urlGamma, source: "gamma", path: undefined },
          ],
        );
      },
    },
  ];

  const orders = permutations(sourceNames);
  assert.equal(orders.length, 6);

  const baselineBySnapshot = new Map();
  for (const order of orders) {
    const tracker = new CrossPageListings();
    for (const snapshot of snapshots) {
      const label = `${snapshot.name} [${order.join("->")}]`;
      const { searchResult, combined } = await fetchSnapshotInOrder(
        snapshot.pages,
        order,
      );
      const tracked = tracker.add(searchResult);
      const allListings = snapshot.pages.flatMap((page) => page.results);

      assert.deepEqual(tracked, combined, `${label}: tracker matches combined`);
      assert.deepEqual(
        tracked.moreSources,
        snapshot.expectedMore,
        `${label}: moreSources`,
      );
      assertSnapshotMatchesMerge(
        label,
        tracked.results,
        allListings,
        snapshot.expectedGroupCount,
      );
      snapshot.verify(tracked.results, label);

      if (!baselineBySnapshot.has(snapshot.name)) {
        baselineBySnapshot.set(snapshot.name, structuredClone(tracked));
      } else {
        assert.deepEqual(
          tracked,
          baselineBySnapshot.get(snapshot.name),
          `${label}: order independent`,
        );
      }
    }
  }
});

test("cyclic three-way path rotation updates membership and preserves provider paths", async () => {
  const rotation = [
    {
      name: "rotation-1",
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [
            listing("gamma", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
      ],
      groupA: [
        { listingUrl: urlAlpha, source: "alpha", path: pathA },
        { listingUrl: urlGamma, source: "gamma", path: pathA },
      ],
      groupB: [{ listingUrl: urlBeta, source: "beta", path: pathB }],
    },
    {
      name: "rotation-2",
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [
            listing("gamma", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
      ],
      groupA: [{ listingUrl: urlBeta, source: "beta", path: pathA }],
      groupB: [
        { listingUrl: urlAlpha, source: "alpha", path: pathB },
        { listingUrl: urlGamma, source: "gamma", path: pathB },
      ],
    },
    {
      name: "rotation-3",
      pages: [
        {
          source: "alpha",
          more: false,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: false,
          results: [
            listing("beta", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "gamma",
          more: false,
          results: [
            listing("gamma", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
      ],
      groupA: [
        { listingUrl: urlAlpha, source: "alpha", path: pathA },
        { listingUrl: urlBeta, source: "beta", path: pathA },
      ],
      groupB: [{ listingUrl: urlGamma, source: "gamma", path: pathB }],
    },
  ];

  const orders = permutations(sourceNames);
  for (const order of orders) {
    const tracker = new CrossPageListings();
    for (const step of rotation) {
      const label = `${step.name} [${order.join("->")}]`;
      const { searchResult, combined } = await fetchSnapshotInOrder(
        step.pages,
        order,
      );
      const tracked = tracker.add(searchResult);
      const allListings = step.pages.flatMap((page) => page.results);

      assert.deepEqual(tracked, combined, `${label}: tracker matches combined`);
      assertSnapshotMatchesMerge(label, tracked.results, allListings, 2);
      assertGroupMembership(
        `${label} origin-a`,
        tracked.results,
        step.groupA[0].listingUrl,
        { repo: repoA, path: pathA },
        step.groupA,
      );
      assertGroupMembership(
        `${label} origin-b`,
        tracked.results,
        step.groupB[0].listingUrl,
        { repo: repoB, path: pathB },
        step.groupB,
      );
    }
  }
});

test("familiar display name alone never binds a listing to its previous folder", async () => {
  const sequence = [
    {
      name: "initially-bound-by-content",
      expectedGroupCount: 2,
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [listing("gamma", "entry", { contentHash: hashA })],
        },
      ],
      expectedGammaOrigin: { repo: repoA, path: pathA },
      expectedGammaFoundOn: ["alpha", "gamma"],
    },
    {
      name: "same-name-without-hash",
      expectedGroupCount: 3,
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [listing("gamma", "entry")],
        },
      ],
      expectedGammaOrigin: null,
      expectedGammaFoundOn: ["gamma"],
    },
    {
      name: "same-name-with-unmatched-hash",
      expectedGroupCount: 3,
      pages: [
        {
          source: "alpha",
          more: true,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: true,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: true,
          results: [
            listing("gamma", "entry", {
              contentHash: "content-unmatched-gamma",
            }),
          ],
        },
      ],
      expectedGammaOrigin: null,
      expectedGammaFoundOn: ["gamma"],
    },
    {
      name: "rebound-once-content-matches-again",
      expectedGroupCount: 2,
      pages: [
        {
          source: "alpha",
          more: false,
          results: [
            listing("alpha", "entry", {
              repo: repoA,
              path: pathA,
              contentHash: hashA,
            }),
          ],
        },
        {
          source: "beta",
          more: false,
          results: [
            listing("beta", "entry", {
              repo: repoB,
              path: pathB,
              contentHash: hashB,
            }),
          ],
        },
        {
          source: "gamma",
          more: false,
          results: [listing("gamma", "entry", { contentHash: hashA })],
        },
      ],
      expectedGammaOrigin: { repo: repoA, path: pathA },
      expectedGammaFoundOn: ["alpha", "gamma"],
    },
  ];

  for (const order of [
    ["alpha", "beta", "gamma"],
    ["gamma", "beta", "alpha"],
  ]) {
    const tracker = new CrossPageListings();
    for (const step of sequence) {
      const label = `${step.name} [${order.join("->")}]`;
      const { searchResult, combined } = await fetchSnapshotInOrder(
        step.pages,
        order,
      );
      const tracked = tracker.add(searchResult);
      const allListings = step.pages.flatMap((page) => page.results);

      assert.deepEqual(tracked, combined, `${label}: tracker matches combined`);
      assertSnapshotMatchesMerge(
        label,
        tracked.results,
        allListings,
        step.expectedGroupCount,
      );

      const gammaGroup = groupForUrl(tracked.results, urlGamma);
      assert.deepEqual(
        gammaGroup.origin,
        step.expectedGammaOrigin,
        `${label}: gamma origin`,
      );
      assert.deepEqual(
        gammaGroup.foundOn,
        step.expectedGammaFoundOn,
        `${label}: gamma foundOn`,
      );
    }
  }
});
