import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerSaveQuestion,
  buildSaveQuestion,
} from "../packages/core/src/save-question.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  saveReviewServerGroupTotals,
  summarizeSaveReviewServerGroups,
} from "../packages/picker/src/save-review-server-group-totals.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;

const skillDocs = {
  kind: "skill",
  name: "docs-review",
  repo: "github.com/example/skills",
  path: "skills/docs-review",
  commit: COMMIT_A,
};

const skillLint = {
  kind: "skill",
  name: "lint-check",
  repo: "github.com/example/skills",
  path: "skills/lint-check",
  commit: COMMIT_B,
};

const alphaSearch = {
  kind: "tool",
  server: "server-alpha",
  url: "https://alpha.example.com/mcp",
  tools: [{ name: "search", fingerprint: FP_1 }],
};

const alphaRead = {
  kind: "tool",
  server: "server-alpha",
  url: "https://alpha.example.com/mcp",
  tools: [{ name: "read", fingerprint: FP_2 }],
};

const betaSearch = {
  kind: "tool",
  server: "server-beta",
  url: "https://beta.example.com/mcp",
  tools: [{ name: "search", fingerprint: FP_3 }],
};

const betaUnused = {
  kind: "tool",
  server: "server-beta",
  url: "https://beta.example.com/mcp",
  tools: [{ name: "delete_all", fingerprint: FP_4 }],
};

function makeQuestion() {
  const candidates = [
    { ref: { kind: "skill", id: "skill:docs-review" }, item: skillDocs },
    { ref: { kind: "skill", id: "skill:lint-check" }, item: skillLint },
    { ref: { kind: "tool", id: "tool:alpha-search" }, item: alphaSearch },
    { ref: { kind: "tool", id: "tool:alpha-read" }, item: alphaRead },
    { ref: { kind: "tool", id: "tool:beta-search" }, item: betaSearch },
    { ref: { kind: "tool", id: "tool:beta-unused" }, item: betaUnused },
  ];
  const events = [
    {
      type: "load",
      item: { kind: "skill", id: "skill:docs-review" },
      cause: "user",
      time: "2026-12-30T12:00:01.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "skill", id: "skill:docs-review" },
      time: "2026-12-30T12:00:02.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "skill", id: "skill:lint-check" },
      cause: "user",
      time: "2026-12-30T12:00:03.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:alpha-search" },
      cause: "user",
      time: "2026-12-30T12:00:04.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:alpha-search" },
      time: "2026-12-30T12:00:05.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:alpha-read" },
      cause: "user",
      time: "2026-12-30T12:00:06.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:alpha-read" },
      time: "2026-12-30T12:00:07.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:beta-search" },
      cause: "user",
      time: "2026-12-30T12:00:08.000Z",
      round: 1,
    },
    {
      type: "use",
      item: { kind: "tool", id: "tool:beta-search" },
      time: "2026-12-30T12:00:09.000Z",
      round: 1,
    },
    {
      type: "load",
      item: { kind: "tool", id: "tool:beta-unused" },
      cause: "user",
      time: "2026-12-30T12:00:10.000Z",
      round: 1,
    },
  ];
  return buildSaveQuestion({
    candidates,
    events,
    job: "Search docs",
    takenNames: [],
  });
}

