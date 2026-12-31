import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { prepareIndividualSaveCandidates } from "../packages/core/src/individual-save-candidates.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { toItemRef } from "../packages/server/src/command-event-records.ts";

const COMMIT_A = "a".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_OTHER = `sha256:${"4".repeat(64)}`;
const FP_DUP = `sha256:${"5".repeat(64)}`;
const TIME = "2026-12-30T10:00:00.000Z";

function storedResult(text, origin, id = "c".repeat(64)) {
  const parsed = readBelt(text, "local");
  assert.equal(parsed.ok, true);
  return {
    status: "stored",
    entry: {
      id,
      origin,
      storedAt: TIME,
      name: parsed.belt.name,
      version: parsed.belt.version,
      text,
    },
  };
}

function makeFixture() {
  const groupedSiteTools = {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example/site-tools@1.2.3",
    tools: [
      { name: "check_links", fingerprint: FP_1 },
      { name: "read_meta", fingerprint: FP_2 },
      { name: "fetch_page", fingerprint: FP_3 },
    ],
  };

  const otherServer = {
    kind: "tool",
    server: "other-tools",
    url: "https://other.example/mcp",
    tools: [{ name: "check_links", fingerprint: FP_OTHER }],
  };

  const skill = {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example/skills",
    path: "skills/site-check",
    commit: COMMIT_A,
    found_on: ["claude"],
  };

  const metadata = [
    { ref: { kind: "tool", id: "site-tools" }, item: groupedSiteTools },
    { ref: { kind: "tool", id: "other-tools" }, item: otherServer },
    { ref: { kind: "skill", id: "skill:site-check" }, item: skill },
  ];

  return { groupedSiteTools, otherServer, skill, metadata };
}

test("resolves canonical tool refs emitted by the server", () => {
  const { metadata } = makeFixture();
  const eligible = [
    toItemRef({ kind: "tool", server: "site-tools", name: "check_links" }),
  ];

  assert.deepEqual(eligible, [
    { kind: "tool", id: "tool:site-tools/check_links" },
  ]);
  const result = prepareIndividualSaveCandidates(eligible, metadata);

  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.ambiguous, []);
  assert.deepEqual(result.candidates, [
    {
      ref: eligible[0],
      item: {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: FP_1 }],
      },
    },
  ]);
});

test("baseline: buildSaveQuestion labels grouped tool candidate from first tool and copies all tools", () => {
  const { groupedSiteTools } = makeFixture();
  const q = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "tool", id: "site-tools/read_meta" },
        item: groupedSiteTools,
      },
    ],
    events: [],
    takenNames: [],
  });
  assert.equal(q.items.length, 1);
  assert.equal(q.items[0].label, "site-tools/check_links");
  assert.equal(q.items[0].item.kind, "tool");
  assert.equal(q.items[0].item.tools.length, 3);
});

