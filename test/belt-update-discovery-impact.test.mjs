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
import { searchIndex } from "../packages/core/src/index-search.ts";
import { refreshLibraryBeltIndex } from "../packages/core/src/library-belt-refresh.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";
import {
  beltUpdateDiscoveryView,
  previewBeltUpdateDiscovery,
} from "../packages/picker/src/belt-update-discovery-impact.ts";
import { handleFilteredNavigation } from "../packages/picker/src/filtered-result-navigation.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";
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

function versions(belts) {
  return belts.map(({ name, version }) => `${name}@${version}`).sort();
}

async function searchVersions(library) {
  const { matches } = await discoverBelts({
    library,
    needs: ["review releases"],
  });
  return versions(matches.map(({ candidate }) => candidate.entry));
}

async function answerAndRefresh(library, offer, choice, name = proposedName) {
  const actual = await answerBeltUpdate({
    offer,
    library,
    belt: JSON.parse(offer.entry.text),
    answer: choice === "update" ? { choice } : { choice, name },
  });
  assert.equal(actual.status, choice === "update" ? "updated" : "saved");
  const index = await openLocalIndex({ async read() {}, async replace() {} });
  const refresh = await refreshLibraryBeltIndex({ library, index });
  return { actual, index, refresh };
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
    taskFilterOrigin: "stated",
    categoryFilter: curated.category,
    categoryFilterOrigin: "stated",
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
  assert.match(html, /supplied listing/i);
});

for (const choice of ["update", "save-as-new"]) {
  test(`${choice} distinguishes listing IT from matching it in direct search`, async (t) => {
    const category = "software-development";
    const base = entry("saved", { name: "IT", category });
    const offer = await sessionOffer(base);
    const { library } = await fileLibrary(t, base);
    const name = "IT-help";
    const impact = await previewBeltUpdateDiscovery({
      offer,
      ...(await library.list()),
      reader: library,
      proposedName: name,
    });
    const { actual, index, refresh } = await answerAndRefresh(
      library,
      offer,
      choice,
      name,
    );
    const updating = choice === "update";
    const projected = updating ? impact.update : impact.saveAsNew;
    assert.equal(refresh.status, "refreshed");
    assert.equal(projected.resultListed, true);
    assert.equal((updating ? projected.result : projected.original).name, "IT");
    const hits = searchIndex(index.all(), { text: category }).hits;
    assert.ok(hits.some(({ id }) => id === base.id));
    // Ranking ignores categories and drops the only word in the original.
    const { matches } = await discoverBelts({
      library,
      needs: ["IT", category, "help"],
    });
    assert.deepEqual(
      matches.map(({ matched }) => matched),
      updating ? [] : [["help"]],
    );
    assert.deepEqual(
      versions(matches.map(({ candidate }) => candidate.entry)),
      updating ? [] : versions([actual.entry]),
    );

    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    const section = html.match(/<section>.*?<\/section>/gs)[updating ? 0 : 1];
    assert.doesNotMatch(section, /in direct library search/i);
    assert.match(
      section,
      updating
        ? /replaces IT .* in the library listing/i
        : /original remains available in the library listing/i,
    );
  });
}

test("a belt without metadata can have different worked-out categories after a rename", async () => {
  const base = entry("saved");
  const { update, saveAsNew, html } = await preview(await sessionOffer(base), [
    base,
  ]);
  for (const belt of [update.result, saveAsNew.result, saveAsNew.original]) {
    assert.equal(belt.origin, "saved");
    assert.deepEqual(belt.tasks, []);
    assert.deepEqual(belt.taskFilters, []);
    assert.equal(belt.taskFilterOrigin, null);
    assert.equal(belt.category, null);
    assert.equal(belt.categoryFilterOrigin, "worked-out");
  }
  assert.equal(update.result.categoryFilter, "other");
  assert.equal(saveAsNew.original.categoryFilter, "other");
  assert.equal(saveAsNew.result.categoryFilter, "writing-and-content");
  assert.match(html, /No stated tasks/);
  assert.match(html, /No stated category/);
  assert.match(html, /writing-and-content \(worked out by Tool Belts\)/);
});

