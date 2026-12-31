import test from "node:test";
import assert from "node:assert/strict";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  BELT_CORRECTION_ALL_ACTION,
  BELT_CORRECTION_BACK_ACTION,
  BELT_CORRECTION_NEXT_ACTION,
  BELT_CORRECTION_PREVIOUS_ACTION,
  BELT_CORRECTION_SELECT_ACTION,
  createBeltCorrectionNextLocation,
} from "../packages/picker/src/belt-correction-next-location.ts";

const VALID_COMMIT = "0123456789abcdef0123456789abcdef01234567";
const VALID_FINGERPRINT = `sha256:${"a".repeat(64)}`;

function assertFaithfulToReadBelt(text, mode, state) {
  const expected = readBelt(text, mode);
  assert.equal(state.ok, expected.ok);
  assert.equal(Object.hasOwn(state, "belt"), false);
  if (expected.ok) {
    assert.equal(state.status, "valid");
    assert.equal(state.current, null);
    assert.deepEqual(state.problems, []);
    return;
  }
  assert.equal(state.problems.length, expected.problems.length);
  const expectedSigs = expected.problems
    .map((p) => JSON.stringify([p.line, p.field, p.message, p.fix]))
    .sort();
  const actualSigs = state.problems
    .map((p) => JSON.stringify([p.line, p.field, p.message, p.fix]))
    .sort();
  assert.deepEqual(actualSigs, expectedSigs);
}

test("preserves reader place and returns current field and fix when comments shift lines", () => {
  const before = [
    "format_version: 1",
    "name: comment-shift",
    "version: not-semver",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    "    commit: short",
  ].join("\n");

  const after = [
    "# header comment",
    "format_version: 1",
    "# another comment",
    "name: comment-shift",
    "version: not-semver",
    "items:",
    "  # comment before item",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    "    commit: short",
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });
  const initial = nav.state();
  assertFaithfulToReadBelt(before, "portable", initial);
  assert.equal(initial.status, "initial");
  assert.equal(initial.current?.field, "items[0].commit");
  assert.equal(initial.current?.line, 9);

  const moved = nav.update(after);
  assertFaithfulToReadBelt(after, "portable", moved);
  assert.equal(moved.status, "moved");
  assert.equal(moved.current?.field, "items[0].commit");
  assert.equal(moved.current?.line, 12);
  assert.match(moved.current?.fix ?? "", /40 or 64 lowercase hexadecimal/);
  assert.match(moved.explanation, /line 9.*line 12/);

  const html = renderPage(nav.view());
  assert.match(html, /items\[0\]\.commit/);
  assert.match(html, /line 12/);
  assert.match(html, /40 or 64 lowercase hexadecimal/);
});

