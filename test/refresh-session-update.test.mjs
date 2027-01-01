import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createSessionUpdateDialog } from "../packages/picker/src/refresh-session-update.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";

const ref = (id, kind = "skill") => ({ kind, id });
const skill = (
  name,
  path,
  commit = "a".repeat(40),
  repo = "github.com/example-org/sample-skills",
) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit,
});
const tool = (name, fingerprint, packageName = "npm:@example/tools@1.0.0") => ({
  kind: "tool",
  server: "example",
  package: packageName,
  tools: [
    { name, fingerprint: `sha256:${fingerprint.repeat(64).slice(0, 64)}` },
  ],
});
const base = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "A sample belt.",
  license: "CC-BY-4.0",
  items: [skill("base", "skills/base")],
};
const itemEvent = (type, item) =>
  type === "load"
    ? { type, item, cause: "user", time: "2026-12-30T10:00:00.000Z", round: 1 }
    : { type, item, time: "2026-12-30T10:00:01.000Z", round: 1 };

function fixture() {
  let seq = 0;
  const entries = new Map();
  let writes = 0;
  let replaceCalls = 0;
  const original = {
    id: "library-original",
    origin: "imported",
    storedAt: "2026-12-30T10:00:00.000Z",
    name: base.name,
    version: base.version,
    text: JSON.stringify(base, null, 2),
  };
  entries.set(original.id, original);
  const library = {
    async get(id) {
      const value = entries.get(id);
      return value && { ...value };
    },
    async put(text, origin) {
      writes++;
      const parsed = readBelt(text, "portable");
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const existing = [...entries.values()].find(
        (entry) => entry.name === parsed.belt.name,
      );
      if (existing) return { status: "exists", entry: { ...existing } };
      const entry = {
        id: `saved-${++seq}`,
        origin,
        storedAt: original.storedAt,
        name: parsed.belt.name,
        version: parsed.belt.version,
        text,
      };
      entries.set(entry.id, entry);
      return { status: "stored", entry };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      replaceCalls++;
      const current = entries.get(id);
      if (!current || current.text !== expectedText)
        return { status: "changed" };
      const parsed = readBelt(text, "portable");
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const entry = { ...current, origin, version: parsed.belt.version, text };
      entries.set(id, entry);
      return { status: "stored", entry };
    },
  };
  const a = ref("a");
  const b = ref("b");
  return {
    entries,
    original,
    library,
    get writes() {
      return writes;
    },
    get replaceCalls() {
      return replaceCalls;
    },
    session: {
      events: [itemEvent("load", a)],
      beltItems: [],
      candidates: [{ ref: a, item: skill("added", "skills/added") }],
    },
    a,
    b,
  };
}

function promptChoice(choice, name = "sample-belt-copy") {
  return { action: [UPDATE_BELT_ACTION], choice: [choice], name: [name] };
}

