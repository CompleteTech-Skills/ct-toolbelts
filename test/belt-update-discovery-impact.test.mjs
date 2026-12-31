import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  link,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import {
  LibraryClaimReadError,
  openBeltLibrary,
} from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import {
  beltUpdateDiscoveryView,
  previewBeltUpdateDiscovery,
} from "../packages/picker/src/belt-update-discovery-impact.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const time = "2026-12-30T12:00:00.000Z";
const curated = {
  tasks: ["review releases", "check links"],
  category: "testing-and-quality",
};
const proposedName = "release-copy";

function entry(origin, fields = {}) {
  const belt = {
    format_version: 1,
    name: "release",
    version: "2.9.5-beta.1",
    items: [
      {
        kind: "skill",
        name: "review",
        repo: "github.com/example-org/skills",
        path: "review",
        commit: "a".repeat(40),
      },
    ],
    ...fields,
  };
  return {
    id: createHash("sha256").update(`${origin}\0${belt.name}`).digest("hex"),
    origin,
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
    storedAt: time,
  };
}

async function sessionOffer(base, localOnly = false) {
  const ref = { kind: "tool", id: "charts/draw_chart" };
  const item = {
    kind: "tool",
    server: "charts",
    ...(localOnly ? {} : { package: "npm:@example-org/charts@1.0.0" }),
    tools: [{ name: "draw_chart", fingerprint: `sha256:${"b".repeat(64)}` }],
  };
  const result = await offerUpdateFromSession({
    library: {
      async get(id) {
        return id === base.id ? base : undefined;
      },
    },
    loaded: { id: base.id, version: base.version },
    beltItems: [{ kind: "skill", id: "review" }],
    events: [
      { type: "load", item: ref, cause: "user", time, round: 1 },
      { type: "round-end", time, round: 1 },
    ],
    candidates: [{ ref, item }],
  });
  assert.equal(result.status, "offered");
  assert.deepEqual(result.offer.gained, [ref.id]);
  return result.offer;
}

// Adapt the case-insensitive filesystem from library-case-distinct-names.test.mjs
// for create-only saves and in-place replacements.
function caseInsensitiveFs(root) {
  async function existingPath(filename) {
    if (dirname(filename) !== root) return filename;
    const target = basename(filename).toLowerCase();
    const match = (await readdir(root)).find(
      (name) => name.toLowerCase() === target,
    );
    return match ? join(root, match) : filename;
  }

  return {
    async lstat(filename) {
      return lstat(await existingPath(filename));
    },
    async readFile(filename, encoding) {
      return readFile(await existingPath(filename), encoding);
    },
    async link(source, target) {
      return link(source, await existingPath(target));
    },
    async rename(source, target) {
      return rename(source, await existingPath(target));
    },
  };
}

async function fileLibrary(t, current, filesystem = () => ({})) {
  const root = await mkdtemp(join(tmpdir(), "belt-discovery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(time),
    fs: { ...filesystem(root), async chmod() {} },
  });
  assert.equal(
    (await library.put(current.text, current.origin)).status,
    "stored",
  );
  return { library, root };
}

async function preview(offer, entries, name = proposedName, unreadable = []) {
  // These fixtures model complete listings on case-sensitive storage.
  const input = {
    offer,
    entries,
    unreadable,
    proposedName: name,
    caseSensitiveFilenames: true,
  };
  const before = structuredClone(input);
  const impact = await previewBeltUpdateDiscovery(input);
  assert.deepEqual(input, before);
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.doesNotMatch(
    html,
    /<(?:form|input|button|select|a)\b|sha256:|github\.com/,
  );
  return { ...impact, html };
}

test("an imported update replaces one version while a saved copy keeps both discoverable", async () => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [base]);
  const original = {
    name: base.name,
    version: base.version,
    origin: "imported",
    ...curated,
    taskFilters: curated.tasks,
    categoryFilter: curated.category,
  };
  assert.equal(update.status, "updated");
  assert.equal(update.original, null);
  assert.deepEqual(update.result, { ...original, version: "2.10.0" });
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.original, original);
  assert.deepEqual(saveAsNew.result, {
    ...original,
    origin: "saved",
    name: proposedName,
    version: "1.0.0",
  });
  assert.match(html, /Update[\s\S]*release[\s\S]*2\.10\.0[\s\S]*replaces/i);
  assert.match(
    html,
    /Save as new[\s\S]*release-copy[\s\S]*1\.0\.0[\s\S]*2\.9\.5-beta\.1/i,
  );
  for (const label of [...curated.tasks, curated.category]) {
    assert.ok(html.includes(label));
  }
  assert.match(html, /adding tools does not automatically add stated tasks/i);
});