test("advances to the next remaining error on a shared line and wraps when the last one is fixed", () => {
  const lineWithFourErrors =
    'items: [{kind: tool, server: "alpha-tools", package: "npm:@example-org/alpha@1.0.0", tools: [{name: "bad tool 1", fingerprint: "short"}, {name: "bad tool 2", fingerprint: "also-bad"}]}]';
  const initialText = [
    "format_version: 1",
    "name: multi-tool-flow",
    "version: 1.0.0",
    lineWithFourErrors,
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(initialText, "portable");
  const start = nav.state();
  assertFaithfulToReadBelt(initialText, "portable", start);
  assert.equal(start.current?.line, 4);
  assert.equal(start.current?.field, "items[0].tools[0].name");
  assert.equal(typeof start.current?.column, "number");

  // Fix the first error on line 4; focus should move to the next column error on line 4.
  const fixedFirst = initialText.replace('"bad tool 1"', '"good_tool_1"');
  const afterFirst = nav.update(fixedFirst);
  assertFaithfulToReadBelt(fixedFirst, "portable", afterFirst);
  assert.equal(afterFirst.status, "next");
  assert.equal(afterFirst.current?.line, 4);
  assert.equal(afterFirst.current?.field, "items[0].tools[0].fingerprint");
  assert.equal(typeof afterFirst.current?.column, "number");
  assert.ok((afterFirst.current?.column ?? 0) > (start.current?.column ?? 0));
  assert.match(afterFirst.explanation, /disappeared.*next remaining problem/i);

  // Jump to the last error on line 4, then fix it; focus should wrap to the first remaining error.
  nav.handle({ action: [BELT_CORRECTION_NEXT_ACTION] });
  nav.handle({ action: [BELT_CORRECTION_NEXT_ACTION] });
  assert.equal(nav.state().current?.field, "items[0].tools[1].fingerprint");

  const fixedLast = fixedFirst.replace('"also-bad"', `"${VALID_FINGERPRINT}"`);
  const afterLast = nav.update(fixedLast);
  assertFaithfulToReadBelt(fixedLast, "portable", afterLast);
  assert.equal(afterLast.status, "next");
  assert.equal(afterLast.current?.line, 4);
  assert.equal(afterLast.current?.field, "items[0].tools[0].fingerprint");
  assert.match(
    afterLast.explanation,
    /Wrapped to the first remaining problem/i,
  );
});

test("advances through same-line missing fields without diagnostic columns", () => {
  const before = [
    "format_version: 1",
    "name: same-line-missing-fields",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: s1",
    "  - kind: skill",
    "    name: s2",
    "    repo: github.com/example-org/skills",
    "    path: skills/s2",
    "    commit: short",
  ].join("\n");
  const after = before.replace(
    "    name: s1",
    "    name: s1\n    repo: github.com/example-org/skills",
  );
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].repo",
  });

  const state = nav.update(after);

  assertFaithfulToReadBelt(after, "portable", state);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[0].path");
  assert.equal(state.current?.line, 5);
  assert.equal(state.current?.column, undefined);
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("tracks a uniquely identifiable broken item when items are reordered", () => {
  const before = [
    "format_version: 1",
    "name: reorder-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: broken-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/broken-skill",
    "    commit: short",
    "  - kind: skill",
    "    name: healthy-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/healthy-skill",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");

  const after = [
    "format_version: 1",
    "name: reorder-belt",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: healthy-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/healthy-skill",
    `    commit: ${VALID_COMMIT}`,
    "  - kind: skill",
    "    name: broken-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/broken-skill",
    "    commit: short",
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });
  const start = nav.state();
  assertFaithfulToReadBelt(before, "portable", start);
  assert.equal(start.current?.field, "items[0].commit");
  assert.equal(start.current?.line, 9);

  const moved = nav.update(after);
  assertFaithfulToReadBelt(after, "portable", moved);
  assert.equal(moved.status, "moved");
  assert.equal(moved.current?.field, "items[1].commit");
  assert.equal(moved.current?.line, 14);
  assert.match(moved.current?.fix ?? "", /40 or 64 lowercase hexadecimal/);
  assert.match(moved.explanation, /items\[0\]\.commit.*items\[1\]\.commit/);
});

test("follows the item identity when same-length invalid items swap", () => {
  const item = (name) => [
    "  - kind: skill",
    `    name: ${name}`,
    "    repo: github.com/example-org/skills",
    `    path: skills/${name}`,
    "    commit: short",
  ];
  const before = [
    "format_version: 1",
    "name: same-length-swap",
    "version: 1.0.0",
    "items:",
    ...item("alpha"),
    ...item("bravo"),
  ].join("\n");
  const after = [
    "format_version: 1",
    "name: same-length-swap",
    "version: 1.0.0",
    "items:",
    ...item("bravo"),
    ...item("alpha"),
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });
  const moved = nav.update(after);
  assert.equal(moved.status, "moved");
  assert.equal(moved.current?.field, "items[1].commit");
  assert.equal(moved.current?.line, 14);
  assert.match(moved.explanation, /items\[0\]\.commit.*items\[1\]\.commit/);
});

