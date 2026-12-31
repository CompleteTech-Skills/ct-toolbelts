import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const snapshot = {
  loaded: [
    { id: "managed-tool", kind: "tool", name: "shared", tokens: 300 },
    { id: "managed-skill", kind: "skill", name: "inside", tokens: 200 },
  ],
  staying: [],
  warning: {
    score: "12.5",
    level: "good",
    label: "Good",
    symbol: "✓",
    message: "The load is small.",
    note: "Estimate.",
    confirm: "none",
  },
};

function section(view, heading) {
  const found = view.body.find((node) =>
    node.children?.some(
      (child) => child.tag === "h2" && child.children[0] === heading,
    ),
  );
  assert.ok(found, `Expected section: ${heading}`);
  return renderNodes([found]);
}

function formCount(view) {
  return renderNodes(view.body).match(/<form\b/g)?.length ?? 0;
}

function scoreFor(snapshotValue) {
  return calculateLoadScore({
    items: [...snapshotValue.loaded, ...snapshotValue.staying].map(
      ({ kind, tokens }) => ({ kind, tokens, loaded: true }),
    ),
    totalContext: 10_000,
  });
}

test("each refreshed report replaces the prior outside summary while usage stays constant", () => {
  const reports = [
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 80 },
        { kind: "tool", name: "outside-tool", tokens: 40 },
      ],
    },
    {
      supported: true,
      items: [
        { kind: "skill", name: "shared", tokens: 120 },
        { kind: "skill", name: "unknown-skill", tokens: null },
      ],
    },
    { supported: false, reason: "synthetic report unavailable" },
    { supported: true, items: [] },
  ];
  const expectedScore = scoreFor(snapshot);
  const expectedLoadedSection = section(
    loadedItemsWithOtherView(snapshot, reports[0], "Loaded items refreshed."),
    "Loaded items",
  );
  let previousAnnouncement = null;

  const views = reports.map((report) =>
    loadedItemsWithOtherView(snapshot, report, "Loaded items refreshed."),
  );

  assert.match(
    section(views[0], "Not loaded by Tool Belts"),
    /2 items: about 120 tokens \(estimate\)/,
  );
  assert.match(
    section(views[0], "Not loaded by Tool Belts"),
    /skill shared: about 80 tokens/,
  );
  assert.match(
    section(views[0], "Not loaded by Tool Belts"),
    /tool outside-tool: about 40 tokens/,
  );

  assert.match(
    section(views[1], "Not loaded by Tool Belts"),
    /2 items: about 120 tokens \(estimate\), plus 1 item of unknown size/,
  );
  assert.match(
    section(views[1], "Not loaded by Tool Belts"),
    /skill shared: about 120 tokens/,
  );
  assert.match(
    section(views[1], "Not loaded by Tool Belts"),
    /skill unknown-skill: Size not known/,
  );
  assert.doesNotMatch(
    section(views[1], "Not loaded by Tool Belts"),
    /outside-tool|about 40 tokens/,
  );

  assert.match(
    section(views[2], "Not loaded by Tool Belts"),
    /This agent does not report them: synthetic report unavailable/,
  );
  assert.doesNotMatch(
    section(views[2], "Not loaded by Tool Belts"),
    /shared:|unknown-skill|120 tokens/,
  );

  assert.match(section(views[3], "Not loaded by Tool Belts"), /None reported/);
  assert.doesNotMatch(
    section(views[3], "Not loaded by Tool Belts"),
    /synthetic report unavailable|shared:|unknown-skill|120 tokens/,
  );

  for (const view of views) {
    assert.equal(view.announcement, "Loaded items refreshed.");
    assert.equal(
      previousAnnouncement === null ||
        view.announcement === previousAnnouncement,
      true,
    );
    previousAnnouncement = view.announcement;
    assert.deepEqual(scoreFor(snapshot), expectedScore);
    assert.equal(section(view, "Loaded items"), expectedLoadedSection);
    assert.equal(section(view, "Loaded items").match(/Unload /g)?.length, 2);
    assert.equal(formCount(view), 2);
    assert.match(section(view, "Loaded items"), /tool: shared/);
    assert.match(section(view, "Loaded items"), /skill: inside/);
    assert.doesNotMatch(
      section(view, "Not loaded by Tool Belts"),
      /<form\b|<button\b|Unload /,
    );
  }

  for (const view of views) {
    assert.match(renderNodes(view.body), /Good<\/strong> 12\.5/);
  }
});
