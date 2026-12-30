import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const skillA = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example/skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const skillB = {
  kind: "skill",
  name: "link-audit",
  repo: "github.com/example/skills",
  path: "skills/link-audit",
  commit: COMMIT_A,
};

const toolOne = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "check_links", fingerprint: FP_1 }],
};

const toolTwo = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.2.3",
  tools: [{ name: "read_meta", fingerprint: FP_2 }],
};

const t = "2026-12-30T10:00:00.000Z";

function storedResult(text, origin, id = "c".repeat(64)) {
  const parsed = readBelt(text, "local");
  assert.equal(parsed.ok, true);
  return {
    status: "stored",
    entry: {
      id,
      origin,
      storedAt: t,
      name: parsed.belt.name,
      version: parsed.belt.version,
      text,
    },
  };
}

test("buildSaveQuestion checks used items only and leaves loaded-only unchecked", () => {
  const q = buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:a" }, item: skillA },
      { ref: { kind: "skill", id: "skill:b" }, item: skillB },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
    ],
    events: [
      {
        type: "load",
        item: { kind: "skill", id: "skill:a" },
        cause: "user",
        time: t,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "skill", id: "skill:b" },
        cause: "automatic",
        time: t,
        round: 1,
      },
      {
        type: "use",
        item: { kind: "skill", id: "skill:a" },
        time: t,
        round: 1,
      },
      {
        type: "load",
        item: { kind: "tool", id: "tool:check_links" },
        cause: "user",
        time: t,
        round: 1,
      },
    ],
    job: "Check Website Links!",
    takenNames: [],
  });

  assert.equal(q.suggestedName, "check-website-links");
  assert.deepEqual(q.choices, ["save", "not-now", "never-in-project"]);
  assert.equal(q.items.length, 3);
  assert.equal(q.items[0].checked, true);
  assert.equal(q.items[0].label, "site-check");
  assert.equal(q.items[1].checked, false);
  assert.equal(q.items[1].label, "link-audit");
  assert.equal(q.items[2].checked, false);
  assert.equal(q.items[2].label, "site-tools/check_links");
});

test("buildSaveQuestion suggests my-belt when empty, truncates to 40, and adds suffix ignoring case", () => {
  const empty = buildSaveQuestion({
    candidates: [],
    events: [],
    job: "   ---   ",
    takenNames: ["MY-BELT", "my-belt-2"],
  });
  assert.equal(empty.suggestedName, "my-belt-3");

  const long = buildSaveQuestion({
    candidates: [],
    events: [],
    job: "alpha beta gamma delta epsilon zeta eta theta iota kappa",
    takenNames: [],
  });
  assert.ok(long.suggestedName.length <= 40);
  assert.ok(!long.suggestedName.endsWith("-"));

  const longTaken = buildSaveQuestion({
    candidates: [],
    events: [],
    job: "alpha beta gamma delta epsilon zeta eta theta iota kappa",
    takenNames: [long.suggestedName.toUpperCase()],
  });
  assert.ok(longTaken.suggestedName.length <= 40);
  assert.ok(longTaken.suggestedName.endsWith("-2"));
});

test("answerSaveQuestion never calls put for non-save answers", async () => {
  const q = buildSaveQuestion({
    candidates: [{ ref: { kind: "skill", id: "skill:a" }, item: skillA }],
    events: [
      {
        type: "use",
        item: { kind: "skill", id: "skill:a" },
        time: t,
        round: 1,
      },
    ],
    takenNames: [],
  });

  let calls = 0;
  const put = async () => {
    calls++;
    throw new Error("put must not be called");
  };

  for (const ans of [
    undefined,
    null,
    true,
    false,
    "save",
    123,
    [],
    {},
    { choice: "other" },
    { choice: "not-now" },
  ]) {
    const res = await answerSaveQuestion(q, ans, put);
    assert.deepEqual(res, { status: "not-saved" });
  }

  const optOut = await answerSaveQuestion(
    q,
    { choice: "never-in-project" },
    put,
  );
  assert.deepEqual(optOut, { status: "opt-out" });
  assert.equal(calls, 0);
});

test("answerSaveQuestion saves valid JSON passing readBelt and groups tools by server", async () => {
  const q = buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:a" }, item: skillA },
      { ref: { kind: "tool", id: "tool:check_links" }, item: toolOne },
      { ref: { kind: "tool", id: "tool:read_meta" }, item: toolTwo },
    ],
    events: [],
    takenNames: [],
  });

  let savedText = "";
  let savedOrigin = "";
  const res = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "web-check",
      selected: [
        { kind: "skill", id: "skill:a" },
        { kind: "tool", id: "tool:check_links" },
        { kind: "tool", id: "tool:read_meta" },
      ],
    },
    async (text, origin) => {
      savedText = text;
      savedOrigin = origin;
      return storedResult(text, origin);
    },
  );

  assert.equal(res.status, "saved");
  assert.equal(res.id, "c".repeat(64));
  assert.equal(savedOrigin, "saved");

  const parsed = readBelt(savedText, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.format_version, 1);
  assert.equal(parsed.belt.name, "web-check");
  assert.equal(parsed.belt.version, "1.0.0");
  assert.equal(parsed.belt.items.length, 2);
  assert.equal(parsed.belt.items[1].kind, "tool");
  assert.equal(parsed.belt.items[1].tools.length, 2);
  assert.deepEqual(
    parsed.belt.items[1].tools.map((tool) => tool.name),
    ["check_links", "read_meta"],
  );
});

