import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";
import { readUpdateResultLibraryReceipt } from "../packages/picker/src/update-result-library-receipt.ts";

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/skills",
    path: `skills/${name}`,
    commit: "a".repeat(40),
  };
}

function setup(version = "2.4.7", added = [skill("verify")], origin = "saved") {
  const belt = {
    format_version: 1,
    name: "release-kit",
    version,
    items: [skill("build")],
  };
  const entries = new Map();
  const calls = [];

  function store(id, text, origin) {
    const parsed = readBelt(text, origin === "imported" ? "portable" : "local");
    if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
    const { name, version } = parsed.belt;
    const entry = {
      id,
      text,
      origin,
      name,
      version,
      storedAt: "2026-12-30T10:00:00Z",
    };
    entries.set(id, entry);
    return { status: "stored", entry: { ...entry } };
  }

  const library = {
    async get(id) {
      return entries.get(id);
    },
    async replaceIfUnchanged(id, expected, text, origin) {
      calls.push("replace");
      if (entries.get(id)?.text !== expected) return { status: "changed" };
      return store(id, text, origin);
    },
    async put(text, origin) {
      calls.push("put");
      const { name } = JSON.parse(text);
      const existing = [...entries.values()].find(
        (entry) => entry.name === name,
      );
      if (existing) return { status: "exists", entry: existing };
      return store(`copy-${entries.size}`, text, origin);
    },
  };
  function seed(id, overrides = {}) {
    return store(id, JSON.stringify({ ...belt, ...overrides }), "saved").entry;
  }
  const original = store("original", JSON.stringify(belt), origin).entry;
  const offer = offerBeltUpdate(original, belt, added);
  assert.ok(offer);

  async function submit(choice, name = "", options = {}) {
    const submission = await submitUpdateBelt(
      offer,
      belt,
      { action: [UPDATE_BELT_ACTION], choice: [choice], name: [name] },
      library,
      options,
    );
    const receipt = await readUpdateResultLibraryReceipt(
      offer,
      submission.result,
      library,
    );
    return { ...submission, receipt };
  }
  return { belt, offer, original, entries, calls, submit, seed, library };
}

function description(html, choice, label) {
  const button = html.match(
    new RegExp(`<button[^>]*value="${choice}"[^>]*>${label}</button>`),
  )?.[0];
  assert.ok(button, label);
  const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, `Missing description for ${label}`);
  const text = html.match(
    new RegExp(`<dt>${label}</dt><dd id="${id}">([^<]+)</dd>`),
  )?.[1];
  assert.ok(text, `Missing visible outcome for ${label}`);
  return text;
}

function checkCopy(html, name) {
  const copy = description(html, "save-as-new", "Save as new");
  assert.match(copy, /copy at version 1\.0\.0 with the name you enter/i);
  assert.match(copy, /leaves release-kit unchanged/i);
  assert.ok(
    html.includes(
      `<label>New belt name (Save as new only)<input type="text" name="name" value="${name}" maxlength="64" required`,
    ),
  );
}

for (const [version, next] of [
  ["2.4.7", "2.5.0"],
  ["3.9.2-rc.1+build.8", "3.10.0"],
]) {
  test(`Update belt previews and writes the next minor version from ${version}`, async () => {
    const { offer, original, calls, entries, submit } = setup(version);
    const html = renderPage(updateBeltView(offer, { name: "other-name" }));
    assert.ok(html.includes(`<dd>${version}</dd>`));
    assert.doesNotMatch(html, /Proposed version/);
    const update = description(html, "update", "Update belt");
    assert.equal(
      update,
      `Updates release-kit in place to version ${next} and keeps its name.`,
    );
    checkCopy(html, "other-name");

    const { receipt, view } = await submit("update", "other-name");
    assert.equal(receipt.status, "confirmed");
    assert.equal(receipt.result.status, "updated");
    assert.equal(receipt.current.id, original.id);
    assert.equal(receipt.current.name, original.name);
    assert.equal(receipt.current.version, next);
    assert.equal(
      view.announcement,
      `Belt "${receipt.current.name}" updated to version ${receipt.current.version}.`,
    );
    const { main } = renderUpdate(view);
    assert.ok(
      main.includes(
        `Belt &quot;${receipt.current.name}&quot; updated to version ${receipt.current.version}.`,
      ),
    );
    assert.doesNotMatch(
      main,
      /<form\b|<button\b|belt-update-outcome|in place to version/,
    );
    assert.equal(receipt.originalMatchesReviewedCopy, false);
    assert.equal(entries.size, 1);
    assert.deepEqual(calls, ["replace"]);
  });
}

