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

function setup(version = "2.4.7") {
  const belt = {
    format_version: 1,
    name: "release-kit",
    version,
    items: [skill("build")],
  };
  const entries = new Map();
  const calls = [];

  function store(id, text, origin) {
    const parsed = readBelt(text, "local");
    assert.ok(parsed.ok);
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
  const original = seed("original");
  const offer = offerBeltUpdate(original, belt, [skill("verify")]);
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
  return { offer, original, entries, calls, submit, seed };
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
  const { receipt } = await submit("not-now", "");
  assert.deepEqual(receipt, {
    status: "not-written",
    result: { status: "not-saved" },
  });
  assert.deepEqual(calls, []);
  assert.deepEqual([...entries.values()], [original]);
});
