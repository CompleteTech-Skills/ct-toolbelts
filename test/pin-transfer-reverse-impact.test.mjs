import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import {
  previewPinTransferReverseImpact,
  renderPinTransferReverseImpact,
} from "../packages/picker/src/pin-transfer-reverse-impact.ts";

const sourceProject = resolve("/workspace/source");
const destinationProject = resolve("/workspace/destination");
const unrelatedProject = resolve("/workspace/unrelated");

function snapshot(pins) {
  return pins.map((pin) => ({ ...pin }));
}

test("reverse impact reports the affected agent and project pairs without altering inputs", async () => {
  const currentPins = [
    { belt: "moved", agent: "codex", project: destinationProject },
    { belt: "intervening", agent: "codex", project: destinationProject },
    { belt: "source-keep", agent: "codex", project: sourceProject },
    { belt: "unrelated", agent: "codex", project: unrelatedProject },
    { belt: "other-agent", agent: "pi", project: sourceProject },
  ];
  const before = snapshot(currentPins);

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "moved",
      sourceProject,
      destinationProject,
    },
    currentPins,
  });

  assert.equal(impact.destinationPinPresent, true);
  assert.equal(impact.sourcePinRestored, false);
  assert.equal(impact.everySessionPinPresent, false);
  assert.equal(impact.isNoOpTransfer, false);

  assert.equal(impact.destination.status, "loses-coverage");
  assert.equal(impact.destination.coveredByEverySession, false);
  assert.deepEqual(impact.destination.beforeBelts, ["moved", "intervening"]);
  assert.deepEqual(impact.destination.afterBelts, ["intervening"]);

  assert.equal(impact.source.status, "restores-coverage");
  assert.equal(impact.source.coveredByEverySession, false);
  assert.deepEqual(impact.source.beforeBelts, ["source-keep"]);
  assert.deepEqual(impact.source.afterBelts, ["source-keep", "moved"]);

  assert.deepEqual(
    impact.affectedPairs.map((pair) => ({
      agent: pair.agent,
      project: pair.project,
      role: pair.role,
      change: pair.change,
      belt: pair.belt,
    })),
    [
      {
        agent: "codex",
        project: destinationProject,
        role: "destination",
        change: "loses-belt",
        belt: "moved",
      },
      {
        agent: "codex",
        project: sourceProject,
        role: "source",
        change: "gains-belt",
        belt: "moved",
      },
    ],
  );
  assert.deepEqual(impact.unaffectedAgentPins, [
    { belt: "other-agent", agent: "pi", project: sourceProject },
  ]);
  assert.deepEqual(currentPins, before);

  const lines = renderPinTransferReverseImpact(impact);
  const text = lines.join("\n");
  assert.match(text, /codex/);
  assert.match(text, /moved/);
  assert.match(text, /destination/);
  assert.match(text, /source/);
  assert.match(text, /intervening edits/i);
  assert.match(text, /unchanged/i);
});

test("reciprocal transfer is recognized as already restored with no affected pairs", async () => {
  const currentPins = [
    { belt: "moved", agent: "codex", project: sourceProject },
    { belt: "kept", agent: "codex", project: destinationProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "moved",
      sourceProject,
      destinationProject,
    },
    currentPins,
  });

  assert.equal(impact.destinationPinPresent, false);
  assert.equal(impact.sourcePinRestored, true);
  assert.equal(impact.everySessionPinPresent, false);
  assert.equal(impact.destination.status, "already-absent");
  assert.equal(impact.source.status, "already-restored");
  assert.deepEqual(impact.affectedPairs, []);

  const text = renderPinTransferReverseImpact(impact).join("\n");
  assert.match(text, /already restored/i);
  assert.match(text, /No sessions would change/i);
});

