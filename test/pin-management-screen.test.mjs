import test from "node:test";
import assert from "node:assert/strict";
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
        if (!pins.some((pin) => JSON.stringify(pin) === JSON.stringify(item))) {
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

function actionValues(action, values = {}) {
  return { action: [action], ...values };
}

test("renders current belt choices and labels each existing pin with its scope", async () => {
  const store = memoryStore([
    { belt: "same-belt", agent: "codex", project: "/project/a" },
    { belt: "same-belt", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "same-belt",
    madeIn: "claude-code",
    project: "/project/a",
  });
  const html = await screen.page();
  assert.match(html, /Originating agent: claude-code/);
  assert.match(html, /This project \(\/project\/a\)/);
  assert.match(html, /Every session/);
  assert.match(html, /Unpin same-belt for codex \(this project\)/);
  assert.match(html, /Unpin same-belt for codex \(every session\)/);
  assert.equal(
    (html.match(/name="action" value="pin-remove"/g) ?? []).length,
    2,
  );
});

test("saving explicitly selected other agent and reopening shows the saved pin", async () => {
  const store = memoryStore();
  const screen = createPinManagementScreen(store, {
    belt: "review-kit",
    madeIn: "codex",
    project: "/workspace/project",
  });
  const saved = await screen.actions["pin-save"](
    actionValues("pin-save", {
      scope: ["project"],
      alsoIn: ["pi"],
    }),
  );
  assert.deepEqual(store.pins, [
    { belt: "review-kit", agent: "codex", project: "/workspace/project" },
    { belt: "review-kit", agent: "pi", project: "/workspace/project" },
  ]);
  const reopened = await screen.page();
  assert.match(reopened, /review-kit — pi — this project/);
  assert.match(saved.main, /Pin saved\./);
});

test("normalizes the bound project for labels, saves, and removal messages", async () => {
  const store = memoryStore();
  const screen = createPinManagementScreen(store, {
    belt: "review-kit",
    madeIn: "codex",
    project: "/workspace/project/",
  });

  const page = await screen.page();
  assert.match(page, /This project \(\/workspace\/project\)/);
  await screen.actions["pin-save"]({ scope: ["project"] });
  assert.deepEqual(store.pins, [
    { belt: "review-kit", agent: "codex", project: "/workspace/project" },
  ]);
  assert.match(await screen.page(), /review-kit — codex — this project/);

  const removed = await screen.actions["pin-remove"]({
    pin: [JSON.stringify(["review-kit", "codex", "/workspace/project"])],
  });
  assert.match(removed.main, /Unpinned review-kit — codex — this project/);
});

test("rejects a non-absolute project context", () => {
  assert.throws(
    () =>
      createPinManagementScreen(memoryStore(), {
        belt: "review-kit",
        madeIn: "codex",
        project: "workspace/project",
      }),
    TypeError,
  );
});

test("removing one scope preserves the identical belt pin in the other scope", async () => {
  const store = memoryStore([
    { belt: "same-belt", agent: "codex", project: "/project/a" },
    { belt: "same-belt", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "same-belt",
    madeIn: "codex",
    project: "/project/a",
  });
  const page = await screen.page();
  assert.match(
    page,
    /name="pin" value="\[&quot;same-belt&quot;,&quot;codex&quot;,&quot;\/project\/a&quot;\]"/,
  );
  await screen.actions["pin-remove"]({
    pin: [JSON.stringify(["same-belt", "codex", "/project/a"])],
  });
  assert.deepEqual(store.pins, [
    { belt: "same-belt", agent: "codex", project: null },
  ]);
  assert.match(await screen.page(), /same-belt — codex — every session/);
});

test("unavailable project cannot widen a project choice to every session", async () => {
  const store = memoryStore();
  const screen = createPinManagementScreen(store, {
    belt: "safe-belt",
    madeIn: "codex",
    project: null,
  });
  const html = await screen.page();
  assert.match(html, /Project scope is unavailable/);
  assert.match(html, /This project \(unavailable\)/);
  await screen.actions["pin-save"]({ scope: ["project"] });
  assert.deepEqual(store.pins, []);
  await screen.actions["pin-save"]({ scope: ["every-session"] });
  assert.deepEqual(store.pins, [
    { belt: "safe-belt", agent: "codex", project: null },
  ]);
});

test("cancel leaves pins unchanged and rendered pin actions remain safely escaped", async () => {
  const store = memoryStore([
    { belt: "hostile<&", agent: "codex", project: null },
  ]);
  const screen = createPinManagementScreen(store, {
    belt: "new-belt",
    madeIn: "codex",
    project: "/project/a",
  });
  const before = await store.list();
  const cancel = await screen.actions["pin-cancel"]({});
  assert.equal(cancel.announcement, "No changes made.");
  assert.deepEqual(await store.list(), before);
  const view = await screen.actions["pin-remove"]({});
  assert.match(view.main, /Choose one existing pin to remove/);
  const html = await screen.page();
  assert.match(html, /hostile&lt;&amp; — codex — every session/);
  assert.doesNotMatch(html, /hostile<& — codex/);
});