for (const choice of ["update", "save-as-new"]) {
  test(`${choice} previews the worked-out filters used by navigation after refresh`, async (t) => {
    const updating = choice === "update";
    const name = updating ? "release" : "convert-pdf";
    const base = entry("saved", {
      name: updating ? "convert-pdf" : "release",
      tasks: ["QA"],
      category: "custom",
    });
    const offer = await sessionOffer(base);
    const { library } = await fileLibrary(t, base);
    const impact = await previewBeltUpdateDiscovery({
      offer,
      ...(await library.list()),
      reader: library,
      proposedName: name,
    });
    const { actual, index, refresh } = await answerAndRefresh(
      library,
      offer,
      choice,
      name,
    );
    assert.equal(refresh.status, "refreshed");
    const task = "convert pdf";
    const category = "documents-and-files";
    assert.deepEqual(applyIndexFilters(index.all(), { task, category }), []);
    const navigation = handleFilteredNavigation(index, {
      task: [task],
      category: [category],
    });
    assert.equal(navigation.ok, true);
    assert.deepEqual(
      navigation.state.result.hits.map(({ id }) => id),
      [actual.entry.id],
    );
    const match = navigation.state.session.details(actual.entry.id);
    const projected = updating ? impact.update : impact.saveAsNew;
    assert.equal(projected.status, actual.status);
    assert.deepEqual(projected.result.tasks, ["QA"]);
    assert.equal(projected.result.category, "custom");
    assert.deepEqual(projected.result.taskFilters, [task]);
    assert.equal(projected.result.categoryFilter, category);
    assert.equal(projected.result.taskFilterOrigin, match.tasks.origin);
    assert.equal(projected.result.categoryFilterOrigin, match.category.origin);
    const other = updating ? impact.saveAsNew.result : impact.update.result;
    assert.deepEqual(other.taskFilters, []);
    assert.equal(other.categoryFilter, "other");
    assert.deepEqual(
      impact.saveAsNew.original.taskFilters,
      impact.update.result.taskFilters,
    );
    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    const section = html.match(/<section>.*?<\/section>/gs)[updating ? 0 : 1];
    assert.match(
      section,
      /Stated tasks.*QA.*convert pdf \(worked out by Tool Belts\)/,
    );
    assert.match(
      section,
      /Stated category.*custom.*documents-and-files \(worked out by Tool Belts\)/,
    );
  });
}

test("overlapping previews check the proposed name each view displays", async (t) => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const { library } = await fileLibrary(t, base);
  const taken = entry("saved", { name: "taken" });
  assert.equal((await library.put(taken.text, taken.origin)).status, "stored");
  const input = {
    offer,
    ...(await library.list()),
    reader: library,
    proposedName: "first",
  };
  const first = previewBeltUpdateDiscovery(input);
  input.proposedName = taken.name;
  const second = previewBeltUpdateDiscovery(input);
  const [free, occupied] = await Promise.all([first, second]);
  const { actual } = await answerAndRefresh(
    library,
    offer,
    "save-as-new",
    "first",
  );
  assert.equal(free.proposedName, actual.entry.name);
  assert.equal(free.saveAsNew.status, actual.status);
  assert.equal(free.saveAsNew.result.name, actual.entry.name);
  assert.equal(free.saveAsNew.result.version, actual.entry.version);
  assert.doesNotMatch(
    renderNodes(beltUpdateDiscoveryView(free).body),
    /already taken/i,
  );
  assert.equal(occupied.proposedName, taken.name);
  assert.equal(occupied.saveAsNew.status, "name-taken");
  assert.match(
    renderNodes(beltUpdateDiscoveryView(occupied).body),
    /taken is already taken/i,
  );
});