test("resolves individual candidates, checks defaults, handles manual edits and regroups only chosen tools", async () => {
  const { metadata } = makeFixture();
  const metadataSnapshot = structuredClone(metadata);

  // Eligible order intentionally puts other-tools first, then two of three
  // site-tools entries (leaving fetch_page out), then the skill.
  const eligible = [
    { kind: "tool", id: "other-tools/check_links" },
    { kind: "tool", id: "site-tools/check_links" },
    { kind: "tool", id: "site-tools/read_meta" },
    { kind: "skill", id: "skill:site-check" },
  ];
  const eligibleSnapshot = structuredClone(eligible);

  const prepared = prepareIndividualSaveCandidates(eligible, metadata);
  assert.deepEqual(prepared.missing, []);
  assert.deepEqual(prepared.ambiguous, []);
  assert.deepEqual(
    prepared.candidates.map((c) => c.ref),
    eligible,
  );
  // Every tool candidate contains exactly one tool definition.
  assert.equal(prepared.candidates[0].item.tools.length, 1);
  assert.equal(prepared.candidates[0].item.url, "https://other.example/mcp");
  assert.equal("package" in prepared.candidates[0].item, false);
  assert.equal(prepared.candidates[1].item.tools.length, 1);
  assert.equal(
    prepared.candidates[1].item.package,
    "npm:@example/site-tools@1.2.3",
  );
  assert.equal("url" in prepared.candidates[1].item, false);
  assert.equal(prepared.candidates[2].item.tools.length, 1);
  assert.equal(prepared.candidates[2].item.tools[0].fingerprint, FP_2);

  // Only site-tools/check_links and skill:site-check were actually used.
  const events = [
    {
      type: "load",
      item: { kind: "tool", id: "site-tools/check_links" },
      cause: "user",
      time: TIME,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "site-tools/check_links" },
      time: TIME,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "site-tools/read_meta" },
      cause: "user",
      time: TIME,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "other-tools/check_links" },
      cause: "user",
      time: TIME,
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:site-check" },
      cause: "user",
      time: TIME,
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "skill:site-check" },
      time: TIME,
      round: 1,
    },
  ];

  const question = buildSaveQuestion({
    candidates: prepared.candidates,
    events,
    job: "Check site links",
    takenNames: [],
  });

  assert.deepEqual(
    question.items.map((item) => ({
      id: item.ref.id,
      label: item.label,
      checked: item.checked,
    })),
    [
      {
        id: "other-tools/check_links",
        label: "other-tools/check_links",
        checked: false,
      },
      {
        id: "site-tools/check_links",
        label: "site-tools/check_links",
        checked: true,
      },
      {
        id: "site-tools/read_meta",
        label: "site-tools/read_meta",
        checked: false,
      },
      { id: "skill:site-check", label: "site-check", checked: true },
    ],
  );

  // No writes before explicit save.
  let writes = 0;
  const neverWrite = async () => {
    writes++;
    throw new Error("put must not be called before explicit save");
  };
  assert.deepEqual(
    await answerSaveQuestion(question, { choice: "not-now" }, neverWrite),
    { status: "not-saved" },
  );
  assert.deepEqual(
    await answerSaveQuestion(
      question,
      { choice: "never-in-project" },
      neverWrite,
    ),
    { status: "opt-out" },
  );
  assert.equal(writes, 0);

  // Manual edit: include both site-tools/check_links and site-tools/read_meta
  // (leaving out fetch_page), include other-tools/check_links, and uncheck skill.
  let savedText = "";
  const result = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: "edited-site-belt",
      selected: [
        { kind: "tool", id: "site-tools/check_links" },
        { kind: "tool", id: "site-tools/read_meta" },
        { kind: "tool", id: "other-tools/check_links" },
      ],
    },
    async (text, origin) => {
      writes++;
      savedText = text;
      return storedResult(text, origin);
    },
  );

  assert.equal(result.status, "saved");
  assert.equal(writes, 1);

  const parsed = readBelt(savedText, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_1 },
        { name: "read_meta", fingerprint: FP_2 },
      ],
    },
    {
      kind: "tool",
      server: "other-tools",
      url: "https://other.example/mcp",
      tools: [{ name: "check_links", fingerprint: FP_OTHER }],
    },
  ]);

  // Inputs were not mutated.
  assert.deepEqual(metadata, metadataSnapshot);
  assert.deepEqual(eligible, eligibleSnapshot);
});

test("saving only one tool from a grouped server excludes siblings", async () => {
  const { metadata } = makeFixture();
  const eligible = [{ kind: "tool", id: "site-tools/check_links" }];
  const prepared = prepareIndividualSaveCandidates(eligible, metadata);
  const question = buildSaveQuestion({
    candidates: prepared.candidates,
    events: [
      {
        type: "use",
        item: { kind: "tool", id: "site-tools/check_links" },
        time: TIME,
        round: 1,
      },
    ],
    takenNames: [],
  });

  let savedText = "";
  const result = await answerSaveQuestion(
    question,
    {
      choice: "save",
      name: "single-tool",
      selected: [{ kind: "tool", id: "site-tools/check_links" }],
    },
    async (text, origin) => {
      savedText = text;
      return storedResult(text, origin);
    },
  );

  assert.equal(result.status, "saved");
  const parsed = readBelt(savedText, "local");
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.belt.items, [
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: FP_1 }],
    },
  ]);
});