async function saveAndParse(question, selected) {
  let savedText = "";
  const result = await answerSaveQuestion(
    question,
    { choice: "save", name: "grouped-belt", selected },
    async (text) => {
      savedText = text;
      return {
        status: "stored",
        entry: {
          id: "belt-1",
          name: "grouped-belt",
          origin: "saved",
          text,
          savedAt: "2026-12-30T12:00:11.000Z",
        },
      };
    },
  );
  assert.equal(result.status, "saved");
  const parsed = readBelt(savedText, "local");
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

function assertMatchesParsedBelt(totals, belt) {
  const skills = belt.items.filter((item) => item.kind === "skill");
  const servers = belt.items.filter((item) => item.kind === "tool");

  assert.equal(totals.skillCount, skills.length);
  assert.equal(totals.serverCount, servers.length);
  assert.equal(totals.fileEntryCount, belt.items.length);
  assert.equal(
    totals.toolCount,
    servers.reduce((sum, entry) => sum + entry.tools.length, 0),
  );
  assert.deepEqual(
    totals.skills.map((skill) => skill.name),
    skills.map((skill) => skill.name),
  );
  assert.deepEqual(
    totals.serverGroups.map((group) => ({
      server: group.server,
      tools: group.tools.map((tool) => tool.name),
    })),
    servers.map((entry) => ({
      server: entry.server,
      tools: entry.tools.map((tool) => tool.name),
    })),
  );
}

function makeConflictQuestion(items) {
  return buildSaveQuestion({
    candidates: items.map(({ ref, item }) => ({ ref, item })),
    events: [],
    job: "Conflict check",
    takenNames: [],
  });
}

test("reports save conflicts and renders cannot be saved instead of grouping counts", async (t) => {
  const cases = [
    {
      name: "different server URLs",
      items: [
        {
          ref: { kind: "tool", id: "tool:one" },
          item: {
            kind: "tool",
            server: "site-tools",
            url: "https://one.example.com/mcp",
            tools: [{ name: "check", fingerprint: FP_1 }],
          },
        },
        {
          ref: { kind: "tool", id: "tool:two" },
          item: {
            kind: "tool",
            server: "site-tools",
            url: "https://two.example.com/mcp",
            tools: [{ name: "scan", fingerprint: FP_2 }],
          },
        },
      ],
      conflict: "site-tools/scan",
    },
    {
      name: "different fingerprints",
      items: [
        {
          ref: { kind: "tool", id: "tool:fp-one" },
          item: {
            kind: "tool",
            server: "fp-tools",
            url: "https://fp.example.com/mcp",
            tools: [{ name: "run", fingerprint: FP_1 }],
          },
        },
        {
          ref: { kind: "tool", id: "tool:fp-two" },
          item: {
            kind: "tool",
            server: "fp-tools",
            url: "https://fp.example.com/mcp",
            tools: [{ name: "run", fingerprint: FP_2 }],
          },
        },
      ],
      conflict: "fp-tools/run",
    },
    {
      name: "different skill commits",
      items: [
        {
          ref: { kind: "skill", id: "skill:one" },
          item: {
            kind: "skill",
            name: "a",
            repo: "github.com/example/skills",
            path: "skills/a",
            commit: COMMIT_A,
          },
        },
        {
          ref: { kind: "skill", id: "skill:two" },
          item: {
            kind: "skill",
            name: "a",
            repo: "github.com/example/skills",
            path: "skills/a",
            commit: COMMIT_B,
          },
        },
      ],
      conflict: "a",
    },
  ];

  for (const conflictCase of cases) {
    await t.test(conflictCase.name, async () => {
      const question = makeConflictQuestion(conflictCase.items);
      const selected = question.items.map((entry) => entry.ref);
      const totals = summarizeSaveReviewServerGroups(question, selected);
      const result = await answerSaveQuestion(
        question,
        { choice: "save", name: "conflicted-belt", selected },
        async () => {
          throw new Error("conflicting selections must not be saved");
        },
      );

      assert.deepEqual(totals.conflicts, [conflictCase.conflict]);
      assert.deepEqual(result, {
        status: "invalid",
        problems: [`Conflict: ${conflictCase.conflict}`],
      });
      const html = renderNodes([
        saveReviewServerGroupTotals(question, selected),
      ]);
      assert.match(
        html,
        /This selection cannot be saved because of conflicts:/,
      );
      assert.match(html, new RegExp(conflictCase.conflict.replace("/", "\\/")));
      assert.doesNotMatch(html, /Saved belt file entries:/);
      assert.doesNotMatch(html, /tools grouped into .*server entr/);
    });
  }
});

test("matches parsed save output for initial used-only defaults and two servers sharing a tool name", async () => {
  const question = makeQuestion();
  const initialSelected = question.items
    .filter((entry) => entry.checked)
    .map((entry) => entry.ref);

  const totals = summarizeSaveReviewServerGroups(question);
  const belt = await saveAndParse(question, initialSelected);

  assert.equal(totals.isEmpty, false);
  assert.equal(totals.selectedItemCount, 4);
  assert.equal(totals.skillCount, 1);
  assert.equal(totals.toolCount, 3);
  assert.equal(totals.serverCount, 2);
  assert.equal(totals.fileEntryCount, 3);
  assertMatchesParsedBelt(totals, belt);

  const html = renderNodes([saveReviewServerGroupTotals(question)]);
  assert.match(html, /Saved belt grouping preview/);
  assert.match(html, /Preview only\. Nothing is saved until you choose Save\./);
  assert.match(html, /1 skill and 2 server entries \(3 total\)/);
  assert.match(html, /3 tools grouped into 2 server entries/);
  assert.match(html, /<strong>server-alpha<\/strong>: 2 tools/);
  assert.match(html, /<strong>server-beta<\/strong>: 1 tool/);
  assert.match(html, /<li>search<\/li>/);
  assert.match(html, /<li>read<\/li>/);
  assert.match(html, /Skills \(1\)/);
  assert.match(html, /docs-review/);
  assert.doesNotMatch(html, /lint-check/);
  assert.doesNotMatch(html, /delete_all/);
});

test("removes a server entry when its last selected tool is removed and matches parsed save output", async () => {
  const question = makeQuestion();
  const withoutBeta = [
    { kind: "skill", id: "skill:docs-review" },
    { kind: "tool", id: "tool:alpha-search" },
    { kind: "tool", id: "tool:alpha-read" },
  ];

  const totals = summarizeSaveReviewServerGroups(question, withoutBeta);
  const belt = await saveAndParse(question, withoutBeta);

  assert.equal(totals.skillCount, 1);
  assert.equal(totals.toolCount, 2);
  assert.equal(totals.serverCount, 1);
  assert.equal(totals.fileEntryCount, 2);
  assertMatchesParsedBelt(totals, belt);

  const html = renderNodes([
    saveReviewServerGroupTotals(question, withoutBeta),
  ]);
  assert.match(html, /1 skill and 1 server entry \(2 total\)/);
  assert.match(html, /2 tools grouped into 1 server entry/);
  assert.match(html, /<strong>server-alpha<\/strong>: 2 tools/);
  assert.doesNotMatch(html, /server-beta/);
});

test("keeps empty selection explicit and never renders save controls", () => {
  const question = makeQuestion();
  const totals = summarizeSaveReviewServerGroups(question, []);

  assert.equal(totals.isEmpty, true);
  assert.equal(totals.selectedItemCount, 0);
  assert.equal(totals.skillCount, 0);
  assert.equal(totals.toolCount, 0);
  assert.equal(totals.serverCount, 0);
  assert.equal(totals.fileEntryCount, 0);
  assert.deepEqual(totals.skills, []);
  assert.deepEqual(totals.serverGroups, []);

  const html = renderNodes([saveReviewServerGroupTotals(question, [])]);
  assert.match(
    html,
    /No items selected \(0 skills, 0 tools, and 0 server entries\)\. Nothing will be saved\./,
  );
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<input\b/i);
});

