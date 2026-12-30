import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

function memoryStore(initial = []) {
  const pins = initial.map((pin) => ({ ...pin }));
  return {
    pins,
    async list() {
      return pins.map((pin) => ({ ...pin }));
    },
    async pin({ belt, project, madeIn, alsoIn = [] }) {
      const result = [];
      for (const agent of [madeIn, ...alsoIn]) {
        const item = { belt, project, agent };
        if (
          !pins.some(
            (pin) =>
              pin.belt === item.belt &&
              pin.agent === item.agent &&
              pin.project === item.project,
          )
        ) {
          pins.push(item);
        }
        result.push(item);
      }
      return result;
    },
    async unpin(target) {
      const index = pins.findIndex(
        (pin) =>
          pin.belt === target.belt &&
          pin.agent === target.agent &&
          pin.project === target.project,
      );
      if (index < 0) return false;
      pins.splice(index, 1);
      return true;
    },
    async forSession() {
      return [];
    },
  };
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

function extractHiddenPinValues(html) {
  const values = [];
  const pattern = /name="pin" value="([^"]*)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    values.push(match[1].replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  return values;
}

test("mutating caller context after rendering keeps saved pin and view bound to original tuple", async () => {
  const projectA = resolve("scope-binding-project-a");
  const projectB = resolve("scope-binding-project-b");
  const store = memoryStore();
  const context = {
    belt: "original-belt",
    madeIn: "codex",
    project: projectA,
  };

  const screen = createPinManagementScreen(store, context);
  const initialHtml = await screen.page();
  assert.ok(initialHtml.includes("original-belt"));
  assert.ok(initialHtml.includes("Originating agent: codex"));
  assert.ok(initialHtml.includes(`This project (${escapeHtml(projectA)})`));

  context.belt = "mutated-belt";
  context.madeIn = "pi";
  context.project = projectB;

  const afterMutationHtml = await screen.page();
  assert.ok(afterMutationHtml.includes("original-belt"));
  assert.ok(afterMutationHtml.includes("Originating agent: codex"));
  assert.ok(
    afterMutationHtml.includes(`This project (${escapeHtml(projectA)})`),
  );
  assert.ok(!afterMutationHtml.includes("mutated-belt"));
  assert.ok(!afterMutationHtml.includes("Originating agent: pi"));
  assert.ok(!afterMutationHtml.includes(escapeHtml(projectB)));

  const saved = await screen.actions["pin-save"]({
    scope: ["project"],
  });
  assert.match(saved.main, /Pin saved\./);
  assert.deepEqual(store.pins, [
    { belt: "original-belt", agent: "codex", project: projectA },
  ]);
});

test("mutating null project context after rendering does not enable project scope", async () => {
  const projectA = resolve("scope-binding-late-project");
  const store = memoryStore();
  const context = {
    belt: "global-only",
    madeIn: "claude-code",
    project: null,
  };

  const screen = createPinManagementScreen(store, context);
  await screen.page();

  context.belt = "wrong-belt";
  context.madeIn = "codex";
  context.project = projectA;

  const refused = await screen.actions["pin-save"]({
    scope: ["project"],
  });
  assert.match(
    refused.main,
    /Project scope is unavailable; no pin was saved\./,
  );
  assert.deepEqual(store.pins, []);

  const saved = await screen.actions["pin-save"]({
    scope: ["every-session"],
    alsoIn: ["antigravity"],
  });
  assert.match(saved.main, /Pin saved\./);
  assert.deepEqual(store.pins, [
    { belt: "global-only", agent: "claude-code", project: null },
    { belt: "global-only", agent: "antigravity", project: null },
  ]);
});

test("keeps every-session and explicitly selected additional agents distinct", async () => {
  const projectA = resolve("scope-binding-distinct-a");
  const store = memoryStore();
  const context = {
    belt: "review-kit",
    madeIn: "codex",
    project: projectA,
  };

  const screen = createPinManagementScreen(store, context);
  await screen.actions["pin-save"]({
    scope: ["project"],
  });
  await screen.actions["pin-save"]({
    scope: ["every-session"],
    alsoIn: ["pi"],
  });

  assert.deepEqual(store.pins, [
    { belt: "review-kit", agent: "codex", project: projectA },
    { belt: "review-kit", agent: "codex", project: null },
    { belt: "review-kit", agent: "pi", project: null },
  ]);
});