test("overlapping every-session pin keeps both projects covered without changing sessions", async () => {
  const currentPins = [
    { belt: "shared", agent: "claude-code", project: null },
    { belt: "shared", agent: "claude-code", project: destinationProject },
    { belt: "extra", agent: "claude-code", project: sourceProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "claude-code",
      belt: "shared",
      sourceProject,
      destinationProject,
    },
    currentPins,
  });

  assert.equal(impact.destinationPinPresent, true);
  assert.equal(impact.sourcePinRestored, false);
  assert.equal(impact.everySessionPinPresent, true);

  assert.equal(impact.destination.status, "remains-via-every-session");
  assert.equal(impact.destination.coveredByEverySession, true);
  assert.deepEqual(impact.destination.beforeBelts, ["shared"]);
  assert.deepEqual(impact.destination.afterBelts, ["shared"]);

  assert.equal(impact.source.status, "covered-by-every-session");
  assert.equal(impact.source.coveredByEverySession, true);
  assert.deepEqual(impact.source.beforeBelts, ["shared", "extra"]);
  assert.deepEqual(impact.source.afterBelts, ["shared", "extra"]);

  assert.deepEqual(impact.affectedPairs, []);

  const text = renderPinTransferReverseImpact(impact).join("\n");
  assert.match(text, /every-session/i);
  assert.match(text, /No sessions would change/i);
});

test("already restored source distinguishes an overlapping every-session pin", async () => {
  const currentPins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "shared", agent: "codex", project: sourceProject },
    { belt: "shared", agent: "codex", project: destinationProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "shared",
      sourceProject,
      destinationProject,
    },
    currentPins,
  });

  assert.equal(impact.destinationPinPresent, true);
  assert.equal(impact.sourcePinRestored, true);
  assert.equal(impact.everySessionPinPresent, true);
  assert.equal(impact.destination.status, "remains-via-every-session");
  assert.equal(impact.source.status, "already-restored");
  assert.equal(impact.source.coveredByEverySession, true);
  assert.deepEqual(impact.affectedPairs, []);

  const text = renderPinTransferReverseImpact(impact).join("\n");
  assert.match(text, /already restored/i);
  assert.match(text, /every-session/i);
});

test("identical trailing project labels are disambiguated in rendered picker output", async () => {
  const sourceTwin = resolve("/workspace/team-a/app");
  const destinationTwin = resolve("/workspace/team-b/app");
  const currentPins = [
    { belt: "kit", agent: "antigravity", project: destinationTwin },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "antigravity",
      belt: "kit",
      sourceProject: sourceTwin,
      destinationProject: destinationTwin,
    },
    currentPins,
  });

  assert.notEqual(impact.source.projectLabel, impact.destination.projectLabel);
  assert.match(impact.source.projectLabel, /team-a/);
  assert.match(impact.destination.projectLabel, /team-b/);

  const text = renderPinTransferReverseImpact(impact).join("\n");
  assert.match(text, /team-a/);
  assert.match(text, /team-b/);
});

test("equivalent project path spellings are treated consistently", async () => {
  const sourceAlias = resolve(sourceProject, "nested", "..");
  const destinationAlias = resolve(destinationProject, ".");
  const currentPins = [
    { belt: "alias", agent: "codex", project: destinationProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "alias",
      sourceProject: sourceAlias,
      destinationProject: destinationAlias,
    },
    currentPins,
  });

  assert.equal(impact.destinationPinPresent, true);
  assert.equal(impact.sourcePinRestored, false);
  assert.equal(impact.destination.status, "loses-coverage");
  assert.equal(impact.source.status, "restores-coverage");
  assert.equal(impact.affectedPairs.length, 2);
});

test("same source and destination path is a no-op with no session changes", async () => {
  const currentPins = [
    { belt: "same", agent: "codex", project: sourceProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "same",
      sourceProject,
      destinationProject: resolve(sourceProject, "."),
    },
    currentPins,
  });

  assert.equal(impact.isNoOpTransfer, true);
  assert.equal(impact.destination.status, "no-op");
  assert.equal(impact.source.status, "no-op");
  assert.deepEqual(impact.affectedPairs, []);
});

test("other agents sharing the same belt and project are not affected", async () => {
  const currentPins = [
    { belt: "shared", agent: "codex", project: destinationProject },
    { belt: "shared", agent: "pi", project: destinationProject },
    { belt: "shared", agent: "pi", project: sourceProject },
  ];

  const impact = await previewPinTransferReverseImpact({
    transfer: {
      agent: "codex",
      belt: "shared",
      sourceProject,
      destinationProject,
    },
    currentPins,
  });

  assert.ok(impact.affectedPairs.every((pair) => pair.agent === "codex"));
  assert.equal(impact.unaffectedAgentPins.length, 2);
  assert.ok(impact.unaffectedAgentPins.every((pin) => pin.agent === "pi"));
});
