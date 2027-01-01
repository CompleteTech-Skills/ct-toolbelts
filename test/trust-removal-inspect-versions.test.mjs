import test from "node:test";
import assert from "node:assert/strict";
import { listTrust } from "../packages/core/src/trust-settings.ts";
import {
  createTrustRemovalScreen,
  TRUST_INSPECT_ACTION,
  TRUST_INSPECT_CANCEL_ACTION,
  TRUST_REMOVE_ACTION,
} from "../packages/picker/src/trust-removal-screen.ts";
import { startPicker } from "../packages/picker/src/picker-server.ts";

const saved = (grant, label = grant.scopeId) => ({
  grant,
  label,
  savedAt: "2026-12-30T00:00:00Z",
});

const grant = (overrides = {}) => ({
  valid: true,
  scope: "provider",
  scopeId: "provider:one",
  setting: "never-ask",
  operations: ["load", "download"],
  observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
  ...overrides,
});

function memoryStore(initial) {
  let state = structuredClone(initial);
  let updates = 0;
  return {
    store: {
      async read() {
        return structuredClone(state);
      },
      async update(change) {
        updates += 1;
        state = change(state);
        return structuredClone(state);
      },
    },
    replace(next) {
      state = structuredClone(next);
    },
    get updates() {
      return updates;
    },
  };
}

const inspect = (screen, key) =>
  screen.actions[TRUST_INSPECT_ACTION]({ key: [key] });