test("a saved belt without metadata gains no declared tasks or filters", async () => {
  const base = entry("saved");
  const { update, saveAsNew, html } = await preview(await sessionOffer(base), [
    base,
  ]);
  for (const belt of [update.result, saveAsNew.result, saveAsNew.original]) {
    assert.equal(belt.origin, "saved");
    assert.deepEqual(belt.tasks, []);
    assert.deepEqual(belt.taskFilters, []);
    assert.equal(belt.category, null);
    assert.equal(belt.categoryFilter, null);
  }
  assert.match(html, /No stated tasks/);
  assert.match(html, /No stated category/);
});

test("only a saved name conflicts, and a refused copy leaves the update independent", async () => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const taken = entry("saved", { name: proposedName });
  const twin = entry("imported", { name: proposedName });
  const [conflict, available, same] = await Promise.all([
    preview(offer, [base, taken]),
    preview(offer, [base, twin]),
    preview(offer, [base], base.name),
  ]);
  assert.equal(conflict.update.status, "updated");
  assert.equal(conflict.saveAsNew.status, "name-taken");
  assert.equal(conflict.saveAsNew.result, null);
  assert.equal(conflict.saveAsNew.original.version, base.version);
  assert.match(conflict.html, /release-copy.*already taken/);
  assert.doesNotMatch(conflict.html, /1\.0\.0/);
  assert.equal(available.saveAsNew.status, "saved");
  assert.equal(same.saveAsNew.status, "invalid");
  assert.equal(same.saveAsNew.result, null);
  assert.match(same.html, /name must differ from the original/i);
});

test("only an unreadable file at the saved destination blocks the copy", async (t) => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base);
  const destination = entry("saved", { name: proposedName });
  const file = `${destination.id}.json`;
  await writeFile(join(root, file), "{}");
  const listing = await library.list();
  assert.deepEqual(listing.unreadable, [file]);
  await assert.rejects(
    answerBeltUpdate({
      offer,
      belt: JSON.parse(base.text),
      library,
      answer: { choice: "save-as-new", name: proposedName },
    }),
    LibraryClaimReadError,
  );
  const { update, saveAsNew, html } = await preview(
    offer,
    listing.entries,
    proposedName,
    listing.unreadable,
  );
  assert.equal(saveAsNew.status, "unavailable");
  assert.equal(saveAsNew.result, null);
  assert.equal(saveAsNew.original.version, base.version);
  assert.equal(update.status, "updated");
  assert.match(html, /unreadable.*no copy/i);
  assert.doesNotMatch(html, /1\.0\.0|[a-f0-9]{64}/);
  const other = await preview(
    offer,
    listing.entries,
    "another-copy",
    listing.unreadable,
  );
  assert.equal(other.saveAsNew.status, "saved");
  assert.deepEqual(await library.list(), listing);
});

test("a case-insensitive save cannot claim a differently cased unreadable file", async (t) => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base, caseInsensitiveFs);
  const destination = entry("saved", { name: proposedName });
  const file = `${destination.id.toUpperCase()}.json`;
  await writeFile(join(root, file), "{}");
  const listing = await library.list();
  assert.deepEqual(listing.unreadable, [file]);
  await assert.rejects(
    answerBeltUpdate({
      offer,
      belt: JSON.parse(base.text),
      library,
      answer: { choice: "save-as-new", name: proposedName },
    }),
    LibraryClaimReadError,
  );

  const impact = await previewBeltUpdateDiscovery({
    offer,
    ...listing,
    proposedName,
    caseSensitiveFilenames: false,
  });
  assert.equal(impact.saveAsNew.status, "unavailable");
  assert.equal(impact.saveAsNew.result, null);
  assert.equal(impact.saveAsNew.original.version, base.version);
  assert.equal(impact.update.status, "updated");
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.match(html, /unreadable.*no copy/i);
  assert.doesNotMatch(html, /1\.0\.0|[a-f0-9]{64}/i);
  assert.deepEqual(await library.list(), listing);
});

