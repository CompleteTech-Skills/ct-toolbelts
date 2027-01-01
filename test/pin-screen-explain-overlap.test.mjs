import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";
import {
  explainPinRemovalAfter,
  explainPinRemovalPreview,
} from "../packages/picker/src/pin-screen-overlap.ts";

function memoryStore(initial = []) {
  const pins = initial.map((pin) => ({ ...pin }));
  const failListOn = new Set();
  const counts = { list: 0, pin: 0, unpin: 0, forSession: 0 };

  function sameProject(a, b) {
    if (a === null || b === null) return a === b;
    const left = resolve(a);
    const right = resolve(b);
    return process.platform === "win32"
      ? left.toLowerCase() === right.toLowerCase()
      : left === right;
  }

  return {
    pins,
    counts,
    failListCall(callNumber) {
      failListOn.add(callNumber);
    },
    async list() {
      counts.list += 1;
      if (failListOn.delete(counts.list)) {
        throw new Error("synthetic pin read failure");
      }
      return pins.map((pin) => ({ ...pin }));
    },
    async pin({ belt, project, madeIn, alsoIn = [] }) {
      counts.pin += 1;
      const result = [];
      for (const agent of [madeIn, ...alsoIn]) {
        const item = { belt, project, agent };
        if (
          !pins.some(
            (pin) =>
              pin.belt === item.belt &&
              pin.agent === item.agent &&
              sameProject(pin.project, item.project),
          )
        ) {
          pins.push(item);
        }
        result.push({ ...item });
      }
      return result;
    },
    async unpin(target) {
      counts.unpin += 1;
      const index = pins.findIndex(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === target.agent &&
          sameProject(pin.project, target.project),
      );
      if (index < 0) return false;
      pins.splice(index, 1);
      return true;
    },
    async forSession(agent, project) {
      counts.forSession += 1;
      const seen = new Set();
      const belts = [];
      for (const pin of pins) {
        if (pin.agent !== agent) continue;
        if (pin.project !== null && !sameProject(pin.project, project)) {
          continue;
        }
        if (!seen.has(pin.belt)) {
          seen.add(pin.belt);
          belts.push(pin.belt);
        }
      }
      return belts;
    },
  };
}

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

