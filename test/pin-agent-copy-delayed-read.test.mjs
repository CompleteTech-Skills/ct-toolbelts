import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { pinAgentCopyPreview } from "../packages/picker/src/pin-agent-copy-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const agents = ["claude-code", "codex", "antigravity", "pi"];
const alpha = resolve("/synthetic/alpha");
const beta = resolve("/synthetic/beta");
const projectRequest = {
  belt: "editing",
  madeIn: "codex",
  project: `${alpha}/child/..`,
  scope: "project",
};
const everySessionRequest = {
  belt: "review",
  madeIn: "pi",
  project: `${beta}/child/..`,
  scope: "every-session",
};
const projectPins = [
  { belt: "editing", agent: "claude-code", project: null },
  { belt: "editing", agent: "codex", project: null },
  { belt: "editing", agent: "codex", project: alpha },
  { belt: "editing", agent: "antigravity", project: alpha },
  { belt: "editing", agent: "pi", project: beta },
];
const everySessionPins = [
  { belt: "review", agent: "pi", project: null },
  { belt: "review", agent: "codex", project: beta },
  { belt: "other", agent: "codex", project: alpha },
  { belt: "review", agent: "codex", project: alpha },
  { belt: "other", agent: "pi", project: beta },
];

function pausedRead() {
  const started = Promise.withResolvers();
  const result = Promise.withResolvers();
  return {
    started: started.promise,
    read() {
      started.resolve();
      return result.promise;
    },
    finish(pins) {
      result.resolve(JSON.stringify({ format: 1, pins }));
    },
    reject: result.reject,
  };
}

function delayedStore(t, ...reads) {
  const read = t.mock.fn(() => {
    assert.ok(reads.length, "unexpected settings read");
    return reads.shift().read();
  });
  const replace = t.mock.fn();
  const expectedReads = reads.length;
  t.after(() => {
    assert.equal(read.mock.callCount(), expectedReads);
    assert.equal(replace.mock.callCount(), 0);
  });
  return openPinStore({ read, replace });
}

async function checkPreview(view, request, pins, exactAgents, affected = {}) {
  const { belt, madeIn, project, scope } = request;
  const everySession = scope === "every-session";
  const reference = openPinStore({
    async read() {
      return JSON.stringify({ format: 1, pins });
    },
    async replace() {
      assert.fail("reference store is read-only");
    },
  });
  const description = everySession
    ? "every session"
    : project === null
      ? "this project (unavailable)"
      : `this project (${resolve(project)})`;
  assert.equal(
    view.body[0].children.join(""),
    `Review pin for ${belt} — ${description}. No pin has been saved.`,
  );
  const html = renderNodes(view.body);
  assert.equal(
    html.includes("also applies to projectless sessions"),
    everySession,
  );

  const rows = view.body.filter((node) => node.tag === "section");
  assert.equal(rows.length, agents.length);
  for (const [index, agent] of agents.entries()) {
    const session = await reference.forSession(
      agent,
      everySession ? null : project,
    );
    const available = session.includes(belt);
    const exact = exactAgents.includes(agent);
    const projects = affected[agent] ?? [];
    assert.deepEqual(view.agents[agent], {
      agent,
      exactPinSaved: exact,
      effectivelyAvailable: available,
      via: exact ? scope : available ? "every-session" : null,
      affectedProjects: projects,
    });
    const status = exact
      ? "Identical pin already saved."
      : available
        ? "Already available through an every-session pin; this exact project pin is not saved."
        : "Not currently available for this scope.";
    const expected = [agent, status];
    if (projects.length) {
      expected.push(
        `Other known projects affected by an every-session choice: ${projects.join(", ")}`,
      );
    }
    assert.deepEqual(
      rows[index].children.map((node) => node.children.join("")),
      expected,
    );
  }

  assert.equal(
    (html.match(/type="checkbox"/g) ?? []).length,
    agents.length - 1,
  );
  const choices = view.body.find((node) => node.tag === "fieldset");
  const labels = choices.children.filter((node) => node.tag === "label");
  assert.deepEqual(
    labels.map(({ children: [input, text] }) => [
      input.tag,
      input.attrs,
      text.trim(),
    ]),
    agents
      .filter((agent) => agent !== madeIn)
      .map((agent) => [
        "input",
        { type: "checkbox", name: "alsoIn", value: agent },
        agent,
      ]),
  );
}

test("overlapping previews keep their own request and pins when the second read finishes first", async (t) => {
  const first = pausedRead();
  const second = pausedRead();
  const store = delayedStore(t, first, second);
  const target = { ...projectRequest };
  const projectPreview = pinAgentCopyPreview(store, target);
  await first.started;

  Object.assign(target, everySessionRequest);
  const everySessionPreview = pinAgentCopyPreview(store, target);
  await second.started;
  Object.assign(target, {
    belt: "later",
    madeIn: "antigravity",
    project: null,
    scope: "project",
  });

  second.finish(everySessionPins);
  const everySessionView = await everySessionPreview;
  first.finish(projectPins);
  const projectView = await projectPreview;

  // The every-session pin hides the second editing entry in Codex's session.
  await checkPreview(projectView, projectRequest, projectPins, [
    "codex",
    "antigravity",
  ]);
  await checkPreview(
    everySessionView,
    everySessionRequest,
    everySessionPins,
    ["pi"],
    {
      codex: [alpha],
    },
  );
});

test("a projectless preview reads fresh pins after a rejected read", async (t) => {
  const failed = pausedRead();
  const retry = pausedRead();
  const store = delayedStore(t, failed, retry);
  const target = { ...everySessionRequest };
  const pending = pinAgentCopyPreview(store, target);
  await failed.started;
  const request = { ...projectRequest, project: null };
  Object.assign(target, request);
  const error = new Error("settings unavailable");
  failed.reject(error);
  await assert.rejects(pending, (reason) => reason === error);

  const fresh = pinAgentCopyPreview(store, target);
  await retry.started;
  Object.assign(target, everySessionRequest);
  retry.finish(projectPins);
  await checkPreview(await fresh, request, projectPins, []);
});

test("validation and display use one read of each target field", async (t) => {
  const read = pausedRead();
  const request = { ...everySessionRequest, project: null };
  const seen = new Set();
  const target = new Proxy(request, {
    get(object, key) {
      assert.ok(!seen.has(key), `read ${String(key)} twice`);
      seen.add(key);
      return object[key];
    },
  });
  const preview = pinAgentCopyPreview(delayedStore(t, read), target);
  read.finish(everySessionPins);
  await checkPreview(await preview, request, everySessionPins, ["pi"], {
    codex: [beta, alpha],
    pi: [beta],
  });
  assert.deepEqual(seen, new Set(Object.keys(request)));
});

test("invalid requests never reach settings", async (t) => {
  const store = delayedStore(t);
  for (const target of [
    null,
    { ...projectRequest, belt: 42 },
    { ...projectRequest, madeIn: "unknown" },
    { ...projectRequest, project: "relative" },
    { ...projectRequest, project: `${alpha}\0` },
    { ...projectRequest, scope: "unknown" },
  ]) {
    await assert.rejects(pinAgentCopyPreview(store, target), {
      name: "TypeError",
      message: "Pin agent copy preview target is invalid",
    });
  }
});
