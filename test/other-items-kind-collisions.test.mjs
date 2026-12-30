import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { loadedItemsWithOtherView } from "../packages/picker/src/other-usage-summary.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function findOtherSection(view) {
  return view.body.find(
    (node) =>
      node.tag === "section" &&
      node.children.some(
        (child) =>
          child.tag === "h2" &&
          textContent(child) === "Not loaded by Tool Belts",
      ),
  );
}

function collectTags(node, tags = []) {
  if (typeof node === "string") return tags;
  tags.push(node.tag.toLowerCase());
  for (const child of node.children) collectTags(child, tags);
  return tags;
}

function makeSnapshot(managedKind) {
  const managed = {
    id: "managed-collision",
    kind: managedKind,
    name: "shared",
    tokens: 400,
  };
  return {
    loaded: [managed],
    staying: [],
    warning: {
      score: "4",
      level: "good",
      label: "Good",
      symbol: "✓",
      message: "The load is small.",
      note: "Estimate.",
      confirm: "none",
    },
  };
}

function managedScore(snapshot) {
  return calculateLoadScore({
    items: [...snapshot.loaded, ...snapshot.staying].map(
      ({ kind, tokens }) => ({
        kind,
        tokens,
        loaded: true,
      }),
    ),
    totalContext: 10_000,
  });
}

test("filters pre-existing items by kind and name without changing the managed score", () => {
  const otherKind = (kind) => (kind === "skill" ? "tool" : "skill");

  for (const managedKind of ["skill", "tool"]) {
    const snapshot = makeSnapshot(managedKind);
    const report = {
      supported: true,
      items: [
        { kind: managedKind, name: "shared", tokens: 900 },
        { kind: otherKind(managedKind), name: "shared", tokens: 120 },
        { kind: "tool", name: "known-zero", tokens: 0 },
        { kind: "skill", name: "unknown-size", tokens: null },
      ],
    };
    const scoreBefore = managedScore(snapshot);
    const view = loadedItemsWithOtherView(snapshot, report);
    const scoreAfter = managedScore(snapshot);
    const section = findOtherSection(view);

    assert.deepEqual(
      scoreAfter,
      scoreBefore,
      `score changed for managed ${managedKind}`,
    );
    assert.ok(section);

    const html = renderNodes([section]);
    const expectedOtherKind = otherKind(managedKind);
    assert.match(
      html,
      /3 items: about 120 tokens \(estimate\), plus 1 item of unknown size/,
    );
    assert.match(
      html,
      new RegExp(
        `<li>${expectedOtherKind} shared: about 120 tokens \\(estimate\\)<\\/li>`,
      ),
    );
    assert.match(
      html,
      /<li>tool known-zero: about 0 tokens \(estimate\)<\/li>/,
    );
    assert.match(html, /<li>skill unknown-size: Size not known<\/li>/);
    assert.doesNotMatch(html, new RegExp(`<li>${managedKind} shared:`));
    assert.deepEqual(
      collectTags(section).filter((tag) =>
        ["button", "form", "input", "select", "a"].includes(tag),
      ),
      [],
    );
  }
});

test("unsupported context reports remain visible without changing the managed score", () => {
  const snapshot = makeSnapshot("skill");
  const scoreBefore = managedScore(snapshot);
  const view = loadedItemsWithOtherView(snapshot, {
    supported: false,
    reason: "synthetic agent report unavailable",
  });
  const scoreAfter = managedScore(snapshot);
  const section = findOtherSection(view);

  assert.deepEqual(scoreAfter, scoreBefore);
  assert.ok(section);
  const html = renderNodes([section]);
  assert.match(
    html,
    /This agent does not report them: synthetic agent report unavailable/,
  );
  assert.deepEqual(
    collectTags(section).filter((tag) =>
      ["button", "form", "input", "select", "a"].includes(tag),
    ),
    [],
  );
});
