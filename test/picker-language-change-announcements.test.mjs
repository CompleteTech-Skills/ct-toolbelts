import assert from "node:assert/strict";
import test from "node:test";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { beltView } from "../packages/picker/src/belt-view.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { describeScore } from "../packages/picker/src/score-warning.ts";
import { searchView } from "../packages/picker/src/search-view.ts";

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function textOf(node) {
  if (typeof node === "string") return node;
  return node.children.map(textOf).join("");
}

function assertLabelledResult(view, id, name, expectedScore) {
  const checkbox = findElements(
    view.body,
    (node) => node.tag === "input" && node.attrs.type === "checkbox",
  ).find((node) => node.attrs.value === id);
  assert.ok(checkbox, `checkbox exists for ${name}`);

  const label = findElements(
    view.body,
    (node) => node.tag === "label" && node.attrs.for === checkbox.attrs.id,
  )[0];
  assert.ok(label, `label points to the checkbox for ${name}`);
  assert.equal(textOf(label), `Select ${name}`);

  const update = renderUpdate(view);
  const nameOffset = update.main.indexOf(name);
  const scoreOffset = update.main.indexOf(expectedScore);
  assert.ok(nameOffset >= 0, `rendered text includes complete name ${name}`);
  assert.ok(scoreOffset > nameOffset, `score follows name ${name}`);
}

test("rendered picker announcements preserve mixed-direction names through selection and return", () => {
  const firstName = "مراجعة API (release 2) — Cafe\u0301";
  const secondName = "مراجعة API (release 12) — Café?!";
  const rows = [
    {
      id: "skill:first",
      kind: "skill",
      name: firstName,
      provider: "Example Org",
      sources: ["skills.sh"],
      trust: "verified",
      scores: [{ source: "skills.sh", label: "Installs", value: 2048 }],
    },
    {
      id: "skill:second",
      kind: "skill",
      name: secondName,
      provider: "Example Org",
      sources: ["skills.sh"],
      trust: "verified",
      scores: [{ source: "skills.sh", label: "Installs", value: 2049 }],
    },
  ];
  const search = searchView({
    state: "results",
    text: "audit",
    rows,
    skipped: [],
  });

  assertLabelledResult(search, "skill:first", firstName, "Installs 2048");
  assertLabelledResult(search, "skill:second", secondName, "Installs 2049");
  const searchUpdate = renderUpdate(search);
  assert.ok(
    searchUpdate.main.indexOf(firstName) <
      searchUpdate.main.indexOf(secondName),
  );
  assert.match(
    searchUpdate.announcement ?? "",
    /2 results, 0 skipped sources/i,
  );

  const warningScore = calculateLoadScore({
    items: [
      { kind: "skill", tokens: 3000, loaded: true },
      { kind: "skill", tokens: 3000, loaded: true },
    ],
    totalContext: 10000,
  });
  const warning = describeScore(warningScore, {
    estimate: false,
    personPresent: true,
  });
  const selected = beltView({
    requestId: "fixture-request",
    name: `${firstName} + ${secondName}`,
    items: [
      {
        id: "skill:first",
        kind: "skill",
        name: firstName,
        provider: "Example Org",
        trust: "verified",
        tokens: 3000,
      },
      {
        id: "skill:second",
        kind: "skill",
        name: secondName,
        provider: "Example Org",
        trust: "verified",
        tokens: 3000,
      },
    ],
    warning,
  });
  const selectedUpdate = renderUpdate(selected);
  for (const name of [firstName, secondName]) {
    assert.ok(
      selectedUpdate.main.includes(name),
      `selection preserves ${name}`,
    );
  }
  assert.ok(selectedUpdate.main.includes(warning.symbol));
  assert.ok(selectedUpdate.main.includes(warning.label));
  assert.ok(selectedUpdate.main.includes(warning.score));
  assert.ok(warning.message && selectedUpdate.main.includes(warning.message));
  assert.ok((selectedUpdate.announcement ?? "").includes(warning.label));
  assert.ok((selectedUpdate.announcement ?? "").includes(warning.score));
  assert.ok((selectedUpdate.announcement ?? "").includes(warning.message));
  assert.doesNotMatch(
    selectedUpdate.main,
    /#[0-9a-f]{6}\b|\b(?:red|green|yellow|amber)\b/i,
  );

  const returned = searchView({
    state: "results",
    text: "audit",
    rows,
    skipped: [],
  });
  assertLabelledResult(returned, "skill:first", firstName, "Installs 2048");
  assertLabelledResult(returned, "skill:second", secondName, "Installs 2049");

  const empty = searchView({
    state: "results",
    text: "no matching item",
    rows: [],
    skipped: [],
  });
  const emptyUpdate = renderUpdate(empty);
  assert.match(emptyUpdate.main, /No results/);
  assert.match(emptyUpdate.announcement ?? "", /0 results/);
});