test("identifies missing, unqualified, malformed, and non-saveable refs without adding siblings", () => {
  const { metadata } = makeFixture();
  const eligible = [
    { kind: "tool", id: "site-tools/check_links" },
    { kind: "tool", id: "site-tools/missing_tool" },
    { kind: "tool", id: "missing-server/check_links" },
    { kind: "tool", id: "read_meta" },
    { kind: "tool", id: "site-tools/" },
    { kind: "tool", id: "/check_links" },
    { kind: "tool", id: "a/b/c" },
    { kind: "tool", id: " site-tools/check_links" },
    { kind: "skill", id: "skill:missing" },
    { kind: "belt", id: "belt:ignored" },
  ];

  const result = prepareIndividualSaveCandidates(eligible, metadata);
  assert.deepEqual(
    result.candidates.map((c) => c.ref),
    [{ kind: "tool", id: "site-tools/check_links" }],
  );
  assert.equal(result.candidates[0].item.tools.length, 1);
  assert.deepEqual(result.ambiguous, []);
  assert.deepEqual(result.missing, eligible.slice(1));
});

test("identifies ambiguous tools and skills while resolving unique siblings", () => {
  const metadata = [
    {
      ref: { kind: "tool", id: "server-a" },
      item: {
        kind: "tool",
        server: "dup-tools",
        package: "npm:@example/dup-tools@1.0.0",
        tools: [
          { name: "same_entry", fingerprint: FP_1 },
          { name: "same_entry", fingerprint: FP_DUP },
          { name: "unique_tool", fingerprint: FP_2 },
        ],
      },
    },
    {
      ref: { kind: "tool", id: "server-b" },
      item: {
        kind: "tool",
        server: "dup-tools",
        package: "npm:@example/dup-tools@2.0.0",
        tools: [{ name: "cross_entry", fingerprint: FP_3 }],
      },
    },
    {
      ref: { kind: "tool", id: "server-c" },
      item: {
        kind: "tool",
        server: "dup-tools",
        url: "https://dup.example/mcp",
        tools: [{ name: "cross_entry", fingerprint: FP_OTHER }],
      },
    },
    {
      ref: { kind: "skill", id: "skill:dup" },
      item: {
        kind: "skill",
        name: "dup-skill",
        repo: "github.com/example/skills",
        path: "skills/dup-a",
        commit: COMMIT_A,
      },
    },
    {
      ref: { kind: "skill", id: "skill:dup" },
      item: {
        kind: "skill",
        name: "dup-skill",
        repo: "github.com/example/skills",
        path: "skills/dup-b",
        commit: COMMIT_A,
      },
    },
  ];

  const eligible = [
    { kind: "tool", id: "dup-tools/same_entry" },
    { kind: "tool", id: "dup-tools/cross_entry" },
    { kind: "tool", id: "dup-tools/unique_tool" },
    { kind: "skill", id: "skill:dup" },
  ];

  const result = prepareIndividualSaveCandidates(eligible, metadata);
  assert.deepEqual(
    result.candidates.map((c) => c.ref),
    [{ kind: "tool", id: "dup-tools/unique_tool" }],
  );
  assert.deepEqual(result.missing, []);
  assert.deepEqual(result.ambiguous, [
    { kind: "tool", id: "dup-tools/same_entry" },
    { kind: "tool", id: "dup-tools/cross_entry" },
    { kind: "skill", id: "skill:dup" },
  ]);
});

test("deduplicates repeated eligible refs while preserving first-seen order and cloning outputs", () => {
  const { metadata, skill, groupedSiteTools } = makeFixture();
  const eligible = [
    { kind: "skill", id: "skill:site-check" },
    { kind: "tool", id: "site-tools/fetch_page" },
    { kind: "skill", id: "skill:site-check" },
    { kind: "tool", id: "site-tools/fetch_page" },
  ];

  const result = prepareIndividualSaveCandidates(eligible, metadata);
  assert.deepEqual(
    result.candidates.map((c) => c.ref),
    [
      { kind: "skill", id: "skill:site-check" },
      { kind: "tool", id: "site-tools/fetch_page" },
    ],
  );

  // Mutating returned objects must not mutate source metadata.
  result.candidates[0].item.found_on.push("codex");
  result.candidates[1].item.tools[0].name = "mutated";
  assert.deepEqual(skill.found_on, ["claude"]);
  assert.equal(groupedSiteTools.tools[2].name, "fetch_page");
});

test("rejects non-array eligible or metadata inputs", () => {
  assert.throws(() => prepareIndividualSaveCandidates(null, []), TypeError);
  assert.throws(() => prepareIndividualSaveCandidates([], null), TypeError);
});
