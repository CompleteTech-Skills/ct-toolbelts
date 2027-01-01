import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const project = resolve("/synthetic/review-project");
const context = { belt: "review-kit", madeIn: "codex", project };
const local = { belt: context.belt, agent: "codex", project };
const everySession = { ...local, project: null };
const shared = { ...local, agent: "pi" };

function key(pin) {
  return JSON.stringify([pin.belt, pin.agent, pin.project]);
}

function memoryStore(pins, failure, failRefresh = false) {
  const calls = [];
  let contents = JSON.stringify({ format: 1, pins });
  let failRead = false;
  const backing = openPinStore({
    async read() {
      if (failRead) {
        failRead = false;
        throw new Error("synthetic read detail");
      }
      return contents;
    },
    async replace(next) {
      failRead = failRefresh;
      if (failure === "before") throw new Error("synthetic write detail");
      contents = next;
      if (failure === "after") throw new Error("synthetic write detail");
    },
  });
  return {
    calls,
    async list() {
      calls.push("list");
      return backing.list();
    },
    async pin(options) {
      calls.push(["pin", structuredClone(options)]);
      return backing.pin(options);
    },
    async unpin(target) {
      calls.push(["unpin", structuredClone(target)]);
      return backing.unpin(target);
    },
  };
}

function assertRows(html, expected) {
  const labels = Array.from(
    html.matchAll(/<span>([^<]*)<\/span>/g),
    (m) => m[1],
  );
  assert.deepEqual(
    labels,
    expected.map(
      ({ belt, agent, project }) =>
        `${belt} — ${agent} — ${project === null ? "every session" : `this project (${project})`}`,
    ),
  );
  assert.equal(
    (html.match(/value="pin-remove"/g) ?? []).length,
    expected.length,
  );
}

function assertFeedback(update, request, listing) {
  assert.equal(update.announcement, `${request} ${listing}`);
  assert.ok(update.main.includes(`>${request}</p>`), update.main);
  assert.ok(update.main.includes(`>${listing}</p>`), update.main);
  assert.doesNotMatch(
    update.main,
    /Pin saved\.|Unpinned |no pin was (saved|removed)|synthetic (read|write) detail/i,
  );
}

const saveRequest =
  "Could not confirm the request to pin review-kit for codex and pi (this project).";
const removeRequest =
  "Could not confirm the request to unpin review-kit for codex (this project).";
const saveCall = ["pin", { ...context, alsoIn: ["pi"] }];
const removeCall = ["unpin", local];

for (const failure of ["before", "after"]) {
  test(`project save rejects ${failure} writing and reports each selected agent at that scope`, async () => {
    // A global pin for codex and an existing project pin for pi are independent.
    const store = memoryStore([everySession, shared], failure);
    const screen = createPinManagementScreen(store, context);
    const update = await screen.actions["pin-save"]({
      scope: ["project"],
      alsoIn: ["pi"],
    });
    assertFeedback(
      update,
      saveRequest,
      failure === "before"
        ? "The latest list includes this pin for pi and has no matching pin for codex."
        : "The latest list includes this pin for codex and pi.",
    );
    assertRows(
      update.main,
      failure === "before"
        ? [everySession, shared]
        : [everySession, shared, local],
    );
    assert.deepEqual(store.calls, [saveCall, "list"]);
  });

  test(`every-session save rejects ${failure} writing without changing project pins`, async () => {
    const store = memoryStore([local], failure);
    const screen = createPinManagementScreen(store, context);
    const update = await screen.actions["pin-save"]({
      scope: ["every-session"],
    });
    assertFeedback(
      update,
      "Could not confirm the request to pin review-kit for codex (every session).",
      failure === "before"
        ? "The latest list has no matching pin for codex."
        : "The latest list includes this pin for codex.",
    );
    assertRows(
      update.main,
      failure === "before" ? [local] : [local, everySession],
    );
    assert.deepEqual(store.calls, [
      ["pin", { ...context, project: null, alsoIn: [] }],
      "list",
    ]);
  });

  test(`removal rejects ${failure} writing and leaves the other scope and agent alone`, async () => {
    const store = memoryStore([local, everySession, shared], failure);
    const screen = createPinManagementScreen(store, context);
    const update = await screen.actions["pin-remove"]({ pin: [key(local)] });
    assertFeedback(
      update,
      removeRequest,
      failure === "before"
        ? "The latest list includes this pin for codex."
        : "The latest list has no matching pin for codex.",
    );
    assertRows(
      update.main,
      failure === "before"
        ? [local, everySession, shared]
        : [everySession, shared],
    );
    assert.deepEqual(store.calls, ["list", removeCall, "list"]);
  });
}