test("renders distinct removal labels across projects and removes only the targeted row", async () => {
  const projectA = resolve("scope-binding-row-a");
  const projectB = resolve("scope-binding-row-b");
  const projectC = resolve("scope-binding-row-c");

  const pinA = { belt: "shared-belt", agent: "codex", project: projectA };
  const pinB = { belt: "shared-belt", agent: "codex", project: projectB };
  const pinC = { belt: "shared-belt", agent: "codex", project: projectC };
  const pinEvery = { belt: "shared-belt", agent: "codex", project: null };

  const store = memoryStore([pinA, pinB, pinC, pinEvery]);
  const screen = createPinManagementScreen(store, {
    belt: "shared-belt",
    madeIn: "codex",
    project: projectA,
  });

  const html = await screen.page();
  assert.ok(
    html.includes(
      `shared-belt — codex — this project (${escapeHtml(projectA)})`,
    ),
  );
  assert.ok(
    html.includes(
      `shared-belt — codex — other project (${escapeHtml(projectB)})`,
    ),
  );
  assert.ok(
    html.includes(
      `shared-belt — codex — other project (${escapeHtml(projectC)})`,
    ),
  );
  assert.ok(html.includes("shared-belt — codex — every session"));

  assert.ok(html.includes("Unpin shared-belt for codex (this project)"));
  assert.ok(
    html.includes(
      `Unpin shared-belt for codex (other project: ${escapeHtml(projectB)})`,
    ),
  );
  assert.ok(
    html.includes(
      `Unpin shared-belt for codex (other project: ${escapeHtml(projectC)})`,
    ),
  );
  assert.ok(html.includes("Unpin shared-belt for codex (every session)"));

  const hiddenPins = extractHiddenPinValues(html);
  assert.deepEqual(hiddenPins, [
    pinKey(pinA.belt, pinA.agent, pinA.project),
    pinKey(pinB.belt, pinB.agent, pinB.project),
    pinKey(pinC.belt, pinC.agent, pinC.project),
    pinKey(pinEvery.belt, pinEvery.agent, pinEvery.project),
  ]);

  const removedB = await screen.actions["pin-remove"]({
    pin: [hiddenPins[1]],
  });
  assert.ok(
    removedB.main.includes(
      `Unpinned shared-belt — codex — other project (${escapeHtml(projectB)}).`,
    ),
  );
  assert.deepEqual(store.pins, [pinA, pinC, pinEvery]);

  const removedA = await screen.actions["pin-remove"]({
    pin: [hiddenPins[0]],
  });
  assert.ok(
    removedA.main.includes(
      `Unpinned shared-belt — codex — this project (${escapeHtml(projectA)}).`,
    ),
  );
  assert.deepEqual(store.pins, [pinC, pinEvery]);

  const removedEvery = await screen.actions["pin-remove"]({
    pin: [hiddenPins[3]],
  });
  assert.ok(
    removedEvery.main.includes("Unpinned shared-belt — codex — every session."),
  );
  assert.deepEqual(store.pins, [pinC]);
});

test("labels project pins as other project when screen has no current project", async () => {
  const projectA = resolve("scope-binding-no-current-a");
  const store = memoryStore([
    { belt: "solo-belt", agent: "pi", project: projectA },
    { belt: "solo-belt", agent: "pi", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "solo-belt",
    madeIn: "pi",
    project: null,
  });

  const html = await screen.page();
  assert.ok(
    html.includes(`solo-belt — pi — other project (${escapeHtml(projectA)})`),
  );
  assert.ok(
    html.includes(
      `Unpin solo-belt for pi (other project: ${escapeHtml(projectA)})`,
    ),
  );
  assert.ok(html.includes("solo-belt — pi — every session"));
});

test("rejects invalid context values at creation time", () => {
  const store = memoryStore();
  assert.throws(
    () =>
      createPinManagementScreen(store, {
        belt: "b",
        madeIn: "unknown-agent",
        project: null,
      }),
    TypeError,
  );
  assert.throws(
    () =>
      createPinManagementScreen(store, {
        belt: "b",
        madeIn: "codex",
        project: undefined,
      }),
    TypeError,
  );
});