test("an unlisted .JSON file can block a copy even with an empty unreadable list", async (t) => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base, caseInsensitiveFs);
  const { id } = entry("saved", { name: proposedName });
  const path = join(root, `${id}.JSON`);
  await writeFile(path, "{}");
  const listing = await library.list();
  assert.deepEqual(listing, { entries: [base], unreadable: [] });
  const impact = await previewBeltUpdateDiscovery({
    offer,
    ...listing,
    proposedName,
    caseSensitiveFilenames: false,
    reader: library,
  });
  assert.equal(impact.update.status, "updated");
  assert.equal(impact.saveAsNew.status, "unavailable");
  assert.equal(impact.saveAsNew.result, null);
  assert.match(impact.saveAsNew.problem, /could not be confirmed/i);
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.doesNotMatch(html, /1\.0\.0|[a-f0-9]{64}/i);
  assert.equal(await readFile(path, "utf8"), "{}");
  assert.deepEqual(await library.list(), listing);
  await assert.rejects(
    answerBeltUpdate({
      offer,
      belt: JSON.parse(base.text),
      library,
      answer: { choice: "save-as-new", name: proposedName },
    }),
    LibraryClaimReadError,
  );
});

test("a listing cannot rule out an unlisted copy destination unless filenames are case-sensitive", async () => {
  const base = entry("imported");
  const offer = await sessionOffer(base);
  const input = { offer, entries: [base], unreadable: [], proposedName };
  for (const caseSensitiveFilenames of [false, undefined]) {
    const { update, saveAsNew } = await previewBeltUpdateDiscovery({
      ...input,
      caseSensitiveFilenames,
    });
    assert.equal(update.status, "updated");
    assert.equal(saveAsNew.status, "unavailable");
    assert.equal(saveAsNew.result, null);
    assert.match(saveAsNew.problem, /could not be confirmed/i);
  }
  const sensitive = await previewBeltUpdateDiscovery({
    ...input,
    caseSensitiveFilenames: true,
  });
  assert.equal(sensitive.saveAsNew.status, "saved");
});

test("a readable mixed-case destination omitted by search still owns the saved name", async (t) => {
  const base = entry("imported");
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base, caseInsensitiveFs);
  const taken = entry("saved", { name: proposedName });
  assert.equal((await library.put(taken.text, taken.origin)).status, "stored");
  await rename(join(root, `${taken.id}.json`), join(root, `${taken.id}.JsOn`));
  const listing = await library.list();
  assert.deepEqual(listing, { entries: [base], unreadable: [] });
  const impact = await previewBeltUpdateDiscovery({
    offer,
    ...listing,
    proposedName,
    reader: library,
  });
  const actual = await answerBeltUpdate({
    offer,
    library,
    belt: JSON.parse(base.text),
    answer: { choice: "save-as-new", name: proposedName },
  });
  assert.equal(actual.status, "name-taken");
  assert.equal(impact.saveAsNew.status, actual.status);
  assert.equal(impact.saveAsNew.result, null);
  assert.deepEqual(await library.get(taken.id), taken);
});

test("a case-only filename match needs known storage rules, and belt names stay distinct", async () => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const other = entry("saved", { name: "Release-Copy" });
  const { id } = entry("saved", { name: proposedName });
  const input = {
    offer,
    entries: [base, other],
    proposedName,
    unreadable: [`${id.slice(0, 8).toUpperCase()}${id.slice(8)}.json`],
  };
  const unknown = await previewBeltUpdateDiscovery(input);
  assert.equal(unknown.saveAsNew.status, "unavailable");
  assert.equal(unknown.saveAsNew.result, null);
  assert.match(unknown.saveAsNew.problem, /could not be confirmed/i);

  const sensitive = await previewBeltUpdateDiscovery({
    ...input,
    caseSensitiveFilenames: true,
  });
  assert.equal(sensitive.saveAsNew.status, "saved");
  assert.equal(sensitive.saveAsNew.result.name, proposedName);

  const distinct = await previewBeltUpdateDiscovery({
    ...input,
    caseSensitiveFilenames: false,
    proposedName: "RELEASE-COPY",
    reader: {
      async get(id) {
        return input.entries.find((entry) => entry.id === id);
      },
      async readOrThrow(id) {
        assert.equal(id, entry("saved", { name: "RELEASE-COPY" }).id);
        return undefined;
      },
    },
  });
  assert.equal(distinct.saveAsNew.status, "saved");
  assert.equal(distinct.saveAsNew.result.name, "RELEASE-COPY");
});