test("lists skills separately when no tools are selected", async () => {
  const question = makeQuestion();
  const skillsOnly = [
    { kind: "skill", id: "skill:docs-review" },
    { kind: "skill", id: "skill:lint-check" },
  ];

  const totals = summarizeSaveReviewServerGroups(question, skillsOnly);
  const belt = await saveAndParse(question, skillsOnly);

  assert.equal(totals.isEmpty, false);
  assert.equal(totals.skillCount, 2);
  assert.equal(totals.toolCount, 0);
  assert.equal(totals.serverCount, 0);
  assert.equal(totals.fileEntryCount, 2);
  assertMatchesParsedBelt(totals, belt);

  const html = renderNodes([saveReviewServerGroupTotals(question, skillsOnly)]);
  assert.match(html, /2 skills and 0 server entries \(2 total\)/);
  assert.match(html, /Selected tools: 0 tools \(0 server entries\)\./);
  assert.match(html, /Tools by server \(0\)/);
  assert.match(html, /No tools selected\./);
  assert.match(html, /Skills \(2\)/);
});

test("lists tools separately when no skills are selected", async () => {
  const question = makeQuestion();
  const toolsOnly = [
    { kind: "tool", id: "tool:alpha-search" },
    { kind: "tool", id: "tool:beta-search" },
  ];

  const totals = summarizeSaveReviewServerGroups(question, toolsOnly);
  const belt = await saveAndParse(question, toolsOnly);

  assert.equal(totals.isEmpty, false);
  assert.equal(totals.skillCount, 0);
  assert.equal(totals.toolCount, 2);
  assert.equal(totals.serverCount, 2);
  assert.equal(totals.fileEntryCount, 2);
  assertMatchesParsedBelt(totals, belt);

  const html = renderNodes([saveReviewServerGroupTotals(question, toolsOnly)]);
  assert.match(html, /0 skills and 2 server entries \(2 total\)/);
  assert.match(html, /2 tools grouped into 2 server entries/);
  assert.match(html, /Skills \(0\)/);
  assert.match(html, /No skills selected\./);
});

test("does not mutate inputs, ignores unknown/malformed refs, and deduplicates repeated refs", () => {
  const question = makeQuestion();
  const before = structuredClone(question);
  const selected = [
    { kind: "tool", id: "tool:alpha-search" },
    { kind: "tool", id: "tool:alpha-search" },
    { kind: "skill", id: "tool:alpha-search" },
    { kind: "tool", id: "tool:missing" },
    null,
    "tool:alpha-read",
  ];
  const selectedBefore = structuredClone(selected);

  const totals = summarizeSaveReviewServerGroups(question, selected);

  assert.deepEqual(question, before);
  assert.deepEqual(selected, selectedBefore);
  assert.equal(Object.isFrozen(totals), true);
  assert.equal(Object.isFrozen(totals.serverGroups), true);
  assert.equal(totals.selectedItemCount, 1);
  assert.equal(totals.toolCount, 1);
  assert.equal(totals.serverCount, 1);
  assert.equal(totals.serverGroups[0].server, "server-alpha");
  assert.equal(totals.serverGroups[0].tools[0].name, "search");
});

test("escapes special characters in server names when rendered", () => {
  const question = buildSaveQuestion({
    candidates: [
      {
        ref: { kind: "tool", id: "tool:esc" },
        item: {
          kind: "tool",
          server: "alpha & <beta>",
          url: "https://example.com/mcp",
          tools: [{ name: "run", fingerprint: FP_1 }],
        },
      },
    ],
    events: [
      {
        type: "use",
        item: { kind: "tool", id: "tool:esc" },
        time: "2026-12-30T12:00:01.000Z",
        round: 1,
      },
    ],
    job: "Escape check",
    takenNames: [],
  });

  const html = renderNodes([saveReviewServerGroupTotals(question)]);
  assert.match(html, /<strong>alpha &amp; &lt;beta&gt;<\/strong>: 1 tool/);
  assert.doesNotMatch(html, /<beta>/);
});