test("answerSaveQuestion maps exists result to name-taken", async () => {
  const q = buildSaveQuestion({
    candidates: [{ ref: { kind: "skill", id: "skill:a" }, item: skillA }],
    events: [],
    takenNames: [],
  });

  const res = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "existing-belt",
      selected: [{ kind: "skill", id: "skill:a" }],
    },
    async (text, origin) => ({
      status: "exists",
      entry: {
        id: "d".repeat(64),
        origin,
        storedAt: t,
        name: "existing-belt",
        version: "1.0.0",
        text,
      },
    }),
  );

  assert.deepEqual(res, { status: "name-taken" });
});

test("answerSaveQuestion refuses invalid name, empty selection, and unknown selection without calling put", async () => {
  const q = buildSaveQuestion({
    candidates: [{ ref: { kind: "skill", id: "skill:a" }, item: skillA }],
    events: [],
    takenNames: [],
  });

  let calls = 0;
  const put = async () => {
    calls++;
    throw new Error("put must not be called");
  };

  const badName = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "../bad",
      selected: [{ kind: "skill", id: "skill:a" }],
    },
    put,
  );
  assert.equal(badName.status, "invalid");

  const emptySel = await answerSaveQuestion(
    q,
    { choice: "save", name: "ok-name", selected: [] },
    put,
  );
  assert.equal(emptySel.status, "invalid");

  const unknownSel = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "ok-name",
      selected: [{ kind: "skill", id: "skill:unknown" }],
    },
    put,
  );
  assert.equal(unknownSel.status, "invalid");
  assert.equal(calls, 0);
});

test("answerSaveQuestion refuses conflicting selected items without calling put", async () => {
  const q = buildSaveQuestion({
    candidates: [
      { ref: { kind: "skill", id: "skill:a1" }, item: skillA },
      {
        ref: { kind: "skill", id: "skill:a2" },
        item: { ...skillA, commit: COMMIT_B },
      },
      { ref: { kind: "tool", id: "tool:1" }, item: toolOne },
      {
        ref: { kind: "tool", id: "tool:2" },
        item: {
          ...toolOne,
          tools: [{ name: "check_links", fingerprint: FP_3 }],
        },
      },
    ],
    events: [],
    takenNames: [],
  });

  let calls = 0;
  const put = async () => {
    calls++;
    throw new Error("put must not be called");
  };

  const skillConflict = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "conflict-skill",
      selected: [
        { kind: "skill", id: "skill:a1" },
        { kind: "skill", id: "skill:a2" },
      ],
    },
    put,
  );
  assert.equal(skillConflict.status, "invalid");

  const toolConflict = await answerSaveQuestion(
    q,
    {
      choice: "save",
      name: "conflict-tool",
      selected: [
        { kind: "tool", id: "tool:1" },
        { kind: "tool", id: "tool:2" },
      ],
    },
    put,
  );
  assert.equal(toolConflict.status, "invalid");
  assert.equal(calls, 0);
});

test("mergeBeltItems keeps existing on conflicts, reports gained and conflicts, and does not mutate inputs", () => {
  const existing = [
    { ...skillA, found_on: ["claude"] },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  ];
  const added = [
    { ...skillA, commit: COMMIT_B },
    skillB,
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_2 },
        { name: "read_meta", fingerprint: FP_3 },
      ],
    },
  ];
  const existingSnapshot = structuredClone(existing);
  const addedSnapshot = structuredClone(added);

  const result = mergeBeltItems(existing, added);

  assert.deepEqual(existing, existingSnapshot);
  assert.deepEqual(added, addedSnapshot);
  assert.deepEqual(result.gained, ["link-audit", "site-tools/read_meta"]);
  assert.deepEqual(result.conflicts, ["site-check", "site-tools/check_links"]);
  assert.equal(result.items.length, 3);
  assert.equal(result.items[0].commit, COMMIT_A);
  assert.deepEqual(result.items[1].tools, [
    { name: "check_links", fingerprint: FP_1 },
    { name: "read_meta", fingerprint: FP_3 },
  ]);

  const urlConflict = mergeBeltItems(
    [
      {
        kind: "tool",
        server: "remote",
        url: "https://a.example/mcp",
        tools: [{ name: "ping", fingerprint: FP_1 }],
      },
    ],
    [
      {
        kind: "tool",
        server: "remote",
        url: "https://b.example/mcp",
        tools: [{ name: "pong", fingerprint: FP_2 }],
      },
    ],
  );
  assert.deepEqual(urlConflict.conflicts, ["remote/pong"]);
  assert.deepEqual(urlConflict.gained, []);
  assert.equal(urlConflict.items[0].url, "https://a.example/mcp");
  assert.equal(urlConflict.items[0].tools.length, 1);

  const pkgConflict = mergeBeltItems(
    [toolOne],
    [{ ...toolTwo, package: "npm:@example/site-tools@2.0.0" }],
  );
  assert.deepEqual(pkgConflict.conflicts, ["site-tools/read_meta"]);
  assert.deepEqual(pkgConflict.gained, []);
  assert.equal(pkgConflict.items[0].package, "npm:@example/site-tools@1.2.3");
});