function dialogFor(f, prompt, beltItems = []) {
  return createSessionUpdateDialog({
    library: f.library,
    loaded: { id: f.original.id, version: f.original.version },
    beltItems,
    getSession: () => f.session,
    prompt,
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const status of ["no-gains", "missing-metadata"]) {
  test(`opening retries a ${status} result when the session changes during the library read`, async () => {
    const f = fixture();
    if (status === "no-gains") f.session = { ...f.session, events: [] };
    else f.session = { ...f.session, candidates: [] };
    const entered = deferred();
    const release = deferred();
    const get = f.library.get;
    let reads = 0;
    f.library.get = async (id) => {
      if (++reads === 1) {
        entered.resolve();
        await release.promise;
      }
      return get(id);
    };
    let prompts = 0;
    const pending = dialogFor(f, () => {
      prompts++;
      return null;
    }).present();
    await entered.promise;
    f.session = fixture().session;
    release.resolve();

    const result = await pending;
    assert.equal(result.status, "cancelled");
    assert.equal(prompts, 1);
    assert.ok(reads >= 2);
  });
}

for (const status of ["no-gains", "missing-metadata"]) {
  test(`submission retries a ${status} result when the session changes during the library read`, async () => {
    const f = fixture();
    const next = ref("b");
    const entered = deferred();
    const release = deferred();
    const get = f.library.get;
    let reads = 0;
    f.library.get = async (id) => {
      if (++reads === 2) {
        entered.resolve();
        await release.promise;
        f.session =
          status === "no-gains"
            ? {
                ...f.session,
                events: [itemEvent("load", next)],
                candidates: [
                  {
                    ref: next,
                    item: skill("newly-added", "skills/newly-added"),
                  },
                ],
              }
            : {
                ...f.session,
                candidates: [
                  {
                    ref: next,
                    item: skill("newly-added", "skills/newly-added"),
                  },
                ],
              };
      }
      return get(id);
    };
    let prompts = 0;
    const pending = dialogFor(f, () => {
      prompts++;
      if (prompts === 1) return promptChoice("update");
      return null;
    }).present();
    await entered.promise;
    f.session =
      status === "no-gains"
        ? { ...f.session, events: [] }
        : { ...f.session, events: [itemEvent("load", next)], candidates: [] };
    release.resolve();

    const result = await pending;
    assert.equal(result.status, "cancelled");
    assert.equal(prompts, 2);
    assert.ok(reads >= 3);
  });
}

test("candidate changes are detected when session and offer belt baselines differ", async () => {
  const f = fixture();
  f.session = {
    ...f.session,
    beltItems: [f.a],
  };
  let prompts = 0;
  const result = await dialogFor(f, async () => {
    prompts++;
    if (prompts === 1) {
      f.session = {
        ...f.session,
        candidates: [
          {
            ref: f.a,
            item: skill("added", "skills/added", "b".repeat(40)),
          },
        ],
      };
    }
    return promptChoice("update");
  }).present();

  assert.equal(result.status, "updated");
  assert.equal(prompts, 2);
  const stored = readBelt(
    (await f.library.get(f.original.id)).text,
    "portable",
  );
  assert.equal(stored.ok, true);
  assert.equal(stored.belt.items[1].commit, "b".repeat(40));
});

test("session changes during the library read refresh the offer before saving", async () => {
  const f = fixture();
  let finishRead;
  let readStarted;
  const firstRead = new Promise((resolve) => {
    finishRead = resolve;
  });
  const started = new Promise((resolve) => {
    readStarted = resolve;
  });
  const getEntry = f.library.get.bind(f.library);
  let reads = 0;
  f.library.get = (id) => {
    if (++reads !== 1) return getEntry(id);
    readStarted();
    return firstRead;
  };

  let prompts = 0;
  const pending = dialogFor(f, (_view, offer) => {
    prompts++;
    if (prompts === 1) assert.deepEqual(offer.gained, ["added"]);
    else assert.deepEqual(offer.gained, ["added", "bee"]);
    return promptChoice("update");
  }).present();

  await started;
  f.session.events.push(itemEvent("load", f.b));
  f.session.candidates.push({
    ref: f.b,
    item: skill("bee", "skills/bee"),
  });
  finishRead(await getEntry(f.original.id));

  const result = await pending;
  assert.equal(result.status, "updated");
  assert.equal(prompts, 2);
  const stored = readBelt((await getEntry(f.original.id)).text, "portable");
  assert.equal(stored.ok, true);
  assert.deepEqual(
    stored.belt.items.map((item) => item.name),
    ["base", "added", "bee"],
  );
});

test("session changes during the submit-time library read refresh before saving", async () => {
  const f = fixture();
  let finishRead;
  let readStarted;
  const submitRead = new Promise((resolve) => {
    finishRead = resolve;
  });
  const started = new Promise((resolve) => {
    readStarted = resolve;
  });
  const getEntry = f.library.get.bind(f.library);
  let reads = 0;
  f.library.get = (id) => {
    if (++reads !== 2) return getEntry(id);
    readStarted();
    return submitRead;
  };

  let prompts = 0;
  const pending = dialogFor(f, (_view, offer) => {
    prompts++;
    if (prompts === 1) assert.deepEqual(offer.gained, ["added"]);
    else assert.deepEqual(offer.gained, ["added", "bee"]);
    return promptChoice("update");
  }).present();

  await started;
  f.session.events.push(itemEvent("load", f.b));
  f.session.candidates.push({
    ref: f.b,
    item: skill("bee", "skills/bee"),
  });
  finishRead(await getEntry(f.original.id));

  const result = await pending;
  assert.equal(result.status, "updated");
  assert.equal(prompts, 2);
  const stored = readBelt((await getEntry(f.original.id)).text, "portable");
  assert.equal(stored.ok, true);
  assert.deepEqual(
    stored.belt.items.map((item) => item.name),
    ["base", "added", "bee"],
  );
});

function assertStatusOnly(view) {
  const html = renderPage(view);
  assert.doesNotMatch(
    html,
    /<form\b|<input\b|<button\b|Save as new|Added items|skills\/added|Creates a copy|in place to version/,
  );
  assert.match(html, /role="status"/);
  assert.ok(view.announcement);
}

function assertExpiredOffer(view) {
  assertStatusOnly(view);
  assert.doesNotMatch(renderPage(view), /1\.3\.0|1\.0\.0/);
}

for (const status of ["changed", "missing-belt"]) {
  test(`session refresh ends the offer for ${status}`, async () => {
    const f = fixture();
    const result = await dialogFor(f, (view) => {
      assert.match(renderPage(view), /in place to version 1\.3\.0/);
      if (status === "changed") {
        const version = "4.0.0";
        f.entries.set(f.original.id, {
          ...f.original,
          version,
          text: JSON.stringify({ ...base, version }),
        });
      } else {
        f.entries.delete(f.original.id);
      }
      return promptChoice("update");
    }).present();

    assert.equal(result.status, status);
    assert.equal(f.writes, 0);
    assert.equal(f.replaceCalls, 0);
    assert.match(result.view.announcement, /fresh update offer/i);
    assertExpiredOffer(result.view);
  });
}

for (const choice of ["update", "save-as-new"]) {
  for (const status of ["no-gains", "missing-metadata"]) {
    test(`${choice} ends with only a status message after ${status}`, async () => {
      const f = fixture();
      let prompts = 0;
      const result = await dialogFor(f, (view) => {
        assert.equal(++prompts, 1);
        assert.match(renderPage(view), /copy at version 1\.0\.0/);
        if (status === "no-gains") {
          f.session.events.push(itemEvent("unload", f.a));
        } else {
          f.session.candidates = [];
        }
        return promptChoice(choice, "sample-copy");
      }).present();
      assert.equal(result.status, status);
      assert.equal(prompts, 1);
      const message =
        status === "no-gains" ? /no longer.*update/i : /metadata/i;
      assert.match(renderPage(result.view), message);
      assert.match(result.view.announcement, message);
      assertExpiredOffer(result.view);
      assert.equal(f.writes, 0);
      assert.equal(f.replaceCalls, 0);
      assert.equal((await f.library.get(f.original.id)).text, f.original.text);
    });
  }
}

for (const status of ["no-gains", "missing-metadata"]) {
  test(`failed write retries a ${status} result when the session changes during the library read`, async () => {
    const f = fixture();
    const currentSession = f.session;
    const entered = deferred();
    const release = deferred();
    const get = f.library.get.bind(f.library);
    let waitForFailedWriteRead = false;
    let readsAfterFailedWrite = 0;
    f.library.put = async () => {
      f.session =
        status === "no-gains"
          ? { ...currentSession, events: [] }
          : { ...currentSession, candidates: [] };
      waitForFailedWriteRead = true;
      return { status: "exists", entry: f.original };
    };
    f.library.get = async (id) => {
      if (waitForFailedWriteRead && ++readsAfterFailedWrite === 1) {
        waitForFailedWriteRead = false;
        entered.resolve();
        await release.promise;
      }
      return get(id);
    };

    let prompts = 0;
    const pending = dialogFor(f, () => {
      prompts++;
      return prompts === 1
        ? promptChoice("save-as-new", "sample-belt-copy")
        : null;
    }).present();
    await entered.promise;
    f.session = currentSession;
    release.resolve();

    const result = await pending;
    assert.equal(result.status, "cancelled");
    assert.equal(prompts, 2);
  });
}

test("changed tool fingerprint with same name requires a fresh choice and updates refreshed content", async () => {
  const f = fixture();
  const toolRef = ref("tool-ref", "tool");
  f.session = {
    events: [itemEvent("load", toolRef)],
    beltItems: [],
    candidates: [{ ref: toolRef, item: tool("run", "a") }],
  };
  let prompts = 0;
  const dialog = dialogFor(f, async (_view, offer) => {
    prompts++;
    if (prompts === 1) {
      assert.match(offer.gained.join(" "), /example\/run/);
      f.session = {
        ...f.session,
        candidates: [{ ref: toolRef, item: tool("run", "b") }],
      };
      return promptChoice("update");
    }
    assert.match(renderPage(_view), /example\/run/);
    return promptChoice("update");
  });
  const result = await dialog.present();
  assert.equal(result.status, "updated");
  assert.equal(prompts, 2);
  assert.equal(f.replaceCalls, 1);
  const stored = readBelt(
    (await f.library.get(f.original.id)).text,
    "portable",
  );
  assert.equal(stored.ok, true);
  assert.equal(
    stored.belt.items[1].tools[0].fingerprint,
    tool("run", "b").tools[0].fingerprint,
  );
});

test("new sibling addition is included after a fresh choice", async () => {
  const f = fixture();
  let prompts = 0;
  const dialog = dialogFor(f, async () => {
    prompts++;
    if (prompts === 1) {
      f.session = {
        ...f.session,
        events: [...f.session.events, itemEvent("load", f.b)],
        candidates: [
          ...f.session.candidates,
          {
            ref: f.b,
            item: skill("sibling", "skills/sibling", "b".repeat(40)),
          },
        ],
      };
    }
    return promptChoice("update");
  });
  const result = await dialog.present();
  assert.equal(result.status, "updated");
  assert.equal(prompts, 2);
  assert.equal(
    readBelt((await f.library.get(f.original.id)).text, "portable").belt.items
      .length,
    3,
  );
});

test("cancellation and not-now end the dialog without writes", async () => {
  const cancelled = fixture();
  const cancelResult = await dialogFor(cancelled, async () => null).present();
  assert.equal(cancelResult.status, "cancelled");
  assertExpiredOffer(cancelResult.view);
  assert.equal(cancelled.writes, 0);
  assert.equal(cancelled.replaceCalls, 0);

  const dismissed = fixture();
  const dismissResult = await dialogFor(dismissed, async () =>
    promptChoice("not-now"),
  ).present();
  assert.equal(dismissResult.status, "not-saved");
  assertExpiredOffer(dismissResult.view);
  assert.equal(dismissed.writes, 0);
  assert.equal(dismissed.replaceCalls, 0);
});

test("an unchanged update confirms the conditional replacement", async () => {
  const unchanged = fixture();
  const updateResult = await dialogFor(unchanged, async () =>
    promptChoice("update"),
  ).present();
  assert.equal(updateResult.status, "updated");
  const confirmation = renderPage(updateResult.view);
  assert.match(confirmation, /sample-belt&quot; updated to version 1\.3\.0\./);
  assertStatusOnly(updateResult.view);
  assert.equal(unchanged.replaceCalls, 1);
  assert.equal(unchanged.writes, 0);
});

test("Save as new confirms the stored copy without inviting another write", async () => {
  const saveNew = fixture();
  const get = saveNew.library.get;
  const readsAfterSave = [];
  saveNew.library.get = (id) => {
    if (saveNew.writes) readsAfterSave.push(id);
    return get(id);
  };
  const savedResult = await dialogFor(saveNew, async () =>
    promptChoice("save-as-new", "sample-copy"),
  ).present();
  assert.equal(savedResult.status, "saved");
  assert.deepEqual(readsAfterSave, []);
  assertStatusOnly(savedResult.view);
  assert.match(
    renderPage(savedResult.view),
    /sample-copy&quot; at version 1\.0\.0/,
  );
  assert.match(savedResult.view.announcement, /sample-copy.*1\.0\.0/);
  assert.equal(saveNew.writes, 1);
  assert.equal(saveNew.replaceCalls, 0);
  assert.equal(
    (await saveNew.library.get(saveNew.original.id)).text,
    saveNew.original.text,
  );
});

test("a taken save-as-new name stays in the dialog until a free name is saved", async () => {
  const f = fixture();
  const reserved = {
    ...f.original,
    id: "library-reserved-copy",
    name: "sample-copy",
    text: JSON.stringify({ ...base, name: "sample-copy" }, null, 2),
  };
  f.entries.set(reserved.id, reserved);

  let prompts = 0;
  const result = await dialogFor(f, async (_view) => {
    prompts++;
    if (prompts === 1) {
      return promptChoice("save-as-new", "sample-copy");
    }
    assert.match(renderPage(_view), /already taken/i);
    return promptChoice("save-as-new", "sample-copy-new");
  }).present();

  assert.equal(result.status, "saved");
  assert.equal(prompts, 2);
  assert.equal(f.writes, 2);
  assert.equal(f.replaceCalls, 0);
  assert.equal(
    [...f.entries.values()].some((entry) => entry.name === "sample-copy-new"),
    true,
  );
});

test("session changes after a copy collision keep the attempted name and collision message", async () => {
  const f = fixture();
  f.entries.set("library-reserved-copy", {
    ...f.original,
    id: "library-reserved-copy",
    name: "busy",
    text: JSON.stringify({ ...base, name: "busy" }),
  });
  const put = f.library.put;
  f.library.put = async (...args) => {
    const result = await put(...args);
    f.session = {
      ...f.session,
      events: [...f.session.events, itemEvent("load", f.b)],
      candidates: [
        ...f.session.candidates,
        { ref: f.b, item: skill("newly-added", "skills/newly-added") },
      ],
    };
    return result;
  };
  let prompts = 0;
  const result = await dialogFor(f, (view) => {
    prompts++;
    if (prompts === 1) return promptChoice("save-as-new", "busy");
    const html = renderPage(view);
    assert.match(html, /value="busy"/);
    assert.match(html, /That belt name is already taken\./);
    assert.match(view.announcement, /That belt name is already taken\./);
    assert.match(html, /newly-added/);
    return promptChoice("save-as-new", "corrected");
  }).present();
  assert.equal(result.status, "saved");
  assert.equal(prompts, 2);
  assert.equal(f.writes, 2);
});

test("an invalid save-as-new name stays in the dialog until corrected", async () => {
  const f = fixture();
  let prompts = 0;
  const result = await dialogFor(f, async (_view) => {
    prompts++;
    if (prompts === 1) {
      return promptChoice("save-as-new", "not a valid name");
    }
    assert.match(renderPage(_view), /invalid/i);
    return promptChoice("save-as-new", "sample-copy");
  }).present();

  assert.equal(result.status, "saved");
  assert.equal(prompts, 2);
  assert.equal(f.writes, 1);
  assert.equal(f.replaceCalls, 0);
  assert.equal(
    [...f.entries.values()].some((entry) => entry.name === "sample-copy"),
    true,
  );
});

test("changed name with same ref and item name is detected by identity and origin", async () => {
  const f = fixture();
  let prompts = 0;
  const dialog = dialogFor(f, async () => {
    prompts++;
    if (prompts === 1) {
      f.session = {
        ...f.session,
        candidates: [
          {
            ref: f.a,
            item: skill(
              "added",
              "skills/added",
              "a".repeat(40),
              "github.com/elsewhere/skills",
            ),
          },
        ],
      };
    } else return null;
    return promptChoice("update");
  });
  const result = await dialog.present();
  assert.equal(result.status, "cancelled");
  assert.equal(prompts, 2);
  assert.equal(f.replaceCalls, 0);
});

test("tool server origin changes even with the same server and tool names", async () => {
  const f = fixture();
  const toolRef = ref("tool-origin", "tool");
  f.session = {
    events: [itemEvent("load", toolRef)],
    beltItems: [],
    candidates: [
      { ref: toolRef, item: tool("run", "a", "npm:@example/tools@1.0.0") },
    ],
  };
  let prompts = 0;
  const result = await dialogFor(f, async () => {
    prompts++;
    if (prompts === 1) {
      f.session = {
        ...f.session,
        candidates: [
          { ref: toolRef, item: tool("run", "a", "npm:@example/tools@2.0.0") },
        ],
      };
      return promptChoice("update");
    }
    return null;
  }).present();
  assert.equal(result.status, "cancelled");
  assert.equal(prompts, 2);
  assert.equal(f.replaceCalls, 0);
});

for (const status of [
  "changed",
  "missing-belt",
  "no-gains",
  "missing-metadata",
]) {
  test(`a copy collision ends the session offer before another prompt for ${status}`, async () => {
    const f = fixture();
    f.entries.set("reserved", {
      ...f.original,
      id: "reserved",
      name: "taken",
      text: JSON.stringify({ ...base, name: "taken" }),
    });
    const put = f.library.put;
    f.library.put = async (...args) => {
      const result = await put(...args);
      assert.equal(result.status, "exists");
      if (status === "changed") {
        const version = "4.0.0";
        f.entries.set(f.original.id, {
          ...f.original,
          version,
          text: JSON.stringify({ ...base, version }),
        });
      } else if (status === "missing-belt") {
        f.entries.delete(f.original.id);
      } else if (status === "no-gains") {
        f.session = { ...f.session, events: [] };
      } else {
        f.session = { ...f.session, candidates: [] };
      }
      return result;
    };
    let prompts = 0;
    const result = await dialogFor(f, () => {
      assert.equal(
        ++prompts,
        1,
        "the expired offer must not ask for another name",
      );
      return promptChoice("save-as-new", "taken");
    }).present();
    assert.equal(result.status, status);
    assertExpiredOffer(result.view);
    assert.equal(f.writes, 1);
    assert.equal(f.replaceCalls, 0);
  });
}

function assertCheckFailed(result) {
  assert.equal(result.status, "not-saved");
  assertExpiredOffer(result.view);
  for (const text of [renderPage(result.view), result.view.announcement]) {
    assert.match(text, /offer could not be checked/i);
    assert.match(text, /nothing was saved/i);
    assert.doesNotMatch(text, /EIO/);
  }
}

test("a failed read after a collision ends the offer until another review", async () => {
  const f = fixture();
  f.entries.set("reserved", {
    ...f.original,
    id: "reserved",
    name: "busy",
    text: JSON.stringify({ ...base, name: "busy" }),
  });
  const before = [...f.entries.values()];
  const get = f.library.get;
  f.library.get = async (id) => {
    if (f.writes) {
      f.library.get = get;
      throw new Error("EIO");
    }
    return get(id);
  };
  let prompts = 0;
  const dialog = dialogFor(f, (view) => {
    assert.match(renderPage(view), /in place to version 1\.3\.0/);
    return promptChoice("save-as-new", ++prompts === 1 ? "busy" : "corrected");
  });

  assertCheckFailed(await dialog.present());
  assert.equal(prompts, 1);
  assert.equal(f.writes, 1);
  assert.equal(f.replaceCalls, 0);
  assert.deepEqual([...f.entries.values()], before);

  const fresh = await dialog.present();
  assert.equal(fresh.status, "saved");
  assert.match(fresh.view.announcement, /corrected.*1\.0\.0/);
  assert.equal(prompts, 2);
});

for (const [stage, failAt] of [
  ["opening", 1],
  ["submission", 2],
  ["name correction", 3],
]) {
  test(`a session read failure during ${stage} leaves only a status message`, async () => {
    const f = fixture();
    let reads = 0;
    let prompts = 0;
    const dialog = createSessionUpdateDialog({
      library: f.library,
      loaded: { id: f.original.id, version: f.original.version },
      beltItems: [],
      async getSession() {
        if (++reads === failAt) throw new Error("EIO");
        return f.session;
      },
      prompt() {
        assert.equal(++prompts, 1);
        return stage === "name correction"
          ? promptChoice("save-as-new", "bad name")
          : promptChoice("update");
      },
    });
    assertCheckFailed(await dialog.present());
    assert.equal(prompts, stage === "opening" ? 0 : 1);
    assert.equal(f.writes, 0);
    assert.equal(f.replaceCalls, 0);
  });
}

test("a same-version edit allows a copy of the reviewed items under a corrected name", async () => {
  const f = fixture();
  const put = f.library.put;
  const edited = {
    ...f.original,
    text: JSON.stringify({ ...base, description: "Revised" }),
  };
  f.library.put = async (...args) => {
    f.entries.set(f.original.id, edited);
    f.library.put = put;
    return { status: "exists" };
  };
  let prompts = 0;
  const result = await dialogFor(f, (view) => {
    if (++prompts === 1) return promptChoice("save-as-new", "taken");
    assert.equal(prompts, 2);
    const html = renderPage(view);
    assert.match(html, /value="update"[^>]*disabled/);
    assert.match(html, /name="name" value="taken"/);
    assert.match(html, /copy at version 1\.0\.0/);
    assert.doesNotMatch(html, /value="save-as-new"[^>]*disabled|1\.3\.0/);
    return promptChoice("save-as-new", "free");
  }).present();
  assert.equal(result.status, "saved");
  assertStatusOnly(result.view);
  assert.deepEqual(f.entries.get(f.original.id), edited);
  const copy = [...f.entries.values()].find((entry) => entry.name === "free");
  assert.equal(copy.version, "1.0.0");
  assert.equal(JSON.parse(copy.text).description, base.description);
  assert.equal(f.replaceCalls, 0);
});

test("a later collision detects removal even when Update is already disabled", async () => {
  const f = fixture();
  let attempts = 0;
  f.library.put = async () => {
    if (++attempts === 1) {
      f.entries.set(f.original.id, {
        ...f.original,
        text: JSON.stringify({ ...base, description: "Revised" }),
      });
    } else {
      f.entries.delete(f.original.id);
    }
    return { status: "exists" };
  };
  let prompts = 0;
  const result = await dialogFor(f, (view) => {
    if (++prompts === 1) return promptChoice("save-as-new", "taken");
    assert.equal(prompts, 2);
    assert.match(renderPage(view), /value="update"[^>]*disabled/);
    return promptChoice("save-as-new", "also-taken");
  }).present();
  assert.equal(result.status, "missing-belt");
  assertExpiredOffer(result.view);
  assert.equal(attempts, 2);
  assert.equal(f.replaceCalls, 0);
});

test("a session copy retry keeps Update retired after a concurrent edit", async () => {
  const f = fixture();
  f.library.put = async () => {
    f.entries.set(f.original.id, {
      ...f.original,
      text: JSON.stringify({ ...base, description: "Revised" }),
    });
    return { status: "exists" };
  };
  let prompts = 0;
  const result = await dialogFor(f, (view) => {
    if (++prompts === 1) return promptChoice("save-as-new", "taken");
    assert.match(renderPage(view), /value="update"[^>]*disabled/);
    return promptChoice("update");
  }).present();
  assert.equal(result.status, "changed");
  assertExpiredOffer(result.view);
  assert.match(result.view.announcement, /fresh update offer/i);
  assert.equal(f.replaceCalls, 0);
});