test("keeps a focused diagnostic after a sibling field is fixed", () => {
  const before = [
    "format_version: 1",
    "name: sibling-edit",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: alpha",
    "    repo: github.com/Bad/Repo",
    "    path: skills/alpha",
    "    commit: short",
    "  - kind: skill",
    "    name: bravo",
    "    repo: github.com/example-org/skills",
    "    path: skills/bravo",
    "    commit: also-short",
  ].join("\n");
  const after = before.replace(
    "github.com/Bad/Repo",
    "github.com/example-org/skills",
  );
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });

  const state = nav.update(after);

  assert.equal(state.status, "unchanged");
  assert.equal(state.current?.field, "items[0].commit");
  assert.equal(state.current?.line, 9);
  assert.doesNotMatch(state.explanation, /disappeared/);
});

test("follows an addressless tool server identity when identical items swap", () => {
  const item = (server) => [
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    "      - name: bad tool",
    "        fingerprint: short",
  ];
  const before = [
    "format_version: 1",
    "name: local-tool-swap",
    "version: 1.0.0",
    "items:",
    ...item("alpha-local"),
    ...item("bravo-local"),
  ].join("\n");
  const after = [
    "format_version: 1",
    "name: local-tool-swap",
    "version: 1.0.0",
    "items:",
    ...item("bravo-local"),
    ...item("alpha-local"),
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(before, "local", {
    initialField: "items[0].tools[0].name",
  });
  const moved = nav.update(after);

  assert.equal(moved.status, "moved");
  assert.equal(moved.current?.field, "items[1].tools[0].name");
  assert.equal(moved.current?.line, 13);
  assert.match(
    moved.explanation,
    /items\[0\]\.tools\[0\]\.name.*items\[1\]\.tools\[0\]\.name/,
  );
});

test("keeps focus when the invalid item's identity field is renamed", () => {
  const before = [
    "format_version: 1",
    "name: rename-focused-item",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: alpha",
    "    repo: github.com/example-org/skills",
    "    path: skills/alpha",
    "    commit: short",
    "  - kind: skill",
    "    name: bravo",
    "    repo: github.com/example-org/skills",
    "    path: skills/bravo",
    "    commit: also-short",
  ].join("\n");
  const after = before.replace("name: alpha", "name: alpha-tools");
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });

  const state = nav.update(after);

  assert.equal(state.status, "unchanged");
  assert.equal(state.current?.field, "items[0].commit");
  assert.equal(state.current?.line, 9);
  assert.doesNotMatch(state.explanation, /disappeared/);
});

test("follows a same-name skill by its full item context when duplicate identities swap", () => {
  const item = (path, commit) => [
    "  - kind: skill",
    "    name: same-name",
    "    repo: github.com/example-org/skills",
    `    path: ${path}`,
    `    commit: ${commit}`,
  ];
  const before = [
    "format_version: 1",
    "name: duplicate-identity-swap",
    "version: 1.0.0",
    "items:",
    ...item("skills/alpha", "short"),
    ...item("skills/bravo", "also-short"),
  ].join("\n");
  const after = [
    "format_version: 1",
    "name: duplicate-identity-swap",
    "version: 1.0.0",
    "items:",
    ...item("skills/bravo", "also-short"),
    ...item("skills/alpha", "short"),
  ].join("\n");
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });

  const moved = nav.update(after);

  assert.equal(moved.status, "moved");
  assert.equal(moved.current?.field, "items[1].commit");
  assert.equal(moved.current?.line, 14);
});