test("both answers keep the reviewed offer and supplied listing from the start of a preview", async () => {
  const base = entry("saved", curated);
  const other = entry("imported", { name: "another", version: "3.0.0" });
  const nextOffer = await sessionOffer(other);
  const input = {
    offer: await sessionOffer(base),
    entries: [base],
    unreadable: [],
    caseSensitiveFilenames: true,
    proposedName,
  };
  const expected = await previewBeltUpdateDiscovery(input);
  const pending = previewBeltUpdateDiscovery(input);
  input.offer = nextOffer;
  input.entries = [other];
  assert.deepEqual(await pending, expected);

  const second = previewBeltUpdateDiscovery(input);
  input.offer.entry.version = "4.0.0";
  input.offer.items.length = 0;
  input.entries.length = 0;
  input.unreadable.push("other.json");
  const impact = await second;
  assert.equal(impact.reviewed.version, "3.0.0");
  assert.equal(impact.update.result.version, "3.1.0");
  assert.equal(impact.saveAsNew.original.name, "another");
  assert.equal(impact.saveAsNew.status, "saved");
  assert.equal(impact.saveAsNew.pickerRefresh, "refreshed");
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

for (const choice of ["update", "save-as-new"]) {
  test(`${choice} changes direct search while an unreadable file preserves picker results`, async (t) => {
    const base = entry("imported", curated);
    const offer = await sessionOffer(base);
    const { library, root } = await fileLibrary(t, base);
    const index = await openLocalIndex({ async read() {}, async replace() {} });
    const refresh = async () =>
      (await refreshLibraryBeltIndex({ library, index })).status;
    const filtered = () =>
      versions(applyIndexFilters(index.all(), { task: "review releases" }));
    assert.equal(await refresh(), "refreshed");
    assert.deepEqual(filtered(), versions([base]));
    const clean = await library.list();
    const other = join(root, "other.json");
    await writeFile(other, "{}");
    const incomplete = await library.list();
    const impact = await previewBeltUpdateDiscovery({
      offer,
      ...clean,
      reader: library,
      proposedName,
    });
    assert.deepEqual(await library.list(), incomplete);
    const projected = choice === "update" ? impact.update : impact.saveAsNew;
    assert.equal(projected.status, choice === "update" ? "updated" : "saved");
    assert.equal(
      projected.result.version,
      choice === "update" ? "2.10.0" : "1.0.0",
    );
    assert.deepEqual(projected.result.taskFilters, curated.tasks);
    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    const sections = html.match(/<section>.*?<\/section>/gs);
    assert.equal(sections.length, 2);
    for (const section of sections) {
      assert.match(
        section,
        /unreadable.*picker filters.*previous results.*complete refresh/i,
      );
      assert.doesNotMatch(section, /replaces .* in local search|other\.json/i);
    }

    const actual = await answerBeltUpdate({
      offer,
      library,
      belt: JSON.parse(base.text),
      answer: choice === "update" ? { choice } : { choice, name: proposedName },
    });
    assert.equal(actual.status, projected.status);
    const expected = versions(
      [actual.entry, projected.original].filter(Boolean),
    );
    assert.deepEqual(await searchVersions(library), expected);
    assert.equal(await refresh(), "preserved");
    assert.equal(projected.pickerRefresh, "preserved");
    assert.deepEqual(filtered(), versions([base]));

    await rm(other);
    const recovered = await previewBeltUpdateDiscovery({
      offer,
      ...incomplete,
      reader: library,
      proposedName,
    });
    assert.doesNotMatch(
      renderNodes(beltUpdateDiscoveryView(recovered).body),
      /unreadable|previous results/i,
    );
    assert.equal(await refresh(), "refreshed");
    assert.deepEqual(filtered(), expected);
  });
}

for (const alias of [false, true]) {
  test(`a copy file that becomes unreadable after listing blocks refresh at ${alias ? "a case alias" : "its exact name"}`, async (t) => {
    const base = entry("saved", curated);
    const offer = await sessionOffer(base);
    const { library, root } = await fileLibrary(
      t,
      base,
      alias ? caseInsensitiveFs : undefined,
    );
    const index = await openLocalIndex({ async read() {}, async replace() {} });
    const refresh = () => refreshLibraryBeltIndex({ library, index });
    assert.equal((await refresh()).status, "refreshed");
    const { id } = entry("saved", { name: proposedName });
    const file = `${alias ? id.toUpperCase() : id}.json`;
    let listings = 0;
    const impact = await previewBeltUpdateDiscovery({
      offer,
      ...(await library.list()),
      proposedName,
      caseSensitiveFilenames: !alias,
      reader: {
        get: library.get,
        async list() {
          listings++;
          return library.list();
        },
        async readOrThrow(destination) {
          await writeFile(join(root, file), "{}");
          return library.readOrThrow(destination);
        },
      },
    });
    assert.equal(impact.saveAsNew.status, "unavailable");
    const actual = await answerBeltUpdate({
      offer,
      library,
      belt: JSON.parse(base.text),
      answer: { choice: "update" },
    });
    assert.equal(actual.status, "updated");
    assert.equal(impact.update.status, actual.status);
    assert.deepEqual(await searchVersions(library), versions([actual.entry]));
    const { status } = await refresh();
    assert.equal(status, "preserved");
    assert.deepEqual(versions(index.all()), versions([base]));
    assert.equal(impact.update.pickerRefresh, status);
    assert.equal(impact.saveAsNew.pickerRefresh, status);
    assert.equal(impact.searchBasis, "live");
    assert.equal(listings, 2);
  });
}

test("a rejected record also preserves picker filters with no unreadable filenames", async () => {
  const base = entry("saved", curated);
  const other = entry("imported", { name: "other" });
  const { update, saveAsNew, html } = await preview(await sessionOffer(base), [
    { ...other, version: "1.0.0" },
    base,
  ]);
  assert.equal(update.status, "updated");
  assert.equal(saveAsNew.status, "saved");
  assert.equal(update.pickerRefresh, "preserved");
  assert.equal(saveAsNew.pickerRefresh, "preserved");
  assert.match(html, /unreadable.*picker filters.*previous results/i);
  assert.doesNotMatch(html, /other|[a-f0-9]{64}/);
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

for (const choice of ["update", "save-as-new"]) {
  for (const { scenario, alias, unknownCase, otherError } of [
    { scenario: "at its exact filename" },
    { scenario: "at a case alias on case-insensitive storage", alias: true },
    {
      scenario: "at a case alias with unknown filename rules",
      alias: true,
      unknownCase: true,
    },
    { scenario: "while retaining unrelated errors", otherError: true },
  ]) {
    test(`${choice} reconciles a removed copy file ${scenario}`, async (t) => {
      const base = entry("saved", curated);
      const offer = await sessionOffer(base);
      const { library, root } = await fileLibrary(
        t,
        base,
        alias ? caseInsensitiveFs : undefined,
      );
      const { id } = entry("saved", { name: proposedName });
      const file = `${alias ? id.toUpperCase() : id}.json`;
      await writeFile(join(root, file), "{");
      if (otherError) await writeFile(join(root, "other.json"), "{}");
      const listing = await library.list();
      assert.ok(listing.unreadable.includes(file));
      let listings = 0;
      const impact = await previewBeltUpdateDiscovery({
        offer,
        ...listing,
        proposedName,
        ...(unknownCase ? {} : { caseSensitiveFilenames: !alias }),
        reader: {
          get: library.get,
          async list() {
            listings++;
            return library.list();
          },
          async readOrThrow(destination) {
            await rm(join(root, file));
            return library.readOrThrow(destination);
          },
        },
      });
      const { actual, index, refresh } = await answerAndRefresh(
        library,
        offer,
        choice,
      );
      const projected = choice === "update" ? impact.update : impact.saveAsNew;
      assert.equal(projected.status, actual.status);
      assert.equal(projected.resultListed, true);
      const expected = versions(
        [actual.entry, projected.original].filter(Boolean),
      );
      assert.deepEqual(await searchVersions(library), expected);
      assert.equal(refresh.status, otherError ? "preserved" : "refreshed");
      if (!otherError) assert.deepEqual(versions(index.all()), expected);
      assert.equal(impact.update.pickerRefresh, refresh.status);
      assert.equal(impact.saveAsNew.pickerRefresh, refresh.status);
      assert.equal(impact.searchBasis, "live");
      assert.equal(listings, 2);
      assert.ok(listing.unreadable.includes(file));
    });
  }
}

for (const { scenario, removed, alias } of [
  { scenario: "a missing original becomes unreadable" },
  { scenario: "an unreadable original disappears", removed: true },
  {
    scenario:
      "an unreadable original alias disappears with unknown filename rules",
    removed: true,
    alias: true,
  },
]) {
  test(`both choices retry the listing when ${scenario}`, async (t) => {
    const base = entry("saved", curated);
    const offer = await sessionOffer(base);
    const { library, root } = await fileLibrary(
      t,
      base,
      alias ? caseInsensitiveFs : undefined,
    );
    await rm(join(root, `${base.id}.json`));
    const file = `${alias ? base.id.toUpperCase() : base.id}.json`;
    const path = join(root, file);
    if (removed) await writeFile(path, "{}");
    const initial = await library.list();
    assert.deepEqual(initial, {
      entries: [],
      unreadable: removed ? [file] : [],
    });
    let listings = 0;
    const impact = await previewBeltUpdateDiscovery({
      offer,
      proposedName,
      ...initial,
      reader: {
        get: library.get,
        readOrThrow: library.readOrThrow,
        async list() {
          const listing = await library.list();
          if (++listings === 1) {
            if (removed) await rm(path);
            else await writeFile(path, "{}");
          }
          return listing;
        },
      },
    });
    const { actual, refresh } = await answerAndRefresh(
      library,
      offer,
      "save-as-new",
    );
    assert.equal(impact.update.status, "changed");
    assert.equal(impact.saveAsNew.status, actual.status);
    assert.equal(refresh.status, removed ? "refreshed" : "preserved");
    assert.equal(impact.update.pickerRefresh, refresh.status);
    assert.equal(impact.saveAsNew.pickerRefresh, refresh.status);
    assert.equal(impact.searchBasis, "live");
    assert.equal(listings, 2);
  });
}

test("an unreadable original looks missing to get but still prevents a picker refresh", async (t) => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base);
  await writeFile(join(root, `${base.id}.json`), "{}");
  assert.equal(await library.get(base.id), undefined);
  const impact = await previewBeltUpdateDiscovery({
    offer,
    ...(await library.list()),
    proposedName,
    caseSensitiveFilenames: true,
    reader: library,
  });
  const { actual, refresh } = await answerAndRefresh(
    library,
    offer,
    "save-as-new",
  );
  assert.equal(impact.update.status, "changed");
  assert.equal(impact.saveAsNew.status, actual.status);
  assert.equal(refresh.status, "preserved");
  assert.equal(impact.searchBasis, "live");
  assert.equal(impact.update.pickerRefresh, refresh.status);
  assert.equal(impact.saveAsNew.pickerRefresh, refresh.status);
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
  assert.equal(impact.searchBasis, "live");
  assert.equal(impact.update.pickerRefresh, "refreshed");
  assert.equal(impact.saveAsNew.pickerRefresh, "refreshed");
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
  assert.equal(sensitive.saveAsNew.pickerRefresh, "preserved");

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
  assert.equal(update.pickerRefresh, "unconfirmed");
});

for (const choice of ["update", "save-as-new"]) {
  test(`${choice} recovers when the listing misses a readable original once`, async (t) => {
    const base = entry("saved", curated);
    const offer = await sessionOffer(base);
    let failed = false;
    const { library } = await fileLibrary(t, base, () => ({
      async readFile(path, encoding) {
        if (!failed && basename(path) === `${base.id}.json`) {
          failed = true;
          throw new Error("temporary read failure");
        }
        return readFile(path, encoding);
      },
    }));
    const impact = await previewBeltUpdateDiscovery({
      offer,
      entries: [],
      unreadable: [],
      proposedName,
      reader: library,
      caseSensitiveFilenames: true,
    });
    assert.equal(failed, true);
    const { actual, index, refresh } = await answerAndRefresh(
      library,
      offer,
      choice,
    );
    assert.equal(refresh.status, "refreshed");
    const projected = choice === "update" ? impact.update : impact.saveAsNew;
    assert.equal(impact.searchBasis, "live");
    assert.equal(projected.status, actual.status);
    assert.equal(projected.resultListed, true);
    assert.equal(projected.pickerRefresh, refresh.status);
    const expected = versions(
      [projected.result, projected.original].filter(Boolean),
    );
    assert.deepEqual(await searchVersions(library), expected);
    assert.deepEqual(versions(index.all()), expected);
    assert.match(
      renderNodes(beltUpdateDiscoveryView(impact).body),
      /original remains available/i,
    );
  });
}

test("a readable occupied destination retries the listing for both choices after a temporary read failure", async (t) => {
  const base = entry("saved", curated);
  const taken = entry("saved", { name: proposedName });
  const offer = await sessionOffer(base);
  let failed = false;
  const { library } = await fileLibrary(t, base, () => ({
    async readFile(path, encoding) {
      if (!failed && basename(path) === `${taken.id}.json`) {
        failed = true;
        throw new Error("temporary read failure");
      }
      return readFile(path, encoding);
    },
  }));
  assert.equal((await library.put(taken.text, taken.origin)).status, "stored");
  let listings = 0;
  const impact = await previewBeltUpdateDiscovery({
    offer,
    entries: [],
    proposedName,
    caseSensitiveFilenames: true,
    reader: {
      get: library.get,
      readOrThrow: library.readOrThrow,
      async list() {
        listings++;
        return library.list();
      },
    },
  });
  assert.equal(failed, true);
  assert.equal(impact.saveAsNew.status, "name-taken");
  assert.equal(impact.saveAsNew.result, null);
  const { actual, index, refresh } = await answerAndRefresh(
    library,
    offer,
    "update",
  );
  assert.equal(refresh.status, "refreshed");
  assert.deepEqual(versions(index.all()), versions([actual.entry, taken]));
  assert.equal(impact.searchBasis, "live");
  assert.equal(impact.update.pickerRefresh, refresh.status);
  assert.equal(impact.saveAsNew.pickerRefresh, refresh.status);
  assert.equal(listings, 2);
  assert.doesNotMatch(
    renderNodes(beltUpdateDiscoveryView(impact).body),
    /previous results/i,
  );
});

test("both choices check the shared retry against both IDs and any remaining errors", async () => {
  const base = entry("saved", curated);
  const taken = entry("saved", { name: proposedName });
  const offer = await sessionOffer(base);
  const failedCopy = { entries: [base], unreadable: [`${taken.id}.json`] };
  const alias = {
    entries: [base],
    unreadable: [`${taken.id.toUpperCase()}.json`],
  };
  const clean = { entries: [base], unreadable: [] };
  for (const {
    first,
    retry = first,
    caseSensitiveFilenames,
    copy = "name-taken",
    refresh = "unconfirmed",
  } of [
    { first: failedCopy },
    { first: clean, caseSensitiveFilenames: true },
    { first: clean, copy: "unavailable", caseSensitiveFilenames: true },
    {
      first: clean,
      retry: alias,
      copy: "unavailable",
      caseSensitiveFilenames: true,
    },
    {
      first: clean,
      retry: { entries: [base], unreadable: ["other.json"] },
      copy: "unavailable",
    },
    { first: failedCopy, copy: "saved" },
    { first: alias, copy: "saved", caseSensitiveFilenames: false },
    { first: alias, copy: "saved" },
    { first: alias, copy: "unavailable" },
    { first: alias },
    {
      first: failedCopy,
      retry: alias,
      copy: "saved",
      caseSensitiveFilenames: true,
      refresh: "preserved",
    },
    {
      first: failedCopy,
      retry: { entries: [taken], unreadable: [`${base.id}.json`] },
    },
    {
      first: failedCopy,
      retry: { entries: [base, taken], unreadable: ["other.json"] },
      refresh: "preserved",
    },
  ]) {
    let listings = 0;
    const impact = await previewBeltUpdateDiscovery({
      offer,
      entries: [base, taken],
      proposedName,
      caseSensitiveFilenames,
      reader: {
        async list() {
          listings++;
          return listings === 1 ? first : retry;
        },
        async get(id) {
          assert.equal(id, base.id);
          return base;
        },
        async readOrThrow(id) {
          assert.equal(id, taken.id);
          if (copy === "unavailable") throw new Error("internal read detail");
          return copy === "saved" ? undefined : taken;
        },
      },
    });
    assert.equal(impact.update.status, "updated");
    assert.equal(impact.saveAsNew.status, copy);
    assert.equal(listings, 2);
    assert.equal(impact.update.pickerRefresh, refresh);
    assert.equal(impact.saveAsNew.pickerRefresh, refresh);
    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    assert.doesNotMatch(html, /internal read detail/i);
    if (refresh === "preserved") {
      assert.equal(impact.searchBasis, "live");
      assert.match(html, /previous results/i);
    } else {
      assert.equal(impact.searchBasis, "unconfirmed");
      assert.doesNotMatch(html, /previous results/i);
    }
  }
});

test("a persistently missing original that conflicts with a successful ID read leaves both choices unconfirmed", async () => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  for (const listing of [
    { unreadable: [], caseSensitiveFilenames: true },
    { unreadable: [`${base.id}.json`] },
  ]) {
    const impact = await previewBeltUpdateDiscovery({
      offer,
      entries: [base],
      proposedName,
      ...listing,
      reader: {
        async list() {
          return { entries: [], unreadable: listing.unreadable };
        },
        async get() {
          return base;
        },
        async readOrThrow() {},
      },
    });
    assert.equal(impact.baseChanged, false);
    assert.equal(impact.searchBasis, "unconfirmed");
    assert.equal(impact.update.pickerRefresh, "unconfirmed");
    assert.equal(impact.saveAsNew.pickerRefresh, "unconfirmed");
    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    assert.match(html, /visibility.*could not be confirmed/i);
    assert.doesNotMatch(
      html,
      /original is unavailable|previous results|replaces/i,
    );
  }
});

for (const visible of [false, true]) {
  test(`both choices use one fresh listing when the original ${visible ? "returns to" : "leaves"} search`, async (t) => {
    const base = entry("saved", curated);
    const offer = await sessionOffer(base);
    const { library, root } = await fileLibrary(t, base, caseInsensitiveFs);
    const file = join(root, `${base.id}.json`);
    const hidden = join(root, `${base.id}.JSON`);
    if (visible) await rename(file, hidden);
    const stale = await library.list();
    if (visible) await rename(hidden, file);
    else await rename(file, hidden);
    assert.deepEqual(await library.get(base.id), base);
    let reads = 0;
    const impact = await previewBeltUpdateDiscovery({
      offer,
      ...stale,
      proposedName,
      reader: {
        get: library.get,
        readOrThrow: library.readOrThrow,
        async list() {
          reads++;
          return library.list();
        },
      },
    });
    assert.equal(impact.baseChanged, false);
    assert.equal(impact.update.status, "updated");
    assert.equal(impact.saveAsNew.status, "saved");
    assert.equal(impact.update.resultListed, visible);
    assert.equal(impact.saveAsNew.resultListed, true);
    assert.equal(impact.searchBasis, "live");
    assert.equal(
      impact.saveAsNew.original?.version,
      visible ? base.version : undefined,
    );
    assert.equal(reads, 1);
    const html = renderNodes(beltUpdateDiscoveryView(impact).body);
    if (visible) {
      assert.match(html, /replaces.*release.*2\.9\.5-beta\.1/i);
      assert.match(html, /remains available/i);
    } else {
      assert.doesNotMatch(html, /replaces|remains available/i);
      assert.match(html, /visibility.*could not be confirmed/i);
    }
    assert.deepEqual(
      await searchVersions(library),
      visible ? versions([base]) : [],
    );
    const saved = await answerBeltUpdate({
      offer,
      library,
      belt: JSON.parse(base.text),
      answer: { choice: "save-as-new", name: proposedName },
    });
    assert.equal(saved.status, "saved");
    assert.deepEqual(
      await searchVersions(library),
      versions(
        [impact.saveAsNew.result, impact.saveAsNew.original].filter(Boolean),
      ),
    );
  });
}

test("ID reads cannot confirm search membership or stale file errors without a fresh listing", async (t) => {
  const base = entry("saved", curated);
  const offer = await sessionOffer(base);
  const { library, root } = await fileLibrary(t, base);
  const other = join(root, "other.json");
  await writeFile(other, "{}");
  const stale = await library.list();
  assert.deepEqual(stale.unreadable, ["other.json"]);
  await rm(other);
  const rejected = { ...entry("saved", { name: "other" }), version: "1.0.0" };
  const reader = { get: library.get, readOrThrow: library.readOrThrow };
  const failed = {
    ...reader,
    async list() {
      throw new Error("internal listing detail");
    },
  };
  for (const lookup of [reader, failed]) {
    for (const listing of [
      stale,
      { entries: [base, rejected], unreadable: [] },
      { entries: [base], unreadable: [] },
      { entries: [], unreadable: [] },
    ]) {
      const impact = await previewBeltUpdateDiscovery({
        offer,
        ...listing,
        proposedName,
        reader: lookup,
      });
      assert.equal(impact.update.status, "updated");
      assert.equal(impact.saveAsNew.status, "saved");
      assert.equal(impact.searchBasis, "unconfirmed");
      assert.equal(impact.update.pickerRefresh, "unconfirmed");
      assert.equal(impact.saveAsNew.pickerRefresh, "unconfirmed");
      const html = renderNodes(beltUpdateDiscoveryView(impact).body);
      assert.match(html, /picker refresh could not be confirmed/i);
      assert.doesNotMatch(html, /previous results|other\.json/i);
      assert.match(html, /supplied listing/i);
      assert.match(html, /visibility.*could not be confirmed/i);
      assert.doesNotMatch(
        html,
        /remains available|original is unavailable|internal listing detail|replaces/i,
      );
    }
  }
  const { actual, index, refresh } = await answerAndRefresh(
    library,
    offer,
    "update",
  );
  assert.equal(refresh.status, "refreshed");
  assert.deepEqual(versions(index.all()), versions([actual.entry]));
});

test("a stale destination cannot supply the filters for a newly saved copy", async () => {
  const base = entry("saved", curated);
  const oldCopy = entry("saved", {
    name: proposedName,
    tasks: ["edit reports"],
  });
  const impact = await previewBeltUpdateDiscovery({
    offer: await sessionOffer(base),
    entries: [base, oldCopy],
    unreadable: [],
    proposedName,
    reader: {
      async get() {
        return base;
      },
      async readOrThrow() {
        return undefined;
      },
    },
  });
  assert.equal(impact.saveAsNew.status, "saved");
  assert.deepEqual(impact.saveAsNew.result.taskFilters, curated.tasks);
  assert.equal(impact.saveAsNew.result.categoryFilter, curated.category);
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
  assert.equal(impact.searchBasis, "live");
  assert.equal(impact.update.pickerRefresh, "preserved");
  assert.equal(impact.saveAsNew.pickerRefresh, "preserved");
  assert.deepEqual(impact.update.result.taskFilters, curated.tasks);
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
    assert.deepEqual(
      impact.update.original?.taskFilters,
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
  const clean = { entries: [], unreadable: [] };
  const conflicting = await previewBeltUpdateDiscovery({
    offer,
    ...clean,
    proposedName,
    reader: {
      ...reader,
      async list() {
        return clean;
      },
    },
  });
  assert.equal(conflicting.searchBasis, "unconfirmed");
  assert.equal(conflicting.update.pickerRefresh, "unconfirmed");
  assert.equal(conflicting.saveAsNew.pickerRefresh, "unconfirmed");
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
  assert.match(
    html,
    /copy keeps the reviewed text, stated tasks and category, excluding later edits, and starts at version 1\.0\.0/i,
  );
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
  assert.equal(saveAsNew.result.taskFilterOrigin, "stated");
  assert.equal(saveAsNew.result.category, "custom");
  assert.equal(saveAsNew.result.categoryFilter, "writing-and-content");
  assert.equal(saveAsNew.result.categoryFilterOrigin, "worked-out");
  assert.match(html, /check A &amp; B/);
  assert.match(html, /custom/);
  assert.match(html, /writing-and-content \(worked out by Tool Belts\)/);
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