test("a rejected unpin can leave an empty list for a different belt and agent", async () => {
  const target = { belt: "other-kit", agent: "pi", project: null };
  const store = memoryStore([target], "after");
  const screen = createPinManagementScreen(store, context);
  const update = await screen.actions["pin-remove"]({ pin: [key(target)] });
  assertFeedback(
    update,
    "Could not confirm the request to unpin other-kit for pi (every session).",
    "The latest list has no matching pin for pi.",
  );
  assert.match(update.main, /No pins saved\./);
  assertRows(update.main, []);
  assert.deepEqual(store.calls, ["list", ["unpin", target], "list"]);
});

for (const action of ["pin-save", "pin-remove"]) {
  test(`${action} rejects after writing and the refresh fails, then reopening only reads`, async () => {
    const saving = action === "pin-save";
    const store = memoryStore(
      saving ? [everySession] : [local, everySession, shared],
      "after",
      true,
    );
    const screen = createPinManagementScreen(store, context);
    const update = await screen.actions[action](
      saving ? { scope: ["project"], alsoIn: ["pi"] } : { pin: [key(local)] },
    );
    assertFeedback(
      update,
      saving ? saveRequest : removeRequest,
      "Saved pins are unavailable right now. This does not mean there are no pins. Reopen the screen to read the current list.",
    );
    assert.doesNotMatch(update.main, /No pins saved\.|The latest list/);
    assertRows(update.main, []);
    const expected = saving ? [saveCall, "list"] : ["list", removeCall, "list"];
    assert.deepEqual(store.calls, expected);

    const reopened = await screen.page();
    assert.doesNotMatch(
      reopened,
      /unavailable|Could not confirm|Pin saved\.|Unpinned /,
    );
    assertRows(
      reopened,
      saving ? [everySession, local, shared] : [everySession, shared],
    );
    assert.deepEqual(store.calls, [...expected, "list"]);
  });
}

test("a missing project and a stale removal target never write to the every-session pin", async () => {
  const store = memoryStore([everySession], "after");
  const screen = createPinManagementScreen(store, {
    ...context,
    project: null,
  });
  const save = await screen.actions["pin-save"]({ scope: ["project"] });
  assert.match(save.announcement, /Project scope is unavailable/);
  const remove = await screen.actions["pin-remove"]({ pin: [key(local)] });
  assert.match(remove.announcement, /That pin is no longer available/);
  assertRows(remove.main, [everySession]);
  assert.deepEqual(store.calls, ["list", "list", "list"]);
});

test("a concurrent removal between lookup and unpin leaves the request unconfirmed", async () => {
  const store = memoryStore([everySession]);
  const list = store.list;
  // Only the lookup still sees the project pin. The store returns false for unpin.
  store.list = async () => {
    store.list = list;
    return [local, ...(await list())];
  };
  const screen = createPinManagementScreen(store, context);
  const update = await screen.actions["pin-remove"]({ pin: [key(local)] });
  assertFeedback(
    update,
    removeRequest,
    "The latest list has no matching pin for codex.",
  );
  assertRows(update.main, [everySession]);
  assert.deepEqual(store.calls, ["list", removeCall, "list"]);
});
