import assert from "node:assert/strict";
import test from "node:test";
import { buildSourceReviewRenameContinuity } from "../packages/picker/src/source-review-rename-continuity.ts";

const entry = (id, name, baseUrl = `https://${id}.example`) => ({
  id,
  name,
  connector: "skillsmp",
  baseUrl,
  enabled: true,
  saveResults: false,
});

const state = (revision, sources, waiting = []) => ({
  list: { format: 1, revision, sources },
  waiting,
});

test("accumulates long rename episodes and preserves snapshot semantics", () => {
  const states = [
    state(1, [entry("focus", "Shared"), entry("peer", "Shared")]),
  ];
  let revision = 1;

  for (let rename = 1; rename <= 80; rename += 1) {
    const nextName = `Name ${rename}`;
    revision += 1;
    states.push(
      state(
        revision,
        [
          entry("focus", `Name ${rename - 1 || "start"}`),
          entry("peer", "Shared"),
        ],
        [entry("focus", nextName, `https://proposal-${rename}.example`)],
      ),
    );
    revision += 1;
    const accepted = state(revision, [
      entry("focus", nextName),
      entry("peer", "Shared"),
    ]);
    states.push(accepted);
    revision += 1;
    states.push(
      state(revision, [entry("focus", nextName), entry("peer", "Shared")]),
    );
  }

  revision += 1;
  states.push(state(revision, [entry("peer", "Shared")]));
  revision += 1;
  states.push(
    state(revision, [entry("focus", "Restored"), entry("peer", "Shared")]),
  );

  const segments = buildSourceReviewRenameContinuity({ states });
  const saved = structuredClone(segments);
  assert.deepEqual(segments, buildSourceReviewRenameContinuity({ states }));
  assert.deepEqual(segments, saved);

  const focusSegments = segments.filter(
    (segment) => segment.sourceId === "focus",
  );
  assert.equal(focusSegments.length, 2);
  assert.equal(focusSegments[0].firstRevision, 1);
  assert.equal(focusSegments[0].lastRevision, revision - 2);
  assert.equal(focusSegments[1].firstRevision, revision);
  assert.equal(focusSegments[1].lastRevision, revision);
  assert.equal(focusSegments[0].observations.length, 161);
  assert.deepEqual(
    focusSegments[0].observations
      .slice(0, 4)
      .map((item) => [item.effectiveName, item.waitingName]),
    [
      ["Shared", null],
      ["Name start", "Name 1"],
      ["Name 1", null],
      ["Name 1", "Name 2"],
    ],
  );

  const peer = segments.find((segment) => segment.sourceId === "peer");
  assert.ok(peer);
  assert.equal(peer.observations.length, 1);
  assert.equal(peer.lastRevision, revision);
  assert.equal(peer.observations[0].effectiveName, "Shared");
});
