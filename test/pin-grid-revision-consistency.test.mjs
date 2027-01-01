import assert from "node:assert/strict";
import { resolve, sep } from "node:path";
import test from "node:test";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { pinSessionComparisonGrid } from "../packages/picker/src/pin-session-comparison-grid.ts";

const belt = "team/shared";
const alpha = resolve("/synthetic/Alpha");
const beta = resolve(alpha, "beta");

function memoryStore(readPins) {
  const io = { reads: 0, writes: 0 };
  const store = openPinStore({
    async read() {
      io.reads++;
      const pins = await readPins(io.reads);
      return JSON.stringify({ format: 1, pins });
    },
    async replace() {
      io.writes++;
    },
  });
  return { store, io };
}

function rows(view) {
  const table = view.body.find((node) => node.tag === "table");
  assert.ok(table, "expected a comparison table");
  const body = table.children.find((node) => node.tag === "tbody");
  return body.children.map((row) =>
    row.children.map((cell) => cell.children[0]),
  );
}

test("one read matches fixed store sessions in input order, including overlapping scopes", async () => {
  const pins = [
    { belt, agent: "codex", project: null },
    { belt, agent: "codex", project: beta },
    { belt, agent: "pi", project: alpha },
    { belt, agent: "pi", project: alpha },
    { belt: "team/Shared", agent: "pi", project: null },
    { belt, agent: "claude-code", project: null },
  ];
  const alias = `${alpha}${sep}nested${sep}..${sep}`;
  const input = {
    belt,
    agents: ["pi", "codex"],
    projects: [
      { label: "Work", path: beta },
      { label: "Work", path: alias },
      { label: "Case", path: alpha.toLowerCase() },
    ],
  };
  const reference = memoryStore(() => pins).store;
  const expected = [];
  for (const agent of input.agents) {
    for (const project of [null, ...input.projects]) {
      const belts = await reference.forSession(agent, project?.path ?? null);
      expected.push([
        project ? `${project.label} — ${project.path}` : "No project",
        agent,
        belts.includes(belt) ? belt : "—",
      ]);
    }
  }

  const { store, io } = memoryStore(() => pins);
  const actual = rows(await pinSessionComparisonGrid(store, input));
  assert.deepEqual(
    actual.map((row) => row.slice(0, 3)),
    expected,
  );
  assert.deepEqual(
    actual.map((row) => row[3]),
    [
      "Not pinned",
      "Not pinned",
      "This project",
      process.platform === "win32" ? "This project" : "Not pinned",
      "Every session",
      "Project and every session",
      "Every session",
      "Every session",
    ],
  );
  assert.deepEqual(io, { reads: 1, writes: 0 });
});

test("an unpin takes effect on the next render, including the last visible pin", async () => {
  const input = {
    belt,
    agents: ["pi", "codex"],
    projects: [{ label: "Work", path: alpha }],
  };
  const project = { belt, agent: "pi", project: alpha };
  const everySession = { belt, agent: "codex", project: null };
  const unrelated = [
    { belt, agent: "pi", project: beta },
    { belt, agent: "antigravity", project: null },
    { belt: "other", agent: "codex", project: null },
  ];
  let next = [everySession];
  const { store, io } = memoryStore((read) =>
    read === 1 ? [project, everySession] : next,
  );

  const before = rows(await pinSessionComparisonGrid(store, input));
  assert.deepEqual(before[1], [`Work — ${alpha}`, "pi", belt, "This project"]);
  assert.deepEqual(io, { reads: 1, writes: 0 });

  const after = rows(await pinSessionComparisonGrid(store, input));
  assert.deepEqual(after[1], [`Work — ${alpha}`, "pi", "—", "Not pinned"]);
  assert.deepEqual(after[2], ["No project", "codex", belt, "Every session"]);
  assert.deepEqual(io, { reads: 2, writes: 0 });

  next = unrelated;
  const empty = await pinSessionComparisonGrid(store, input);
  assert.ok(!empty.body.some((node) => node.tag === "table"));
  assert.equal(empty.body[1].attrs["aria-label"], "Empty pin comparison");
  assert.deepEqual(io, { reads: 3, writes: 0 });
});

test("a pending list keeps its belt, agents and labelled paths when the caller reuses them", async () => {
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const { store, io } = memoryStore((read) => {
    if (read === 1) {
      started.resolve();
      return pending.promise;
    }
    return [{ belt: "other", agent: "codex", project: beta }];
  });
  const input = {
    belt,
    agents: ["pi", "codex"],
    projects: [
      { label: "Work", path: alpha },
      { label: "Work", path: beta },
    ],
  };
  const first = pinSessionComparisonGrid(store, input);
  await started.promise;
  input.belt = "other";
  input.agents.splice(0, 1);
  input.projects.pop();
  input.projects[0].label = "Edited";
  input.projects[0].path = beta;
  const second = await pinSessionComparisonGrid(store, input);
  pending.resolve([{ belt, agent: "pi", project: alpha }]);

  const original = await first;
  assert.deepEqual(original.body[0].children, [`Pin coverage for ${belt}.`]);
  assert.deepEqual(rows(original), [
    ["No project", "pi", "—", "Not pinned"],
    [`Work — ${alpha}`, "pi", belt, "This project"],
    [`Work — ${beta}`, "pi", "—", "Not pinned"],
    ["No project", "codex", "—", "Not pinned"],
    [`Work — ${alpha}`, "codex", "—", "Not pinned"],
    [`Work — ${beta}`, "codex", "—", "Not pinned"],
  ]);
  assert.deepEqual(rows(second), [
    ["No project", "codex", "—", "Not pinned"],
    [`Edited — ${beta}`, "codex", "other", "This project"],
  ]);
  assert.deepEqual(io, { reads: 2, writes: 0 });
});

test("invalid sessions are rejected before reading settings", async () => {
  const { store, io } = memoryStore(() => []);
  const input = { belt, agents: ["pi"], projects: [] };
  for (const change of [
    { agents: ["pi", "pi"] },
    { agents: ["unknown"] },
    { projects: [{ label: "Work", path: "relative" }] },
    { projects: [{ label: "Work", path: `${alpha}\0` }] },
  ]) {
    await assert.rejects(
      pinSessionComparisonGrid(store, { ...input, ...change }),
      TypeError,
    );
  }
  assert.deepEqual(io, { reads: 0, writes: 0 });
});

test("a failed read surfaces the error and the next projectless render reads again", async () => {
  const error = new Error("Settings unavailable");
  const { store, io } = memoryStore((read) => {
    if (read === 1) throw error;
    return [{ belt, agent: "pi", project: null }];
  });
  const input = { belt, agents: ["pi"], projects: [] };
  await assert.rejects(pinSessionComparisonGrid(store, input), error);
  assert.deepEqual(io, { reads: 1, writes: 0 });
  assert.deepEqual(rows(await pinSessionComparisonGrid(store, input)), [
    ["No project", "pi", belt, "Every session"],
  ]);
  assert.deepEqual(io, { reads: 2, writes: 0 });
});