test("project and every-session overlap: deleting project first then every-session", async () => {
  const project = resolve("/workspace/app");
  const store = memoryStore([
    { belt: "shared-belt", agent: "codex", project },
    { belt: "shared-belt", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project,
  });

  const beforePage = await screen.page();
  assert.ok(
    beforePage.includes(
      `shared-belt will still start for codex in this project (${escapeHtml(project)}) via every session.`,
    ),
  );
  assert.ok(
    beforePage.includes(
      `shared-belt will still start for codex in this project (${escapeHtml(project)}) via this project (${escapeHtml(project)}).`,
    ),
  );

  const removeProject = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", project)],
  });
  assert.match(
    removeProject.main,
    /Unpinned shared-belt — codex — this project/,
  );
  assert.ok(
    removeProject.main.includes(
      `shared-belt will still start for codex in this project (${escapeHtml(project)}) via every session.`,
    ),
  );
  assert.match(
    removeProject.announcement ?? "",
    /will still start for codex.*via every session/,
  );
  assert.deepEqual(await store.forSession("codex", project), ["shared-belt"]);

  const removeEvery = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", null)],
  });
  assert.match(
    removeEvery.main,
    /Unpinned shared-belt — codex — every session/,
  );
  assert.ok(
    removeEvery.main.includes(
      `shared-belt will no longer start for codex in this project (${escapeHtml(project)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", project), []);
});

test("project and every-session overlap: deleting every-session first then project", async () => {
  const project = resolve("/workspace/app");
  const store = memoryStore([
    { belt: "shared-belt", agent: "codex", project },
    { belt: "shared-belt", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project,
  });

  const removeEvery = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", null)],
  });
  assert.match(
    removeEvery.main,
    /Unpinned shared-belt — codex — every session/,
  );
  assert.ok(
    removeEvery.main.includes(
      `shared-belt will still start for codex in this project (${escapeHtml(project)}) via this project (${escapeHtml(project)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", project), ["shared-belt"]);

  const removeProject = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", project)],
  });
  assert.match(
    removeProject.main,
    /Unpinned shared-belt — codex — this project/,
  );
  assert.ok(
    removeProject.main.includes(
      `shared-belt will no longer start for codex in this project (${escapeHtml(project)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", project), []);
});

test("similarly named project is not treated as an applicable overlap", async () => {
  const activeProject = resolve("/workspace/app");
  const similarProject = resolve("/workspace/app-docs");
  const store = memoryStore([
    { belt: "review-kit", agent: "codex", project: activeProject },
    { belt: "review-kit", agent: "codex", project: similarProject },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "review-kit",
    madeIn: "codex",
    project: activeProject,
  });

  const page = await screen.page();
  assert.ok(
    page.includes(
      `review-kit will no longer start for codex in this project (${escapeHtml(activeProject)}).`,
    ),
  );
  assert.ok(
    page.includes(
      `Does not affect codex in this project (${escapeHtml(activeProject)}); review-kit will still start there via this project (${escapeHtml(activeProject)}).`,
    ),
  );

  const removeSimilar = await screen.actions["pin-remove"]({
    pin: [pinKey("review-kit", "codex", similarProject)],
  });
  assert.ok(
    removeSimilar.main.includes(
      `Does not affect codex in this project (${escapeHtml(activeProject)}); review-kit will still start there via this project (${escapeHtml(activeProject)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", activeProject), [
    "review-kit",
  ]);

  const removeActive = await screen.actions["pin-remove"]({
    pin: [pinKey("review-kit", "codex", activeProject)],
  });
  assert.ok(
    removeActive.main.includes(
      `review-kit will no longer start for codex in this project (${escapeHtml(activeProject)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", activeProject), []);
});

test("no active project treats only every-session pins as applicable", async () => {
  const project = resolve("/workspace/app");
  const store = memoryStore([
    { belt: "global-kit", agent: "claude-code", project },
    { belt: "global-kit", agent: "claude-code", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "global-kit",
    madeIn: "claude-code",
    project: null,
  });

  const removeProject = await screen.actions["pin-remove"]({
    pin: [pinKey("global-kit", "claude-code", project)],
  });
  assert.match(
    removeProject.main,
    /Does not affect claude-code in a session with no active project; global-kit will still start there via every session\./,
  );
  assert.deepEqual(await store.forSession("claude-code", null), ["global-kit"]);

  const removeEvery = await screen.actions["pin-remove"]({
    pin: [pinKey("global-kit", "claude-code", null)],
  });
  assert.match(
    removeEvery.main,
    /global-kit will no longer start for claude-code in a session with no active project\./,
  );
  assert.deepEqual(await store.forSession("claude-code", null), []);
});

test("pins belonging to a different agent do not mask removal or report an effect", async () => {
  const project = resolve("/workspace/app");
  const store = memoryStore([
    { belt: "shared-belt", agent: "codex", project },
    { belt: "shared-belt", agent: "pi", project },
    { belt: "shared-belt", agent: "pi", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project,
  });

  const removeOtherAgent = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "pi", null)],
  });
  assert.ok(
    removeOtherAgent.main.includes(
      `Does not affect codex in this project (${escapeHtml(project)}); shared-belt will still start there via this project (${escapeHtml(project)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", project), ["shared-belt"]);
  assert.deepEqual(await store.forSession("pi", project), ["shared-belt"]);

  const removeActiveAgent = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", project)],
  });
  assert.ok(
    removeActiveAgent.main.includes(
      `shared-belt will no longer start for codex in this project (${escapeHtml(project)}).`,
    ),
  );
  assert.deepEqual(await store.forSession("codex", project), []);
  assert.deepEqual(await store.forSession("pi", project), ["shared-belt"]);
});

test("refreshed read failure after removal reports an explicit unknown state", async () => {
  const project = resolve("/workspace/app");
  const store = memoryStore([
    { belt: "shared-belt", agent: "codex", project },
    { belt: "shared-belt", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project,
  });

  // First list call reads pins before unpin; second refreshes after unpin.
  store.failListCall(2);
  const removed = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", project)],
  });

  assert.match(removed.main, /Unpinned shared-belt — codex — this project/);
  assert.ok(
    removed.main.includes(
      `Whether shared-belt will still start for codex in this project (${escapeHtml(project)}) is unknown because saved pins could not be read.`,
    ),
  );
  assert.doesNotMatch(removed.main, /will no longer start/);
  assert.doesNotMatch(removed.main, /via every session|via this project/);
  assert.match(
    removed.announcement ?? "",
    /unknown because saved pins could not be read/i,
  );
  assert.match(removed.main, /unavailable/i);
  assert.deepEqual(store.counts, {
    list: 2,
    pin: 0,
    unpin: 1,
    forSession: 0,
  });
});

test("failure before removal leaves pins unchanged and does not claim removal", async () => {
  const project = resolve("/workspace/app");
  const initial = [{ belt: "shared-belt", agent: "codex", project }];
  const store = memoryStore(initial);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project,
  });

  store.failListCall(1);
  const result = await screen.actions["pin-remove"]({
    pin: [pinKey("shared-belt", "codex", project)],
  });

  assert.match(result.main, /no pin was removed/i);
  assert.doesNotMatch(result.main, /Unpinned/);
  assert.deepEqual(store.pins, initial);
  assert.deepEqual(store.counts, {
    list: 1,
    pin: 0,
    unpin: 0,
    forSession: 0,
  });
});

test("overlap helpers return structured statuses without mutating input arrays", () => {
  const project = resolve("/workspace/app");
  const pins = [
    { belt: "alpha", agent: "codex", project },
    { belt: "alpha", agent: "codex", project: null },
  ];
  const snapshot = structuredClone(pins);

  const preview = explainPinRemovalPreview(pins, pins[0], {
    madeIn: "codex",
    project,
  });
  assert.equal(preview.status, "still-starts");
  assert.equal(preview.stillStarts, true);
  assert.deepEqual(preview.remainingScopes, ["every-session"]);
  assert.deepEqual(pins, snapshot);

  const afterUnknown = explainPinRemovalAfter(null, pins[0], {
    madeIn: "codex",
    project,
  });
  assert.equal(afterUnknown.status, "unknown");
  assert.equal(afterUnknown.stillStarts, null);
  assert.deepEqual(afterUnknown.remainingScopes, []);
});
