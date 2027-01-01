import assert from "node:assert/strict";
import test from "node:test";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";

const source = (id, name, patch = {}) => ({
  id,
  name,
  connector: id === "catalog-a" ? "skillsmp" : "skills.sh",
  baseUrl: `https://${id}.example`,
  enabled: true,
  saveResults: false,
  ...patch,
});

const revision = (number, sources) => ({
  format: 1,
  revision: number,
  sources,
});

const accepted = [
  revision(20, [
    source("catalog-a", "Shared Catalog", {
      saveResults: false,
      dailyLimit: 20,
    }),
    source("catalog-b", "Shared Catalog", {
      saveResults: true,
      dailyLimit: 40,
    }),
  ]),
  revision(21, [
    source("catalog-a", "Shared Catalog", {
      saveResults: true,
      dailyLimit: 20,
    }),
    source("catalog-b", "Shared Catalog", {
      saveResults: true,
      dailyLimit: 65,
    }),
  ]),
  revision(22, [
    source("catalog-a", "Catalog B", {
      saveResults: true,
      dailyLimit: 20,
    }),
    source("catalog-b", "Catalog A", {
      saveResults: true,
      dailyLimit: 65,
    }),
  ]),
  revision(23, [
    source("catalog-b", "Catalog A", {
      saveResults: true,
      dailyLimit: 65,
    }),
  ]),
];

function reordered(lists) {
  return lists.map((list) => ({
    ...structuredClone(list),
    sources: [...list.sources].reverse(),
  }));
}

function viewHtml(list, waiting = []) {
  return renderNodes(
    sourceReviewNameCollisionsView({
      state: { list: structuredClone(list), waiting: structuredClone(waiting) },
      notices: [],
    }).body,
  );
}

test("policy changes and name clarifications stay attached to source IDs", () => {
  const before = structuredClone(accepted);
  const units = compareSourceReviewPolicyUnits(accepted);

  assert.deepEqual(units.policyTransitions, [
    {
      fromRevision: 20,
      revision: 21,
      sourceId: "catalog-a",
      saveResults: { from: false, to: true },
    },
    {
      fromRevision: 20,
      revision: 21,
      sourceId: "catalog-b",
      dailyLimit: {
        from: { kind: "value", value: 40 },
        to: { kind: "value", value: 65 },
      },
    },
  ]);
  assert.deepEqual(units.removed, [
    {
      fromRevision: 22,
      revision: 23,
      sourceId: "catalog-a",
      source: accepted[2].sources[0],
    },
  ]);
  assert.deepEqual(units.introduced, []);
  assert.deepEqual(units.gaps, []);
  assert.deepEqual(compareSourceReviewPolicyUnits(reordered(accepted)), units);
  assert.deepEqual(accepted, before);

  const collision = viewHtml(accepted[0]);
  assert.match(collision, /Ambiguous source names/);
  assert.match(
    collision,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>catalog-a<\/code>\)/,
  );
  assert.match(
    collision,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>catalog-b<\/code>\)/,
  );

  const proposals = viewHtml(accepted[0], accepted[1].sources);
  assert.match(proposals, /catalog-a/);
  assert.match(
    proposals,
    /Current active save results[\s\S]*?Not allowed[\s\S]*?Proposed save results[\s\S]*?Allowed/,
  );
  assert.match(
    proposals,
    /Current active daily limit[\s\S]*?20 per day[\s\S]*?Proposed daily limit[\s\S]*?20 per day/,
  );
  assert.match(
    proposals,
    /<strong>Shared Catalog<\/strong> \(<code>catalog-b<\/code>\)[\s\S]*?Current active daily limit[\s\S]*?40 per day[\s\S]*?Proposed daily limit[\s\S]*?65 per day/,
  );

  const swapped = viewHtml(accepted[1], accepted[2].sources);
  assert.match(swapped, /Ambiguous source names/);
  assert.match(
    swapped,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>catalog-a<\/code>\)/,
  );
  assert.match(
    swapped,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>catalog-b<\/code>\)/,
  );
  assert.match(
    swapped,
    /<strong>Catalog B<\/strong> \(<code>catalog-a<\/code>\)/,
  );
  assert.match(
    swapped,
    /<strong>Catalog A<\/strong> \(<code>catalog-b<\/code>\)/,
  );

  const retired = viewHtml(accepted[3]);
  assert.doesNotMatch(retired, /catalog-a/);
  assert.match(retired, /Revision 23 has 1 active source/);
  assert.deepEqual(accepted[3].sources, [
    source("catalog-b", "Catalog A", { saveResults: true, dailyLimit: 65 }),
  ]);

  for (const list of accepted) {
    const html = viewHtml(list);
    const reorderedHtml = viewHtml({
      ...structuredClone(list),
      sources: [...list.sources].reverse(),
    });
    const sourceRows = (value) =>
      [...value.matchAll(/<li>([\s\S]*?)<\/li>/g)]
        .map((match) => match[1])
        .sort();
    assert.deepEqual(sourceRows(reorderedHtml), sourceRows(html));
  }
});
