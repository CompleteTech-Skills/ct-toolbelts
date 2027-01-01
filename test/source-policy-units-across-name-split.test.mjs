import assert from "node:assert/strict";
import test from "node:test";
import {
  BUILT_IN_SOURCES,
  loadSources,
} from "../packages/connectors/src/source-list.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";
import { compareSourceReviewPolicyUnits } from "../packages/picker/src/source-review-policy-units.ts";

const sourceById = (sources, id) => {
  const source = sources.find((entry) => entry.id === id);
  assert.ok(source, `expected source ${id}`);
  return source;
};

function update(list, revision, patches) {
  return {
    ...structuredClone(list),
    revision,
    sources: list.sources.map((source) => ({
      ...source,
      ...patches[source.id],
    })),
  };
}

function memoryStore(initial) {
  let saved = JSON.stringify(initial);
  return {
    readSaved: async () => saved,
    save: async (text) => {
      saved = text;
    },
  };
}

function collisionHtml(list) {
  return renderNodes(
    sourceReviewNameCollisionsView({
      state: { list: structuredClone(list), waiting: [] },
      notices: [],
    }).body,
  );
}

test("source policy units remain bound to connector IDs through name collision, rejection, and split", async () => {
  const initial = structuredClone(BUILT_IN_SOURCES);
  initial.revision = 40;
  initial.sources = initial.sources.filter((source) =>
    ["skillsmp", "skills.sh"].includes(source.id),
  );
  sourceById(initial.sources, "skillsmp").name = "Skills Marketplace";
  sourceById(initial.sources, "skills.sh").name = "Skills Search";
  sourceById(initial.sources, "skillsmp").dailyLimit = 30;
  sourceById(initial.sources, "skills.sh").dailyLimit = 70;

  const collision = update(initial, 41, {
    skillsmp: { name: "Shared Catalog", dailyLimit: 45 },
    "skills.sh": { name: "Shared Catalog" },
  });
  const damaged = update(collision, 42, {
    skillsmp: { dailyLimit: 0 },
  });
  const split = update(collision, 42, {
    "skills.sh": { name: "Skills Search Revised" },
  });

  const store = memoryStore({ list: initial, waiting: [] });
  const accepted = [initial];
  const loadLocal = async (payload) =>
    loadSources({
      readSaved: store.readSaved,
      save: store.save,
      fetchText: async () => JSON.stringify(payload),
    });

  const collided = await loadLocal(collision);
  assert.equal(collided.state.list.revision, 41);
  assert.deepEqual(collided.state.waiting, []);
  accepted.push(structuredClone(collided.state.list));

  const collisionView = collisionHtml(collided.state.list);
  assert.match(collisionView, /Ambiguous source names/);
  assert.match(
    collisionView,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>skillsmp<\/code>\)[\s\S]*?<dt>Connector<\/dt><dd><code>skillsmp<\/code>/,
  );
  assert.match(
    collisionView,
    /<strong>Shared Catalog<\/strong> — Current source \(<code>skills\.sh<\/code>\)[\s\S]*?<dt>Connector<\/dt><dd><code>skills\.sh<\/code>/,
  );
  assert.match(collisionView, /skillsmp/);
  assert.match(collisionView, /skills\.sh/);

  const duringCollision = compareSourceReviewPolicyUnits(accepted);
  assert.deepEqual(duringCollision.policyTransitions, [
    {
      fromRevision: 40,
      revision: 41,
      sourceId: "skillsmp",
      dailyLimit: {
        from: { kind: "value", value: 30 },
        to: { kind: "value", value: 45 },
      },
    },
  ]);
  assert.deepEqual(duringCollision.introduced, []);
  assert.deepEqual(duringCollision.removed, []);
  assert.deepEqual(duringCollision.gaps, []);
  assert.equal(
    sourceById(accepted[1].sources, "skillsmp").connector,
    "skillsmp",
  );
  assert.equal(
    sourceById(accepted[1].sources, "skills.sh").connector,
    "skills.sh",
  );
  assert.equal(sourceById(accepted[1].sources, "skills.sh").dailyLimit, 70);

  const rejected = await loadLocal(damaged);
  assert.equal(rejected.state.list.revision, 41);
  assert.deepEqual(rejected.state, collided.state);
  assert.deepEqual(
    rejected.notices.map(({ kind }) => kind),
    ["update-failed"],
  );
  assert.deepEqual(compareSourceReviewPolicyUnits(accepted), duringCollision);

  const resolved = await loadLocal(split);
  assert.equal(resolved.state.list.revision, 42);
  accepted.push(structuredClone(resolved.state.list));
  const splitView = collisionHtml(resolved.state.list);
  assert.doesNotMatch(splitView, /Ambiguous source names/);
  assert.equal(
    sourceById(resolved.state.list.sources, "skillsmp").name,
    "Shared Catalog",
  );
  assert.equal(
    sourceById(resolved.state.list.sources, "skills.sh").name,
    "Skills Search Revised",
  );

  const afterSplit = compareSourceReviewPolicyUnits(accepted);
  assert.deepEqual(afterSplit, duringCollision);
  assert.deepEqual(
    accepted.map(({ revision }) => revision),
    [40, 41, 42],
  );
  assert.deepEqual(
    accepted
      .slice(1)
      .map((list) =>
        Object.fromEntries(
          list.sources.map((source) => [source.id, source.connector]),
        ),
      ),
    [
      { skillsmp: "skillsmp", "skills.sh": "skills.sh" },
      { skillsmp: "skillsmp", "skills.sh": "skills.sh" },
    ],
  );
});