test("chooses the next surviving problem by its previous source order after line shifts", () => {
  const before = [
    "format_version: 1",
    "name: not a valid name",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    "    # comment 1",
    "    # comment 2",
    "    # comment 3",
    "    # comment 4",
    "    # comment 5",
    "    # comment 6",
    "    # comment 7",
    "    # comment 8",
    "    commit: short",
  ].join("\n");
  const beforeWithVersionError = before.replace(
    "version: 1.0.0",
    "version: bad-version",
  );
  const after = beforeWithVersionError
    .replace("version: bad-version", "version: 1.0.0")
    .replace(/    # comment [1-8]\n/g, "");
  const nav = createBeltCorrectionNextLocation(
    beforeWithVersionError,
    "portable",
    { initialField: "version" },
  );

  const state = nav.update(after);

  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[0].commit");
  assert.equal(state.current?.line, 9);
  assert.match(state.explanation, /next remaining problem in source order/);
});

function skillList(...items) {
  return [
    "format_version: 1",
    "name: shifted-items",
    "version: 1.0.0",
    "items:",
    ...items.flatMap(([name, commit = "short", path = name]) => [
      "  - kind: skill",
      `    name: ${name}`,
      "    repo: github.com/example-org/skills",
      `    path: skills/${path}`,
      `    commit: ${commit}`,
    ]),
  ].join("\n");
}

test("advances to the next invalid commit when an earlier skill is removed during the fix", () => {
  const before = skillList(
    ["alpha"],
    ["valid-one", VALID_COMMIT],
    ["bravo"],
    ["charlie"],
  );
  const after = skillList(["alpha"], ["bravo", VALID_COMMIT], ["charlie"]);
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[2].commit",
  });
  assert.equal(nav.state().current?.line, 19);

  const state = nav.update(after);
  assertFaithfulToReadBelt(after, "portable", state);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[2].commit");
  assert.equal(state.current?.line, 19);
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("advances within a renumbered skill after its missing name is filled in", () => {
  const before = skillList(
    ["alpha"],
    ["valid-one", VALID_COMMIT],
    ["bravo"],
  ).replace("    name: bravo\n", "");
  const after = skillList(["alpha"], ["bravo"]);
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[2].name",
  });
  assert.equal(nav.state().current?.field, "items[2].name");
  const state = nav.update(after);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[1].commit");
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("skips a new error at the old index of the next invalid skill", () => {
  const before = skillList(["alpha"], ["bravo"], ["charlie"]);
  const after = skillList(
    ["alpha"],
    ["bravo", VALID_COMMIT],
    ["new-skill"],
    ["charlie", "short", "changed"],
  );
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[1].commit",
  });

  const state = nav.update(after);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[3].commit");
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("offers both candidates when the next skill becomes indistinguishable after an edit", () => {
  const before = skillList(
    ["alpha"],
    ["valid-one", VALID_COMMIT],
    ["bravo"],
    ["charlie"],
  );
  const after = skillList(
    ["alpha"],
    ["bravo", VALID_COMMIT],
    ["charlie"],
    ["charlie"],
  );
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[2].commit",
  });
  const state = nav.update(after);
  assert.equal(state.status, "ambiguous");
  assert.equal(state.current, null);
  assert.deepEqual(
    state.candidates.map((p) => p.field),
    ["items[2].commit", "items[3].commit"],
  );
  assert.match(state.explanation, /next remaining problem/);
});

test("keeps focus when the skill moves and its path changes in the same edit", () => {
  const before = skillList(
    ["alpha"],
    ["valid-one", VALID_COMMIT],
    ["bravo"],
    ["charlie"],
  );
  const after = skillList(
    ["alpha"],
    ["bravo", "short", "changed"],
    ["charlie"],
  );
  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[2].commit",
  });

  const state = nav.update(after);
  assert.equal(state.status, "moved");
  assert.equal(state.current?.field, "items[1].commit");
});