test("Save as new keeps both names visible after a collision and writes only the corrected copy", async () => {
  const { offer, original, entries, seed, calls, submit } = setup();
  const taken = seed("existing", { name: "taken", version: "7.0.0" });
  checkCopy(renderPage(updateBeltView(offer, { name: "taken" })), "taken");
  const conflict = await submit("save-as-new", "taken");
  assert.deepEqual(conflict.receipt, {
    status: "not-written",
    result: { status: "name-taken" },
  });
  assert.deepEqual([...entries.values()], [original, taken]);
  const html = renderPage(conflict.view);
  assert.match(html, /already taken/i);
  assert.match(html, /<dt>Original belt<\/dt><dd>release-kit<\/dd>/);
  assert.match(
    description(html, "update", "Update belt"),
    /release-kit in place to version 2\.5\.0/,
  );
  checkCopy(html, "taken");

  checkCopy(
    renderPage(updateBeltView(offer, { name: "release-copy" })),
    "release-copy",
  );
  const { receipt, view } = await submit("save-as-new", "release-copy");
  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.result.status, "saved");
  assert.notEqual(receipt.current.id, original.id);
  assert.equal(receipt.current.name, "release-copy");
  assert.equal(receipt.current.version, "1.0.0");
  assert.equal(
    view.announcement,
    `Belt saved as "${receipt.current.name}" at version ${receipt.current.version}.`,
  );
  assert.equal(receipt.originalMatchesReviewedCopy, true);
  assert.deepEqual([...entries.values()], [original, taken, receipt.current]);
  assert.deepEqual(calls, ["put", "put"]);
});

test("a completed copy returns its confirmation without reading the original", async () => {
  const { belt, offer, library, entries, calls, seed } = setup();
  const changed = seed(offer.entry.id, { version: "4.0.0" });
  library.get = async (id) => {
    calls.push(["get", id]);
    return entries.get(id);
  };
  const submission = await submitUpdateBelt(
    offer,
    belt,
    { action: [UPDATE_BELT_ACTION], choice: ["save-as-new"], name: ["copy"] },
    library,
    { requiresFreshOffer: false },
  );
  assert.deepEqual(calls, ["put"]);
  assert.equal(submission.result.status, "saved");
  const copy = entries.get(submission.result.entry.id);
  assert.equal(copy.name, "copy");
  assert.equal(copy.version, "1.0.0");
  assert.deepEqual(entries.get(offer.entry.id), changed);
  assert.match(submission.view.announcement, /"copy" at version 1\.0\.0/);
  assert.doesNotMatch(renderPage(submission.view), /<form|<button|2\.5\.0/);
});

test("a stale offer disables the obsolete update and still offers a new copy", async () => {
  const { original, entries, seed, calls, submit } = setup();
  const changed = seed(original.id, { version: "4.0.0" });
  const stale = await submit("update", "release-copy");
  assert.equal(stale.requiresFreshOffer, true);
  assert.deepEqual(stale.receipt, {
    status: "not-written",
    result: { status: "changed" },
  });
  const html = renderPage(stale.view);
  assert.match(html, /value="update" formnovalidate disabled/);
  assert.match(description(html, "update", "Update belt"), /fresh offer/i);
  assert.doesNotMatch(html, /2\.5\.0/);
  checkCopy(html, "release-copy");
  const options = { requiresFreshOffer: stale.requiresFreshOffer };
  const retry = await submit("update", "", options);
  assert.deepEqual(retry.receipt, stale.receipt);
  assert.deepEqual(calls, ["replace"]);
  assert.deepEqual([...entries.values()], [changed]);

  const { receipt } = await submit("save-as-new", "release-copy", options);
  assert.equal(receipt.status, "confirmed");
  assert.equal(receipt.current.version, "1.0.0");
  assert.deepEqual(entries.get(original.id), changed);
  assert.deepEqual(calls, ["replace", "put"]);
});

test("only Save as new requires a name", async () => {
  const { offer, calls, submit } = setup();
  const html = renderPage(updateBeltView(offer));
  assert.doesNotMatch(
    html,
    /value="save-as-new"[^>]*(?:formnovalidate|disabled)/,
  );
  assert.match(html, /value="update" formnovalidate/);
  const empty = await submit("save-as-new", "");
  assert.equal(empty.receipt.status, "not-written");
  assert.equal(empty.receipt.result.status, "invalid");
  assert.deepEqual(calls, []);
  const update = await submit("update", "");
  assert.equal(update.receipt.status, "confirmed");
  assert.equal(update.receipt.current.name, "release-kit");
});

test("Not now bypasses an empty copy name without writing", async () => {
  const { offer, original, calls, entries, submit } = setup();
  const html = renderPage(updateBeltView(offer));
  checkCopy(html, "");
  assert.match(html, /value="not-now" formnovalidate/);
  assert.match(
    description(html, "not-now", "Not now"),
    /leaves release-kit unchanged and creates no copy/i,
  );
  const { receipt, view } = await submit("not-now", "");
  assert.doesNotMatch(renderUpdate(view).main, /<form|2\.5\.0/);
  assert.deepEqual(receipt, {
    status: "not-written",
    result: { status: "not-saved" },
  });
  assert.deepEqual(calls, []);
  assert.deepEqual([...entries.values()], [original]);
});

