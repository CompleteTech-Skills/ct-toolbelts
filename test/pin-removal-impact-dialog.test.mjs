import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinRemovalImpactDialog } from "../packages/picker/src/pin-removal-impact-dialog.ts";

const projectA = resolve("/synthetic/one/Project");
const projectB = resolve("/synthetic/two/Project");
const projectC = resolve("/synthetic/three/Other");
const pin = (agent, project) => ({ belt: "review", agent, project });

function fixture(initial) {
  let pins = initial.map((entry) => ({ ...entry }));
  const callbacks = [];
  const store = openPinStore({
    async read() {
      return JSON.stringify({ format: 1, pins });
    },
    async replace(next) {
      pins = JSON.parse(next).pins;
    },
  });
  return { store, callbacks, list: () => pins.map((entry) => ({ ...entry })) };
}

function values(action, extra = {}) {
  return { action: [action], ...extra };
}

test("previews effective impact for two agents and same-named project folders, then submits only the selected existing pin", async () => {
  const projectPin = pin("codex", projectA);
  const globalPin = pin("codex", null);
  const secondAgent = pin("pi", projectB);
  const alreadyRemoved = pin("pi", projectC);
  const data = fixture([projectPin, globalPin, secondAgent]);
  const dialog = await createPinRemovalImpactDialog({
    store: data.store,
    belt: "review",
    agents: ["codex", "pi"],
    projects: [
      { name: "First Project", path: projectA },
      { name: "Second Project", path: projectB },
    ],
    removals: [projectPin, alreadyRemoved],
    originPin: projectPin,
    onRemove: async (selection) => data.callbacks.push(selection),
    onCancel: async (origin) => ({
      title: "Manage pins",
      main: `Returned to ${origin.belt}`,
      announcement: null,
    }),
  });

  const page = await dialog.page();
  assert.match(page, /First Project/);
  assert.match(page, /Second Project/);
  assert.match(page, /codex/);
  assert.match(page, /pi/);
  assert.match(page, /every-session/i);
  assert.match(page, /project pin/i);
  assert.match(page, /already removed/i);
  assert.deepEqual(data.callbacks, []);
  assert.deepEqual(data.list(), [projectPin, globalPin, secondAgent]);

  const submitted = await dialog.actions["pin-removal-confirm"](
    values("pin-removal-confirm", {
      revision: [dialog.revision],
    }),
  );
  assert.match(submitted.main, /Removal submitted/);
  assert.deepEqual(data.callbacks, [projectPin]);
  assert.deepEqual(data.list(), [projectPin, globalPin, secondAgent]);
});

test("cancel returns to the originating pin", async () => {
  const target = pin("codex", projectA);
  const data = fixture([target]);
  const dialog = await createPinRemovalImpactDialog({
    store: data.store,
    belt: "review",
    agents: ["codex"],
    projects: [{ name: "First", path: projectA }],
    removals: [target],
    originPin: target,
    onRemove: async () => assert.fail("cancel must not submit"),
    onCancel: async (origin) => ({
      title: "Manage pins",
      main: JSON.stringify(origin),
      announcement: null,
    }),
  });
  const result = await dialog.actions["pin-removal-cancel"](
    values("pin-removal-cancel"),
  );
  assert.equal(result.main, JSON.stringify(target));
});

test("a changed pin set refreshes impact and requires a second confirmation; a removed proposal is never submitted", async () => {
  const target = pin("codex", projectA);
  const data = fixture([target]);
  const dialog = await createPinRemovalImpactDialog({
    store: data.store,
    belt: "review",
    agents: ["codex", "pi"],
    projects: [{ name: "First", path: projectA }],
    removals: [target],
    originPin: target,
    onRemove: async (selection) => data.callbacks.push(selection),
    onCancel: async () => ({
      title: "Manage pins",
      main: "Returned",
      announcement: null,
    }),
  });
  await data.store.pin({ belt: "review", madeIn: "pi", project: projectA });
  const stale = await dialog.actions["pin-removal-confirm"](
    values("pin-removal-confirm", {
      revision: [dialog.revision],
    }),
  );
  assert.match(stale.main, /changed.*revised impact/i);
  assert.deepEqual(data.callbacks, []);

  const fresh = await dialog.actions["pin-removal-confirm"](
    values("pin-removal-confirm", {
      revision: [dialog.revision],
    }),
  );
  assert.match(fresh.main, /Removal submitted/);
  assert.deepEqual(data.callbacks, [target]);
});

test("an originating pin removed while the preview is open is never submitted", async () => {
  const target = pin("codex", projectA);
  const data = fixture([target]);
  const dialog = await createPinRemovalImpactDialog({
    store: data.store,
    belt: "review",
    agents: ["codex"],
    projects: [{ name: "First", path: projectA }],
    removals: [target],
    originPin: target,
    onRemove: async (selection) => data.callbacks.push(selection),
    onCancel: async () => ({
      title: "Manage pins",
      main: "Returned",
      announcement: null,
    }),
  });
  await data.store.unpin(target);
  const refreshed = await dialog.actions["pin-removal-confirm"](
    values("pin-removal-confirm", {
      revision: [dialog.revision],
    }),
  );
  assert.match(refreshed.main, /changed.*revised impact/i);
  const refused = await dialog.actions["pin-removal-confirm"](
    values("pin-removal-confirm", {
      revision: [dialog.revision],
    }),
  );
  assert.match(refused.main, /already removed/i);
  assert.doesNotMatch(refused.main, /Submit removal/);
  assert.deepEqual(data.callbacks, []);
});