test("advances to the next tool on the same server when an earlier tool is removed", () => {
  const tools = (entries) =>
    JSON.stringify({
      format_version: 1,
      name: "shifted-tools",
      version: "1.0.0",
      items: [
        {
          kind: "tool",
          server: "local-tools",
          tools: entries.map(([name, fingerprint = "short"]) => ({
            name,
            fingerprint,
          })),
        },
      ],
    });
  const before = tools([
    ["alpha"],
    ["valid_one", VALID_FINGERPRINT],
    ["bravo"],
    ["charlie"],
  ]);
  const after = tools([["alpha"], ["bravo", VALID_FINGERPRINT], ["charlie"]]);
  const nav = createBeltCorrectionNextLocation(before, "local", {
    initialField: "items[0].tools[2].fingerprint",
  });

  const state = nav.update(after);
  assertFaithfulToReadBelt(after, "local", state);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[0].tools[2].fingerprint");
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("tracks the next invalid task by value when the list shrinks during a fix", () => {
  const before =
    skillList(["alpha", VALID_COMMIT]) + "\ntasks: [1, good, 2, 3]";
  const after = before.replace("[1, good, 2, 3]", "[1, fixed, 3]");
  const nav = createBeltCorrectionNextLocation(before, "local", {
    initialField: "tasks[2]",
  });
  const state = nav.update(after);
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "tasks[2]");
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("deleting a focused local server advances to the server that took its place", () => {
  const belt = (servers) =>
    JSON.stringify({
      format_version: 1,
      name: "shifted-servers",
      version: "1.0.0",
      items: servers.map((server) => ({
        kind: "tool",
        server,
        tools: [{ name: "check", fingerprint: "short" }],
      })),
    });
  const nav = createBeltCorrectionNextLocation(
    belt(["alpha", "bravo", "charlie"]),
    "local",
    {
      initialField: "items[1].tools[0].fingerprint",
    },
  );
  const state = nav.update(belt(["alpha", "charlie"]));
  assert.equal(state.status, "next");
  assert.equal(state.current?.field, "items[1].tools[0].fingerprint");
  assert.match(state.explanation, /next remaining problem in source order/);
});

test("shows candidates instead of guessing when reordered items are indistinguishable", () => {
  const duplicateSkill = [
    "  - kind: skill",
    "    name: same-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/same-skill",
    "    commit: short",
  ];
  const healthySkill = [
    "  - kind: skill",
    "    name: healthy-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/healthy-skill",
    `    commit: ${VALID_COMMIT}`,
  ];

  const before = [
    "format_version: 1",
    "name: ambiguous-reorder",
    "version: 1.0.0",
    "items:",
    ...duplicateSkill,
    ...duplicateSkill,
  ].join("\n");

  const after = [
    "format_version: 1",
    "name: ambiguous-reorder",
    "version: 1.0.0",
    "items:",
    ...healthySkill,
    ...duplicateSkill,
    ...duplicateSkill,
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(before, "portable", {
    initialField: "items[0].commit",
  });
  const start = nav.state();
  assertFaithfulToReadBelt(before, "portable", start);
  assert.equal(start.current?.field, "items[0].commit");

  const ambiguous = nav.update(after);
  assertFaithfulToReadBelt(after, "portable", ambiguous);
  assert.equal(ambiguous.status, "ambiguous");
  assert.equal(ambiguous.current, null);
  assert.equal(ambiguous.candidates.length, 2);
  assert.deepEqual(
    ambiguous.candidates.map((c) => c.field),
    ["items[1].commit", "items[2].commit"],
  );
  assert.match(ambiguous.explanation, /indistinguishable/i);

  const html = renderPage(nav.view());
  assert.match(html, /Choose matching problem/);
  assert.match(html, /Use this candidate/);
  assert.match(html, /items\[1\]\.commit/);
  assert.match(html, /items\[2\]\.commit/);

  nav.handle({ action: [BELT_CORRECTION_ALL_ACTION] });
  const allHtml = renderPage(nav.view());
  assert.match(allHtml, /Back to correction/);
  nav.handle({ action: [BELT_CORRECTION_BACK_ACTION] });
  assert.equal(nav.state().status, "ambiguous");
  assert.equal(nav.state().candidates.length, 2);
  assert.match(renderPage(nav.view()), /Choose matching problem/);

  const stillAmbiguous = nav.update(`# unrelated edit\n${after}`);
  assert.equal(stillAmbiguous.status, "ambiguous");
  assert.equal(stillAmbiguous.current, null);
  assert.deepEqual(
    stillAmbiguous.candidates.map((candidate) => candidate.field),
    ["items[1].commit", "items[2].commit"],
  );

  const siblingEditedLines = after.split("\n");
  const secondPathIndex = siblingEditedLines.lastIndexOf(
    "    path: skills/same-skill",
  );
  siblingEditedLines[secondPathIndex] = "    path: skills/other-skill";
  const siblingEdited = nav.update(siblingEditedLines.join("\n"));
  assert.equal(siblingEdited.status, "ambiguous");
  assert.equal(siblingEdited.candidates.length, 2);
  assert.deepEqual(
    siblingEdited.candidates.map((candidate) => candidate.field),
    ["items[1].commit", "items[2].commit"],
  );

  const shiftedText = after.replace(
    "items:\n",
    `items:\n${healthySkill.join("\n")}\n`,
  );
  const shifted = nav.update(shiftedText);
  assert.equal(shifted.status, "ambiguous");
  assert.deepEqual(
    shifted.candidates.map((candidate) => candidate.field),
    ["items[2].commit", "items[3].commit"],
  );

  const selected = nav.handle({
    action: [BELT_CORRECTION_SELECT_ACTION],
    index: ["1"],
  });
  assert.equal(selected.status, "moved");
  assert.equal(selected.current?.field, "items[3].commit");
  assert.deepEqual(selected.candidates, []);
});

test("handles switching to a document-wide parse error and finally reaching valid input", () => {
  const brokenField = [
    "format_version: 1",
    "name: full-journey",
    "version: not-semver",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
  ].join("\n");

  const parseError = [
    "\tformat_version: 1",
    "name: full-journey",
    "version: 1.0.0",
  ].join("\n");

  const validBelt = [
    "format_version: 1",
    "name: full-journey",
    "version: 1.0.0",
    "items:",
    "  - kind: skill",
    "    name: site-check",
    "    repo: github.com/example-org/skills",
    "    path: skills/site-check",
    `    commit: ${VALID_COMMIT}`,
    "",
  ].join("\n");

  const nav = createBeltCorrectionNextLocation(brokenField, "portable");
  assertFaithfulToReadBelt(brokenField, "portable", nav.state());
  assert.equal(nav.state().current?.field, "version");

  const docError = nav.update(parseError);
  assertFaithfulToReadBelt(parseError, "portable", docError);
  assert.equal(docError.status, "next");
  assert.equal(docError.documentWide, true);
  assert.equal(docError.current?.field, "$");
  assert.match(docError.explanation, /document-wide parse error/i);

  const valid = nav.update(validBelt);
  assertFaithfulToReadBelt(validBelt, "portable", valid);
  assert.equal(valid.status, "valid");
  assert.equal(valid.ok, true);
  assert.equal(valid.current, null);
  assert.equal(nav.lineNavigation(), null);
  assert.match(valid.explanation, /resolved/i);

  const html = renderPage(nav.view());
  assert.match(html, /Belt is valid/);
  assert.match(html, /No items were downloaded, saved, approved, or loaded/);
});

test("supports CRLF input and line navigation controls without mutating source text", () => {
  const crlf = [
    "format_version: 1",
    "name: crlf-belt",
    "version: bad-version",
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/skills",
    "    path: skills/sample-skill",
    "    commit: short",
  ].join("\r\n");

  const nav = createBeltCorrectionNextLocation(crlf, "portable");
  assertFaithfulToReadBelt(crlf, "portable", nav.state());
  assert.equal(nav.state().current?.field, "version");

  nav.handle({ action: [BELT_CORRECTION_NEXT_ACTION] });
  assert.equal(nav.state().current?.field, "items[0].commit");

  nav.handle({ action: [BELT_CORRECTION_PREVIOUS_ACTION] });
  assert.equal(nav.state().current?.field, "version");

  nav.handle({ action: [BELT_CORRECTION_ALL_ACTION] });
  const allHtml = renderPage(nav.view());
  assert.match(allHtml, /2 problems found/);
  assert.match(allHtml, /version/);
  assert.match(allHtml, /items\[0\]\.commit/);
  assert.match(allHtml, /Back to correction/);
  nav.handle({ action: [BELT_CORRECTION_BACK_ACTION] });
  assert.equal(nav.state().current?.field, "version");
  assert.match(renderPage(nav.view()), /version/);
});