test("readable entries alone cannot confirm that a saved destination is free", async () => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const { update, saveAsNew } = await previewBeltUpdateDiscovery({
    offer,
    entries: [base],
    proposedName,
  });
  assert.equal(update.status, "updated");
  assert.equal(saveAsNew.status, "unavailable");
  assert.equal(saveAsNew.result, null);
  assert.match(saveAsNew.problem, /could not be checked/i);
});

test("a case-renamed original can be updated by ID without appearing in search", async (t) => {
  const base = entry("saved", curated);
  const { library, root } = await fileLibrary(t, base, caseInsensitiveFs);
  const file = `${base.id.toUpperCase()}.json`;
  await rename(join(root, `${base.id}.json`), join(root, file));
  const listing = await library.list();
  assert.deepEqual(listing, { entries: [], unreadable: [file] });
  const current = await library.get(base.id);
  assert.deepEqual(current, base);
  const offer = await sessionOffer(current);
  const impact = await previewBeltUpdateDiscovery({
    offer,
    ...listing,
    proposedName,
    caseSensitiveFilenames: false,
    reader: library,
  });
  assert.deepEqual(await library.get(base.id), base);
  assert.deepEqual(await library.list(), listing);
  assert.equal(impact.baseChanged, false);
  assert.equal(impact.update.status, "updated");
  assert.equal(impact.update.result.version, "2.10.0");
  assert.equal(impact.saveAsNew.status, "saved");
  assert.equal(impact.saveAsNew.original, null);
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.doesNotMatch(
    html,
    /fresh offer|later edits|remains available|[a-f0-9]{64}/i,
  );
  assert.match(html, /local search.*could not be confirmed/i);

  const actual = await answerBeltUpdate({
    offer,
    library,
    belt: JSON.parse(base.text),
    answer: { choice: "update" },
  });
  assert.equal(actual.status, impact.update.status);
  assert.equal(actual.entry.version, impact.update.result.version);
  assert.equal((await library.get(base.id)).version, actual.entry.version);
  assert.deepEqual(await library.list(), listing);
});

test("an original missing from search alone does not establish a change on storage with possible aliases", async () => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base);
  for (const unreadable of [[`${base.id.toUpperCase()}.json`], []]) {
    const input = { offer, entries: [], unreadable, proposedName };
    for (const caseSensitiveFilenames of [false, undefined]) {
      const impact = await previewBeltUpdateDiscovery({
        ...input,
        caseSensitiveFilenames,
      });
      assert.equal(impact.baseChanged, null);
      assert.equal(impact.update.status, "unavailable");
      assert.equal(impact.update.result, null);
      assert.match(impact.update.problem, /could not be confirmed/i);
      const html = renderNodes(beltUpdateDiscoveryView(impact).body);
      assert.doesNotMatch(html, /fresh offer|later edits/i);
    }
    const sensitive = await previewBeltUpdateDiscovery({
      ...input,
      caseSensitiveFilenames: true,
    });
    assert.equal(sensitive.baseChanged, true);
    assert.equal(sensitive.update.status, "changed");
  }
});

test("a fresh read supersedes stale search details for an edited or missing original", async () => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const edited = entry("saved", { tasks: ["edit reports"] });
  for (const current of [edited, undefined]) {
    const impact = await previewBeltUpdateDiscovery({
      offer,
      entries: [base],
      proposedName,
      reader: {
        async get(id) {
          return id === base.id ? current : undefined;
        },
        async readOrThrow() {
          return undefined;
        },
      },
    });
    assert.equal(impact.baseChanged, true);
    assert.equal(impact.update.status, "changed");
    assert.deepEqual(
      impact.update.original?.tasks,
      current && ["edit reports"],
    );
    assert.deepEqual(impact.saveAsNew.original, impact.update.original);
    assert.deepEqual(impact.saveAsNew.result.tasks, curated.tasks);
  }
});