test("inspection shows removed versions, duplicate observations, retention locations and operations without writes", async () => {
  const initial = {
    grants: [
      saved(
        grant({
          itemId: "skill:alpha",
          approvedVersion: "v1",
          observedVersions: [
            { itemId: "skill:alpha", version: "v1" },
            { itemId: "skill:alpha", version: "v1" },
            { itemId: "skill:alpha", version: "v2" },
          ],
        }),
        "Shared label",
      ),
      saved(
        grant({
          scope: "provider",
          scopeId: "provider:overlap",
          operations: ["load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
      saved(
        grant({
          scope: "source",
          scopeId: "source:elsewhere",
          operations: ["download", "load"],
          observedVersions: [{ itemId: "skill:alpha", version: "v1" }],
        }),
      ),
    ],
    organizations: [],
  };
  const memory = memoryStore(initial);
  const screen = createTrustRemovalScreen(memory.store);
  const selected = listTrust(initial).find(
    (row) => row.scopeId === "provider:one",
  );
  assert.ok(selected);
  const list = await screen.page();
  assert.match(list, /name="action" value="trust-inspect"/);
  assert.match(list, /name="action" value="trust-remove"/);

  const details = await inspect(screen, selected.key);
  assert.match(details.main, /Observed version impact/);
  assert.match(details.main, /skill:alpha.*v1/);
  assert.match(details.main, /2 observations/);
  assert.match(details.main, /still recorded by valid entries elsewhere/);
  assert.match(details.main, /provider:overlap.*load/);
  assert.match(details.main, /source:elsewhere.*download, load/);
  assert.match(details.main, /v2/);
  assert.match(details.main, /No other valid entry records this version/);
  assert.equal(memory.updates, 0);

  await screen.actions[TRUST_INSPECT_CANCEL_ACTION]({ key: [selected.key] });
  assert.equal(memory.updates, 0);
});

test("invalid entries give no coverage but their version records will be deleted", async () => {
  const initial = {
    grants: [saved(grant({ valid: false }))],
    organizations: [],
  };
  const memory = memoryStore(initial);
  const screen = createTrustRemovalScreen(memory.store);
  const selected = listTrust(initial)[0];
  const list = await screen.page();
  assert.match(list, /invalid/);
  assert.match(list, /skill:alpha.*v1/);
  const details = await inspect(screen, selected.key);
  assert.match(details.main, /invalid and gives no valid coverage/);
  assert.match(details.main, /delete its listed observed version records/);
  assert.equal(memory.updates, 0);
  await screen.actions[TRUST_REMOVE_ACTION]({ key: [selected.key] });
  assert.equal((await memory.store.read()).grants.length, 0);
});

test("invalid observations elsewhere are not described as valid coverage", async () => {
  const initial = {
    grants: [
      saved(grant()),
      saved(grant({ valid: false, scopeId: "provider:two" })),
    ],
    organizations: [],
  };
  const memory = memoryStore(initial);
  const screen = createTrustRemovalScreen(memory.store);
  const selected = listTrust(initial).find(
    (row) => row.scopeId === "provider:one",
  );
  const details = await inspect(screen, selected.key);
  assert.match(details.main, /No other valid entry records this version/);
  assert.doesNotMatch(details.main, /no longer be recorded elsewhere/);
  assert.equal(memory.updates, 0);
  await screen.actions[TRUST_REMOVE_ACTION]({ key: [selected.key] });
  const remaining = await memory.store.read();
  assert.deepEqual(remaining.grants[0].grant.observedVersions, [
    { itemId: "skill:alpha", version: "v1" },
  ]);
});

test("stale exact row returns to current list instead of previewing a namesake", async () => {
  const original = { grants: [saved(grant(), "Same")], organizations: [] };
  const memory = memoryStore(original);
  const screen = createTrustRemovalScreen(memory.store);
  const oldKey = listTrust(original)[0].key;
  memory.replace({
    grants: [
      saved(
        grant({ observedVersions: [{ itemId: "skill:other", version: "v9" }] }),
        "Same",
      ),
    ],
    organizations: [],
  });
  const result = await inspect(screen, oldKey);
  assert.match(result.main, /entry is no longer present/i);
  assert.doesNotMatch(result.main, /Observed version impact/);
  assert.match(result.main, /skill:other/);
  assert.equal(memory.updates, 0);
});

test("describes recorded versions accurately when an explicit approval remains", async () => {
  const initial = {
    grants: [
      saved(grant({ scope: "provider", scopeId: "provider:observed" })),
      saved(
        grant({
          scope: "skill",
          scopeId: "skill:alpha",
          setting: "one-time",
          itemId: "skill:alpha",
          approvedVersion: "v1",
          observedVersions: [],
        }),
      ),
    ],
    organizations: [],
  };
  const memory = memoryStore(initial);
  const screen = createTrustRemovalScreen(memory.store);
  const selected = listTrust(initial).find(
    (row) => row.scopeId === "provider:observed",
  );
  assert.ok(selected);

  const details = await inspect(screen, selected.key);
  assert.match(details.main, /versions were recorded on this row/);
  assert.doesNotMatch(details.main, /would lose coverage/);
  assert.match(details.main, /Explicit approval remains at: skill skill:alpha/);
  assert.equal(memory.updates, 0);
});

test("temporary read failure returns an error list and a later inspection uses a fresh snapshot", async () => {
  const state = { grants: [saved(grant())], organizations: [] };
  let fail = true;
  let updates = 0;
  const store = {
    async read() {
      if (fail) {
        fail = false;
        throw new Error("temporary read failure");
      }
      return structuredClone(state);
    },
    async update() {
      updates += 1;
      throw new Error("inspection must not write");
    },
  };
  const screen = createTrustRemovalScreen(store);
  const key = listTrust(state)[0].key;
  const failed = await inspect(screen, key);
  assert.match(failed.main, /could not be read/i);
  const details = await inspect(screen, key);
  assert.match(details.main, /Observed version impact/);
  assert.equal(updates, 0);
});

test("rendered inspect and remove forms submit independently through the picker server", async (t) => {
  const state = { grants: [saved(grant())], organizations: [] };
  const memory = memoryStore(state);
  const controller = new AbortController();
  const picker = await startPicker(createTrustRemovalScreen(memory.store), {
    sessionEnded: controller.signal,
  });
  t.after(async () => {
    controller.abort();
    await picker.close();
  });

  const launch = await fetch(picker.url, { redirect: "manual" });
  assert.equal(launch.status, 303);
  const cookie = launch.headers.get("set-cookie").split(";")[0];
  const origin = new URL(picker.url).origin;
  const response = await fetch(`${origin}/`, { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const html = await response.text();
  const forms = [
    ...html.matchAll(
      /<form method="post" action="\/action">([\s\S]*?)<\/form>/g,
    ),
  ];
  const formFor = (action) => {
    const found = forms.find(([, body]) =>
      body.includes(`name="action" value="${action}"`),
    );
    assert.ok(found, `rendered ${action} form`);
    return new URLSearchParams(
      [
        ...found[1].matchAll(
          /<input type="hidden" name="([^"]+)" value="([^"]*)">/g,
        ),
      ].map(([, name, value]) => [
        name,
        value.replaceAll("&quot;", '"').replaceAll("&amp;", "&"),
      ]),
    );
  };
  const inspectForm = formFor(TRUST_INSPECT_ACTION);
  const removeForm = formFor(TRUST_REMOVE_ACTION);
  assert.equal(inspectForm.getAll("action").length, 1);
  assert.equal(inspectForm.getAll("key").length, 1);
  assert.equal(removeForm.getAll("action").length, 1);
  assert.equal(removeForm.getAll("key").length, 1);

  const post = (body) =>
    fetch(`${origin}/action`, {
      method: "POST",
      headers: {
        Cookie: cookie,
        Origin: origin,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
  const inspected = await post(inspectForm);
  assert.equal(inspected.status, 200);
  assert.match((await inspected.json()).main, /Observed version impact/);
  assert.equal(memory.updates, 0);

  const removed = await post(removeForm);
  assert.equal(removed.status, 200);
  assert.match((await removed.json()).main, /Removed provider:one/);
  assert.equal(memory.updates, 1);
});