for (const change of ["replaced", "edited", "removed", "unreadable"]) {
  test(`a copy collision retires Update when the original was ${change}`, async () => {
    const { original, entries, seed, calls, submit, library } = setup();
    seed("other", { name: "taken" });
    if (change === "replaced") seed(original.id, { version: "4.0.0" });
    if (change === "edited") seed(original.id, { description: "Revised" });
    if (change === "removed") entries.delete(original.id);
    if (change === "unreadable")
      library.get = async () => {
        throw new Error("read failed");
      };

    const before = [...entries.values()];
    const retry = await submit("save-as-new", "taken");
    assert.equal(retry.result.status, "name-taken");
    assert.equal(retry.requiresFreshOffer, true);
    const html = renderPage(retry.view);
    assert.match(html, /already taken/i);
    checkCopy(html, "taken");
    assert.match(html, /value="update"[^>]*disabled/);
    assert.match(description(html, "update", "Update belt"), /fresh offer/i);
    assert.doesNotMatch(html, /2\.5\.0|read failed/);
    assert.deepEqual(calls, ["put"]);
    assert.deepEqual([...entries.values()], before);
  });
}

test("a form kept open after an invalid or corrected copy name cannot revive a replaced original", async () => {
  const { original, seed, submit, calls } = setup();
  seed(original.id, { version: "4.0.0" });
  for (const [name, status] of [
    ["bad name", "invalid"],
    ["copy", "saved"],
  ]) {
    const response = await submit("save-as-new", name, { closeOnSave: false });
    assert.equal(response.result.status, status);
    assert.equal(response.requiresFreshOffer, true);
    const html = renderPage(response.view);
    assert.match(html, /value="update"[^>]*disabled/);
    assert.doesNotMatch(html, /2\.5\.0/);
    checkCopy(html, status === "invalid" ? name : "");
  }
  assert.deepEqual(calls, ["put"]);
});

test("an addressless server can be saved locally but cannot replace an imported belt", async () => {
  const server = {
    kind: "tool",
    server: "desk",
    tools: [{ name: "inspect", fingerprint: "sha256:" + "a".repeat(64) }],
  };
  const { offer, submit, entries, original } = setup(
    "1.2.3",
    [server],
    "imported",
  );
  const rejected = await submit("update");
  assert.equal(rejected.result.status, "invalid");
  for (const view of [updateBeltView(offer), rejected.view]) {
    const html = renderPage(view);
    assert.match(description(html, "update", "Update belt"), /package or URL/i);
    assert.match(html, /value="update"[^>]*disabled/);
    assert.doesNotMatch(html, /1\.3\.0|value="save-as-new"[^>]*disabled/);
    checkCopy(html, "");
  }
  const saved = await submit("save-as-new", "copy");
  assert.equal(saved.result.status, "saved");
  assert.equal(saved.result.entry.origin, "saved");
  assert.deepEqual(JSON.parse(saved.result.entry.text).items.at(-1), server);
  assert.deepEqual(entries.get(original.id), original);

  const local = setup("1.2.3", [server], "saved");
  const html = renderPage(updateBeltView(local.offer));
  assert.match(description(html, "update", "Update belt"), /1\.3\.0/);
  assert.doesNotMatch(html, /value="update"[^>]*disabled/);
  assert.equal((await local.submit("update")).result.status, "updated");
});

test("51 merged items rule out both writes before and after validation", async () => {
  const added = Array.from({ length: 50 }, (_, i) => skill("extra-" + i));
  const { offer, submit, entries, original } = setup(
    "1.2.3",
    added,
    "imported",
  );
  const views = [updateBeltView(offer)];
  for (const choice of ["update", "save-as-new"]) {
    const rejected = await submit(choice, "copy");
    assert.equal(rejected.result.status, "invalid");
    views.push(rejected.view);
  }
  for (const view of views) {
    const html = renderPage(view);
    assert.match(description(html, "update", "Update belt"), /50 entries/i);
    assert.match(
      description(html, "save-as-new", "Save as new"),
      /50 entries/i,
    );
    assert.match(html, /value="update"[^>]*disabled/);
    assert.match(html, /value="save-as-new"[^>]*disabled/);
    assert.match(html, /value="not-now" formnovalidate/);
    assert.doesNotMatch(html, /1\.3\.0|1\.0\.0|value="not-now"[^>]*disabled/);
  }
  assert.deepEqual([...entries.values()], [original]);
});

test("a version limit does not recommend a copy that exceeds the item limit", async () => {
  const added = Array.from({ length: 50 }, (_, i) => skill("extra-" + i));
  const { offer, submit } = setup(`1.${"9".repeat(60)}.0`, added);
  for (const view of [updateBeltView(offer), (await submit("update")).view]) {
    const html = renderPage(view);
    assert.doesNotMatch(html, /Save as new to continue|value="update"/i);
    assert.match(html, /50 entries/i);
    assert.match(html, /value="save-as-new"[^>]*disabled/);
  }
});