test("a failed original lookup leaves the update unconfirmed and the copy independent", async () => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const reader = {
    async get() {
      throw new Error("internal read detail");
    },
    async readOrThrow() {
      return undefined;
    },
  };
  const impact = await previewBeltUpdateDiscovery({
    offer,
    entries: [base],
    unreadable: [],
    proposedName,
    reader,
  });
  assert.equal(impact.baseChanged, null);
  assert.equal(impact.update.status, "unavailable");
  assert.equal(impact.saveAsNew.status, "saved");
  const html = renderNodes(beltUpdateDiscoveryView(impact).body);
  assert.doesNotMatch(
    html,
    /fresh offer|later edits|internal read detail|remains available/i,
  );
});

test("a replacement must match the destination ID even when the reviewed text is current", async () => {
  const base = entry("imported", curated);
  base.id = entry("saved", curated).id;
  const { update, saveAsNew } = await preview(await sessionOffer(base), [base]);
  assert.equal(update.status, "changed");
  assert.equal(update.result, null);
  assert.equal(saveAsNew.status, "saved");
});

test("portable validation precedes a stale or missing original", async (t) => {
  const base = entry("imported", curated);
  const offer = await sessionOffer(base, true);
  const current = entry("imported", { tasks: ["edit reports"] });
  const { library } = await fileLibrary(t, current);
  const actual = await answerBeltUpdate({
    offer,
    belt: JSON.parse(base.text),
    library,
    answer: { choice: "update" },
  });
  assert.equal(actual.status, "invalid");
  assert.equal(
    actual.problems[0].message,
    "Portable tool servers require an origin.",
  );
  const { entries } = await library.list();
  for (const originals of [entries, []]) {
    const { baseChanged, update, saveAsNew, html } = await preview(
      offer,
      originals,
    );
    assert.equal(baseChanged, true);
    assert.equal(update.status, actual.status);
    assert.equal(update.problem, actual.problems[0].message);
    assert.equal(update.result, null);
    assert.deepEqual(
      update.original?.tasks,
      originals.length ? ["edit reports"] : undefined,
    );
    assert.equal(saveAsNew.status, "saved");
    assert.deepEqual(saveAsNew.result.tasks, curated.tasks);
    assert.ok(html.includes(update.problem));
    assert.doesNotMatch(html, /fresh offer/i);
  }
});

test("same-version edits block replacement and the copy uses only the reviewed metadata", async () => {
  const base = entry("saved", curated);
  const current = entry("saved", { tasks: ["edit reports"] });
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [current]);
  assert.equal(update.status, "changed");
  assert.equal(update.result, null);
  assert.deepEqual(update.original.tasks, ["edit reports"]);
  assert.deepEqual(saveAsNew.original, update.original);
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.result.tasks, curated.tasks);
  assert.match(html, /changed.*fresh offer/i);
  assert.match(html, /reviewed version/i);
  assert.doesNotMatch(html, /2\.10\.0/);
  const missing = await preview(offer, []);
  assert.equal(missing.update.status, "changed");
  assert.equal(missing.saveAsNew.original, null);
  assert.match(missing.html, /original.*unavailable/i);
});

test("a local-only gain fails portable validation but can be saved locally", async () => {
  const base = entry("imported", {
    tasks: ["QA", "check A & B"],
    category: "custom",
  });
  const { update, saveAsNew, html } = await preview(
    await sessionOffer(base, true),
    [base],
  );
  assert.equal(update.status, "invalid");
  assert.equal(update.result, null);
  assert.equal(saveAsNew.status, "saved");
  assert.deepEqual(saveAsNew.result.tasks, ["QA", "check A & B"]);
  assert.deepEqual(saveAsNew.result.taskFilters, ["check A & B"]);
  assert.equal(saveAsNew.result.category, "custom");
  assert.equal(saveAsNew.result.categoryFilter, null);
  assert.match(html, /check A &amp; B/);
  assert.match(html, /custom/);
  assert.match(html, /No category filter/);
  assert.match(html, /Portable tool servers require an origin/);
});

test("an offer at the version limit explains why only a copy can be saved", async () => {
  const base = entry("saved", { version: `1.${"9".repeat(60)}.0` });
  const offer = await sessionOffer(base);
  const { update, saveAsNew, html } = await preview(offer, [base]);
  assert.equal(update.status, "invalid");
  assert.equal(update.result, null);
  assert.equal(saveAsNew.status, "saved");
  assert.ok(html.includes(offer.updateUnavailableReason));
  assert.ok(!html.includes(offer.nextVersion));
});
