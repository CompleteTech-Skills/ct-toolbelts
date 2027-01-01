import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { previewPinRemovalSequence } from "../packages/picker/src/pin-removal-sequence-preview.ts";

const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");
const alias = `${alpha}/../alpha/.`;
const pin = (agent, project, belt = "shared") => ({ agent, project, belt });

function sameProject(left, right) {
  return (
    left === right ||
    (process.platform === "win32" &&
      right !== null &&
      left.toLowerCase() === right.toLowerCase())
  );
}

// Deliberately ask the store about each session after each real unpin.
async function replay(pins, { agents, projects, belt, removals }) {
  let contents = JSON.stringify({ format: 1, pins });
  const store = openPinStore({
    async read() {
      return contents;
    },
    async replace(next) {
      contents = next;
    },
  });
  const paths = [null, ...new Set(projects.map((path) => resolve(path)))];
  const sessions = agents.flatMap((agent) =>
    paths.map((project) => ({
      agent,
      project,
      steps: [],
      firstMissingStep: null,
    })),
  );
  const steps = [];
  const finalCoverage = [];
  for (let step = 0; step <= removals.length; step++) {
    const selection = removals[step - 1];
    const removed = step > 0 && (await store.unpin(selection));
    const remaining = await store.list();
    const lostSessions = [];
    for (const session of sessions) {
      const { agent, project } = session;
      const belts = await store.forSession(agent, project);
      const available = belts.includes(belt);
      const suppliedBy = remaining.filter(
        (item) =>
          item.belt === belt &&
          item.agent === agent &&
          (item.project === null || sameProject(item.project, project)),
      );
      if (step === 0) session.initiallyAvailable = available;
      if (session.steps.at(-1)?.available && !available) {
        session.firstMissingStep = step;
        lostSessions.push({ agent, project });
      }
      session.steps.push({ step, available, suppliedBy });
      if (step === removals.length)
        finalCoverage.push({ agent, project, belts });
    }
    if (step > 0) {
      steps.push({
        step,
        selection,
        removed,
        redundant: lostSessions.length === 0,
        lostSessions,
      });
    }
  }
  return { sessions, steps, finalCoverage };
}

async function preview(pins, input) {
  let reads = 0;
  const initial = structuredClone(pins);
  const store = {
    async list() {
      reads++;
      return pins;
    },
    pin: assert.fail,
    unpin: assert.fail,
    forSession: assert.fail,
  };
  const result = await previewPinRemovalSequence({ store, ...input });
  assert.equal(reads, 1);
  assert.deepEqual(pins, initial);
  return result;
}

test("every step matches the pin store in both removal orders", async (t) => {
  const global = pin("codex", null);
  const local = pin("codex", alias);
  const pins = [
    pin("codex", alpha, "docs"),
    pin("codex", alpha),
    pin("pi", null),
    pin("codex", null, "tools"),
    global,
    pin("codex", null, "docs"),
    pin("pi", beta, "other"),
    pin("pi", beta),
    pin("codex", beta),
    pin("codex", alpha),
  ];
  for (const [first, second] of [
    [local, global],
    [global, local],
  ]) {
    await t.test(
      first === global ? "global first" : "project first",
      async () => {
        const input = {
          agents: ["pi", "codex"],
          projects: [alpha, alias, beta, resolve("/synthetic/Alpha")],
          belt: "shared",
          removals: [first, first, second, pin("pi", null), second],
        };
        assert.deepEqual(await preview(pins, input), await replay(pins, input));
      },
    );
  }
});

test("settings parses stay bounded by removals across many shared sessions", async (t) => {
  const projects = Array.from({ length: 96 }, (_, i) =>
    resolve("/synthetic", String(i)),
  );
  const pins = [
    pin("codex", null),
    pin("pi", null, "tools"),
    ...projects.map((project) => pin("codex", project)),
    pin("pi", null),
    pin("codex", null, "docs"),
  ];
  const input = {
    agents: ["codex", "pi", "antigravity"],
    projects,
    belt: "shared",
    removals: [pins[2], pins[0], pins[0], pins[3]],
  };
  const parse = t.mock.method(JSON, "parse");
  const actual = await preview(pins, input);
  parse.mock.restore();
  const inventories = parse.mock.calls.filter(
    ({ result }) => result?.format === 1 && Array.isArray(result.pins),
  );
  // Allow an initial list and one unpin plus one list per removal.
  assert.ok(
    inventories.length <= 1 + 2 * input.removals.length,
    `parsed ${inventories.length} inventories`,
  );
  assert.deepEqual(actual, await replay(pins, input));
});

test("later edits cannot change earlier suppliers or another session", async () => {
  const pins = [pin("codex", null), pin("codex", alpha)];
  const input = {
    agents: ["codex"],
    projects: [alpha, beta],
    belt: "shared",
    removals: [pins[1], pins[1]],
  };
  const result = await preview(pins, input);
  const [outside, project, other] = result.sessions;
  const before = structuredClone(result);
  pins[0].belt = "edited";
  input.removals[0].project = beta;
  assert.deepEqual(result, before);
  project.steps[2].suppliedBy[0].belt = "edited";
  project.steps[2].suppliedBy.pop();
  result.steps[1].selection.project = beta;
  assert.deepEqual(
    project.steps.slice(0, 2),
    before.sessions[1].steps.slice(0, 2),
  );
  assert.deepEqual(outside, before.sessions[0]);
  assert.deepEqual(other, before.sessions[2]);
  assert.deepEqual(result.steps[0], before.steps[0]);
});

test("step zero uses the validated inventory even without removals", async () => {
  const input = {
    agents: ["codex"],
    projects: [alpha],
    belt: "shared",
    removals: [],
  };
  const pins = [pin("codex", alias), pin("codex", null, "docs")];
  assert.deepEqual(await preview(pins, input), await replay(pins, input));
});

test("invalid settings and invalid removals leave the source untouched", async () => {
  const input = { agents: ["codex"], projects: [alpha], belt: "shared" };
  const valid = pin("codex", alpha);
  const invalid = pin("pi", "relative");
  for (const [pins, removals] of [
    [[valid, invalid], []],
    [[valid], [valid, invalid]],
    [[valid], [pin("unknown", null)]],
  ]) {
    const initial = structuredClone(pins);
    const store = {
      list: async () => pins,
      unpin: assert.fail,
      pin: assert.fail,
    };
    await assert.rejects(
      previewPinRemovalSequence({ ...input, store, removals }),
      TypeError,
    );
    assert.deepEqual(pins, initial);
  }
});

test("missing entries in session requests still fail validation", async () => {
  const input = {
    store: { list: async () => [] },
    belt: "shared",
    agents: ["codex"],
    projects: [alpha],
    removals: [],
  };
  for (const field of ["agents", "projects"]) {
    await assert.rejects(
      previewPinRemovalSequence({ ...input, [field]: Array(1) }),
      TypeError,
      field,
    );
  }
});
