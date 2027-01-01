import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { EXPORT_CLEARANCE_NOTICE } from "../packages/core/src/library-portability-review.ts";
import { reviewLibraryPortabilityRevisionReturn } from "../packages/picker/src/library-portability-revision-return.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function server(name, portable = false) {
  return {
    kind: "tool",
    server: name,
    ...(portable ? { url: "https://tools.example.org/mcp" } : {}),
    tools: [{ name: "inspect", fingerprint: `sha256:${"a".repeat(64)}` }],
  };
}

function entry(items, origin = "saved", version = "1.0.0") {
  const name = "site-review";
  return {
    id: `${origin}-copy`,
    origin,
    name,
    version,
    storedAt: "2026-12-30T12:00:00.000Z",
    text: JSON.stringify({ format_version: 1, name, version, items }, null, 2),
  };
}

async function files(root) {
  const contents = new Map();
  for (const file of await readdir(root)) {
    contents.set(file, await readFile(join(root, file)));
  }
  return contents;
}

async function review(selected, list) {
  let calls = 0;
  const result = await reviewLibraryPortabilityRevisionReturn(selected, {
    list() {
      calls++;
      return list();
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.exportCleared, false);
  assert.ok(renderUpdate(result.view).main.includes(EXPORT_CLEARANCE_NOTICE));
  return result;
}

test("a second handle reorders servers, supplies an address and adds a local server at the same version", async (t) => {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "portability-return-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
  const library = openBeltLibrary(options);
  const editor = openBeltLibrary(options);
  const original = entry([server("alpha"), server("beta")]);
  const saved = await library.put(original.text, "saved");
  const twin = await library.put(
    entry([server("other", true)]).text,
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(twin.status, "stored");

  const revised = entry([
    server("beta"),
    server("alpha", true),
    server("gamma"),
  ]);
  const write = await editor.replaceIfUnchanged(
    saved.entry.id,
    original.text,
    revised.text.replaceAll("\n", "\r\n"),
    "saved",
  );
  assert.equal(write.status, "stored");
  const before = await files(root);
  const result = await review(saved.entry, () => library.list());
  assert.equal(result.status, "revised");
  assert.deepEqual(result.differences, {
    text: true,
    version: false,
    origin: false,
  });
  assert.equal(result.current.id, saved.entry.id);
  assert.equal(result.previous.needsEditing, true);
  assert.equal(result.current.needsEditing, true);
  const changes = result.changes;
  assert.deepEqual(
    changes.resolved.map((issue) => issue.server),
    ["alpha"],
  );
  assert.deepEqual(
    changes.new.map((issue) => issue.server),
    ["gamma"],
  );
  assert.equal(changes.new[0].scope, "portable-only");
  assert.equal(changes.new[0].field, "items[2]");
  assert.equal(changes.continuing.length, 1);
  const moved = changes.continuing[0];
  assert.equal(moved.previous.server, "beta");
  assert.equal(moved.current.server, "beta");
  assert.equal(moved.previous.field, "items[1]");
  assert.equal(moved.current.field, "items[0]");
  assert.notEqual(moved.previous.line, moved.current.line);
  const html = renderUpdate(result.view).main;
  assert.match(html, /text changed/i);
  assert.match(html, /Resolved.*alpha.*Continuing.*beta.*New.*gamma/s);
  assert.match(html, /alpha.*Previously at items\[0\]/s);
  assert.match(html, /beta.*Now at items\[0\].*Previously at items\[1\]/s);
  assert.ok(html.includes(changes.new[0].fix));
  assert.doesNotMatch(html, /other|https:|sha256:/);

  const imported = await review(twin.entry, () => library.list());
  assert.equal(imported.status, "unchanged");
  assert.equal(imported.current.origin, "imported");
  assert.equal(imported.current.formatPortable, true);
  assert.deepEqual(imported.changes, { resolved: [], continuing: [], new: [] });
  assert.deepEqual(await files(root), before);
});

test("same-version YAML correction uses the retained text even when the caller changes it during listing", async () => {
  const selected = entry([]);
  selected.text = [
    "format_version: 1",
    "name: site-review",
    "version: 1.0.0",
    "items:",
    "  - kind: tool",
    "    server: preview",
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${"b".repeat(64)}`,
    "",
  ].join("\r\n");
  const corrected = selected.text.replace(
    "    tools:",
    "    package: npm:preview@1.2.3\r\n    tools:",
  );
  const result = await review(selected, async () => {
    selected.text = corrected;
    return { entries: [selected], unreadable: [] };
  });
  assert.equal(result.status, "revised");
  assert.equal(result.current.formatPortable, true);
  assert.equal(result.current.exportCleared, false);
  assert.deepEqual(
    result.changes.resolved.map((p) => p.server),
    ["preview"],
  );
  assert.deepEqual(result.changes.new, []);
  assert.deepEqual(result.changes.continuing, []);
});

test("the imported copy keeps its own history across a version change", async () => {
  const selected = entry([server("preview", true)], "imported");
  const current = entry([server("preview", true)], "imported", "2.0.0");
  const saved = entry([server("preview")]);
  const result = await review(selected, async () => ({
    entries: [saved, current],
    unreadable: [],
  }));
  assert.equal(result.status, "revised");
  assert.equal(result.differences.version, true);
  assert.equal(result.previous.version, "1.0.0");
  assert.equal(result.current.version, "2.0.0");
  assert.deepEqual(result.changes, { resolved: [], continuing: [], new: [] });
  const unchanged = await review(saved, async () => ({
    entries: [current, saved],
    unreadable: [],
  }));
  assert.equal(unchanged.status, "unchanged");
  assert.equal(unchanged.changes.continuing[0].current.server, "preview");
});

test("a same-name alternative, including a changed origin under the old id, never resolves the selected problems", async () => {
  const selected = entry([server("preview")]);
  const imported = entry([server("preview", true)], "imported");
  for (const candidate of [imported, { ...imported, id: selected.id }]) {
    const result = await review(selected, async () => ({
      entries: [candidate],
      unreadable: [],
    }));
    assert.equal(result.status, "alternative");
    assert.equal(result.alternative.origin, "imported");
    assert.equal(result.changes, null);
    assert.match(renderUpdate(result.view).main, /alternative.*imported/i);
  }
  const missing = await review(selected, async () => ({
    entries: [],
    unreadable: [],
  }));
  assert.equal(missing.status, "missing");
  assert.equal(missing.changes, null);
  assert.match(renderUpdate(missing.view).main, /missing/i);
});

test("failed or partial reads give no comparison even when the selected id is present", async () => {
  const selected = entry([server("preview")]);
  const failed = await review(selected, async () => {
    throw new Error("synthetic failure");
  });
  assert.equal(failed.status, "incomplete");
  assert.equal(failed.reason, "read-failed");
  assert.equal(failed.changes, null);
  assert.match(renderUpdate(failed.view).main, /incomplete/i);
  assert.doesNotMatch(JSON.stringify(failed), /synthetic failure/);

  const partial = await review(selected, async () => ({
    entries: [selected],
    unreadable: ["broken.json"],
  }));
  assert.equal(partial.status, "incomplete");
  assert.equal(partial.reason, "unreadable-records");
  assert.deepEqual(partial.unreadable, ["broken.json"]);
  assert.equal(partial.changes, null);
  assert.match(renderUpdate(partial.view).main, /incomplete/i);
});

test("a failed read of the retained copy shows a generic incomplete view without retrying", async () => {
  const current = entry([server("alpha")]);
  for (const field of Object.keys(current)) {
    let reads = 0;
    const selected = {
      ...current,
      get [field]() {
        reads++;
        throw new Error("synthetic failure");
      },
    };
    const result = await reviewLibraryPortabilityRevisionReturn(selected, {
      list: async () => ({ entries: [current], unreadable: [] }),
    });
    assert.equal(reads, 1);
    assert.equal(result.status, "incomplete");
    assert.equal(result.reason, "read-failed");
    assert.deepEqual(result.unreadable, []);
    assert.equal(result.changes, null);
    assert.equal(result.exportCleared, false);
    const html = renderUpdate(result.view).main;
    assert.match(html, /incomplete/i);
    assert.ok(html.includes(EXPORT_CLEARANCE_NOTICE));
    assert.doesNotMatch(
      JSON.stringify(result),
      /synthetic failure|site-review/,
    );
  }
});

test("failure to copy the unreadable list is a read failure even with no entries", async () => {
  const selected = entry([server("alpha")]);
  const unreadable = ["broken.json"];
  Object.defineProperty(unreadable, 0, {
    get() {
      throw new Error("synthetic failure");
    },
  });
  for (const listing of [
    { entries: [], unreadable },
    { entries: [selected] },
  ]) {
    const result = await review(selected, async () => listing);
    assert.equal(result.status, "incomplete");
    assert.equal(result.reason, "read-failed");
    assert.deepEqual(result.unreadable, []);
    assert.equal(result.changes, null);
    assert.doesNotMatch(JSON.stringify(result), /synthetic failure/);
  }
});

test("shared diagnostics keep their own field and scope when server positions change", async () => {
  const broken = { ...server("preview"), tools: [] };
  const selected = entry([broken, server("other", true)]);
  const current = entry([
    server("other", true),
    { ...broken, url: "https://tools.example.org/mcp" },
  ]);
  const result = await review(selected, async () => ({
    entries: [current],
    unreadable: [],
  }));
  assert.deepEqual(
    result.changes.resolved.map((p) => p.scope),
    ["portable-only"],
  );
  assert.deepEqual(result.changes.new, []);
  const [pair] = result.changes.continuing;
  assert.equal(pair.current.scope, "shared");
  assert.equal(pair.current.server, "preview");
  assert.equal(pair.previous.field, "items[0].tools");
  assert.equal(pair.current.field, "items[1].tools");
});

async function compareCopies(selected, current) {
  return review(selected, async () => ({ entries: [current], unreadable: [] }));
}

function assertIncomplete(result, ...ids) {
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "unreadable-records");
  assert.deepEqual(result.unreadable, ids);
  assert.equal(result.changes, null);
  assert.ok(!("alternative" in result));
  const html = renderUpdate(result.view).main;
  assert.match(html, /incomplete/i);
  assert.doesNotMatch(html, /<h2>|Review it separately/);
  return html;
}

test("a duplicate key in either copy prevents comparing unchecked warnings", async () => {
  const selected = entry([server("alpha")]);
  const broken = {
    ...selected,
    text: selected.text.replace(
      '"items":',
      '"description":"one","description":"two","items":',
    ),
  };
  for (const [before, after, label] of [
    [selected, broken, "Current"],
    [broken, selected, "Previous"],
  ]) {
    const html = assertIncomplete(
      await compareCopies(before, after),
      selected.id,
    );
    assert.ok(html.includes(label));
    assert.match(html, /Duplicate mapping key\./);
    assert.match(html, /description, line 5/);
    assert.match(html, /Keep only one value for this key\./);
  }

  const corrected = broken.text.replace('"description":"two",', "");
  const result = await compareCopies(selected, {
    ...selected,
    text: corrected,
  });
  assert.equal(result.changes.continuing[0].current.server, "alpha");
});

test("reader size and nesting failures are shown for both copies", async () => {
  const selected = entry([server("alpha")]);
  const oversized = {
    ...selected,
    text: " ".repeat(256 * 1024) + selected.text,
  };
  const nested = { ...selected, text: "[".repeat(12) + "0" + "]".repeat(12) };
  const html = assertIncomplete(
    await compareCopies(oversized, nested),
    selected.id,
  );
  assert.match(html, /Previous.*Belt exceeds the maximum size\./s);
  assert.match(html, /Current.*Maximum nesting depth exceeded\./s);
});

test("an addressless server is readable only as a saved alternative", async () => {
  const saved = entry([server("alpha")]);
  const imported = entry([server("alpha")], "imported");
  assert.equal(readBelt(saved.text, "local").ok, true);
  assert.equal(readBelt(imported.text, "portable").ok, false);
  const fromImport = await compareCopies(
    entry([server("alpha", true)], "imported"),
    saved,
  );
  assert.equal(fromImport.status, "alternative");
  assert.equal(fromImport.alternative.id, saved.id);
  for (const candidate of [imported, { ...imported, id: saved.id }]) {
    assertIncomplete(await compareCopies(saved, candidate), candidate.id);
  }
});

test("shared schema errors block alternatives but remain comparable on the selected copy", async () => {
  const broken = { ...server("alpha", true), tools: [] };
  for (const origin of ["saved", "imported"]) {
    const selected = entry([server("alpha", true)], origin);
    const current = entry([broken], origin);
    const result = await compareCopies(selected, current);
    assert.equal(result.status, "revised");
    assert.deepEqual(fields(result.changes.new), ["items[0].tools"]);
    assertIncomplete(
      await compareCopies(selected, { ...current, id: "replacement" }),
      "replacement",
    );
  }
});

test("malformed alternatives are unreadable even under the old id", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported");
  for (const candidate of [
    { ...imported, text: undefined },
    { ...imported, text: "" },
    { ...imported, origin: "unknown" },
    { ...imported, storedAt: null },
    { ...imported, version: 2 },
    { ...imported, id: selected.id, text: undefined },
    { ...selected, name: undefined },
  ]) {
    assertIncomplete(await compareCopies(selected, candidate), candidate.id);
  }
  assertIncomplete(
    await compareCopies(selected, { ...imported, id: undefined }),
    "invalid-library-entry",
  );
});

test("a reused id cannot turn another belt into a comparison or an alternative", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported");
  const other = {
    ...selected,
    name: "different-belt",
    text: imported.text.replace(selected.name, "different-belt"),
  };
  const missing = await compareCopies(selected, other);
  assert.equal(missing.status, "missing");
  assert.equal(missing.changes, null);
  for (const entries of [
    [other, imported],
    [imported, other],
  ]) {
    const result = await review(selected, async () => ({
      entries,
      unreadable: [],
    }));
    assert.equal(result.status, "alternative");
    assert.equal(result.alternative.id, imported.id);
    assert.equal(result.alternative.name, selected.name);
    assert.equal(result.changes, null);
    assert.doesNotMatch(renderUpdate(result.view).main, /different-belt/);
  }
});

test("the retained and current name and version must agree with their own text", async () => {
  const selected = entry([server("alpha")]);
  const current = entry([server("alpha", true)]);
  for (const [original, replacement] of [
    [selected.name, "different-belt"],
    [selected.version, "2.0.0"],
  ]) {
    for (const [before, after] of [
      [
        selected,
        { ...current, text: current.text.replace(original, replacement) },
      ],
      [
        { ...selected, text: selected.text.replace(original, replacement) },
        current,
      ],
    ]) {
      const html = assertIncomplete(
        await compareCopies(before, after),
        selected.id,
      );
      assert.doesNotMatch(html, /passes the format checks|Resolved/);
    }
  }
  assertIncomplete(
    await compareCopies(selected, { ...current, name: "different-belt" }),
    current.id,
  );
});

test("retained and listed identities must be nonblank even when the text agrees", async () => {
  const selected = entry([server("alpha")]);
  for (const field of ["id", "name", "version"]) {
    for (const blank of ["", "  "]) {
      const broken = { ...selected, [field]: blank };
      if (field !== "id")
        broken.text = broken.text.replace(selected[field], blank);
      const id = field === "id" ? "invalid-library-entry" : selected.id;
      assertIncomplete(await compareCopies(broken, selected), id);
      assertIncomplete(await compareCopies(selected, broken), id);
    }
  }
});

test("a contradictory name cannot hide the selection or its alternative", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported");
  const wrongLabel = { ...selected, name: "wrong-label" };
  assertIncomplete(await compareCopies(wrongLabel, selected), selected.id);
  assertIncomplete(
    await compareCopies(selected, { ...imported, name: "wrong-label" }),
    imported.id,
  );
});

test("offering an alternative requires consistent identities for both copies", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported", "2.0.0");
  for (const candidate of [imported, { ...imported, id: selected.id }]) {
    for (const text of [
      candidate.text.replace(candidate.name, "different-belt"),
      candidate.text.replace(candidate.version, "3.0.0"),
    ]) {
      assertIncomplete(
        await compareCopies(selected, { ...candidate, text }),
        candidate.id,
      );
    }
  }
  assertIncomplete(
    await compareCopies({ ...selected, version: "3.0.0" }, imported),
    selected.id,
  );
  const result = await compareCopies(selected, imported);
  assert.equal(result.status, "alternative");
  assert.equal(result.alternative.version, imported.version);
});

test("a malformed listing cannot establish that a selection is missing", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported");
  const other = {
    ...imported,
    name: "different-belt",
    text: imported.text.replace(imported.name, "different-belt"),
  };
  for (const record of [
    { ...imported, name: undefined },
    { ...imported, name: "" },
    { ...other, version: null },
    { ...other, storedAt: undefined },
    { ...other, origin: "unknown" },
    { ...other, text: undefined },
  ]) {
    assertIncomplete(await compareCopies(selected, record), imported.id);
  }
  assertIncomplete(
    await compareCopies(selected, { ...other, id: undefined }),
    "invalid-library-entry",
  );
  assert.equal((await compareCopies(selected, other)).status, "missing");
});

test("conflicting copies of one name and origin are incomplete in either order, even under distinct ids", async () => {
  const selected = entry([server("alpha")]);
  for (const origin of ["imported", "saved"]) {
    const first = entry([server("alpha", true)], origin);
    const newer = entry([server("alpha", true)], origin, "2.0.0");
    for (const other of [newer, { ...first, text: "" }]) {
      const second = { ...other, id: "second" };
      for (const entries of [
        [first, second],
        [second, first],
      ]) {
        const result = await review(selected, async () => ({
          entries,
          unreadable: [],
        }));
        assertIncomplete(result, first.id, second.id);
      }
    }
  }
});

test("an unchosen namesake must parse and agree with its record in either order", async () => {
  const selected = entry([server("alpha")]);
  const corrected = entry([server("alpha", true)]);
  const other = entry([server("beta", true)], "imported");
  for (const chosen of [corrected, { ...corrected, id: "replacement" }]) {
    for (const text of [
      "",
      other.text.replace(other.name, "different-belt"),
      other.text.replace(other.version, "2.0.0"),
    ]) {
      const broken = { ...other, text };
      for (const entries of [
        [chosen, broken],
        [broken, chosen],
      ]) {
        const result = await review(selected, async () => ({
          entries,
          unreadable: [],
        }));
        assertIncomplete(result, other.id);
      }
    }
  }
});

test("a partial listing includes an alternative that fails its origin check", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("beta")], "imported");
  const result = await review(selected, async () => ({
    entries: [imported],
    unreadable: ["broken.json"],
  }));
  assertIncomplete(result, "broken.json", imported.id);
});

test("both broken namesakes are reported with parse details for the chosen copy", async () => {
  const selected = entry([server("alpha")]);
  const other = entry([server("beta", true)], "imported");
  const result = await review(selected, async () => ({
    entries: [
      { ...other, text: "" },
      { ...selected, text: "" },
    ],
    unreadable: [],
  }));
  const html = assertIncomplete(result, other.id, selected.id);
  assert.match(html, /Current copy.*Belt is empty.*Provide a belt mapping/);
});

test("an already partial listing also reports a broken namesake", async () => {
  const selected = entry([server("alpha")]);
  const other = entry([server("beta", true)], "imported");
  const result = await review(selected, async () => ({
    entries: [selected, { ...other, text: "" }],
    unreadable: ["broken.json"],
  }));
  assertIncomplete(result, "broken.json", other.id);
});

test("without the selected id a same-origin alternative takes precedence in either order", async () => {
  for (const origin of ["saved", "imported"]) {
    const selected = entry([server("alpha", true)], origin);
    const replacement = { ...selected, id: "replacement" };
    const other = entry(
      [server("beta", true)],
      origin === "saved" ? "imported" : "saved",
    );
    for (const entries of [
      [replacement, other],
      [other, replacement],
    ]) {
      const result = await review(selected, async () => ({
        entries,
        unreadable: [],
      }));
      assert.equal(result.status, "alternative");
      assert.equal(result.alternative.id, replacement.id);
      assert.equal(result.changes, null);
    }
  }
});

test("a duplicate alternative id is ambiguous across the entire listing in either order", async () => {
  const selected = entry([server("alpha")]);
  const imported = entry([server("alpha", true)], "imported");
  const newer = entry([server("alpha", true)], "imported", "2.0.0");
  for (const other of [newer, { ...newer, name: "another-belt" }]) {
    for (const entries of [
      [imported, other],
      [other, imported],
    ]) {
      const result = await review(selected, async () => ({
        entries,
        unreadable: [],
      }));
      assertIncomplete(result, imported.id);
    }
  }
});

function fields(issues) {
  return issues.map((issue) => issue.field);
}

async function mixedItems() {
  const readme = await readFile(
    new URL("../README.md", import.meta.url),
    "utf8",
  );
  const example = readme
    .split("### A Belt File")[1]
    .match(/```yaml\r?\n([\s\S]*?)\r?\n```/)[1]
    .replace("<full commit id>", "a".repeat(40))
    .replace("<hash of the tool's definition>", "b".repeat(64))
    .replace("<hash of the tool's definition>", "c".repeat(64));
  const valid = readBelt(example, "portable");
  assert.equal(valid.ok, true);
  return valid.belt.items;
}

function withTasks(tasks) {
  const copy = entry([server("alpha", true)]);
  copy.text = JSON.stringify({ ...JSON.parse(copy.text), tasks }, null, 2);
  return copy;
}

test("changing the duplicated task at the same position resolves one warning and adds another", async () => {
  const { changes } = await compareCopies(
    withTasks(["build", "test", "build"]),
    withTasks(["build", "test", "test"]),
  );
  assert.deepEqual(changes.continuing, []);
  assert.deepEqual(fields(changes.resolved), ["tasks[2]"]);
  assert.deepEqual(fields(changes.new), ["tasks[2]"]);
  assert.match(changes.resolved[0].fix, /tasks\[0\]/);
  assert.match(changes.new[0].fix, /tasks\[1\]/);
});

test("moving repeated tasks preserves each occurrence and displays only the current fixes", async () => {
  const { changes, view } = await compareCopies(
    withTasks(["build", "build", "test", "build", ""]),
    withTasks(["", "build", "build", "test", "build"]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ previous, current }) => [
      previous.field,
      current.field,
    ]),
    [
      ["tasks[1]", "tasks[2]"],
      ["tasks[3]", "tasks[4]"],
      ["tasks[4]", "tasks[0]"],
    ],
  );
  const html = renderUpdate(view).main;
  const { previous, current } = changes.continuing[0];
  assert.ok(
    html.includes(`Previously at ${previous.field}, line ${previous.line}`),
  );
  assert.ok(html.includes(`Now at ${current.field}, line ${current.line}`));
  assert.ok(html.includes(current.fix));
  assert.ok(!html.includes(previous.fix));
});

test("non-text tasks keep type errors with the same value across a reorder", async () => {
  const { changes } = await compareCopies(
    withTasks([false, { a: 1, b: 2 }]),
    withTasks([{ b: 2, a: 1 }, 0]),
  );
  assert.deepEqual(fields(changes.resolved), ["tasks[0]"]);
  assert.deepEqual(fields(changes.new), ["tasks[1]"]);
  assert.equal(changes.continuing.length, 1);
  assert.equal(changes.continuing[0].previous.field, "tasks[1]");
  assert.equal(changes.continuing[0].current.field, "tasks[0]");
});

test("a moved found_on warning follows the README skill and its value", async () => {
  const [skill, tools] = await mixedItems();
  const { changes, view } = await compareCopies(
    entry([{ ...skill, found_on: ["Bad Site", "skills.sh"] }, tools]),
    entry([tools, { ...skill, found_on: ["skills.sh", "Bad Site"] }]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.equal(changes.continuing.length, 1);
  const [{ previous, current }] = changes.continuing;
  assert.equal(previous.field, "items[0].found_on[0]");
  assert.equal(current.field, "items[1].found_on[1]");
  const html = renderUpdate(view).main;
  assert.ok(
    html.includes(`Previously at ${previous.field}, line ${previous.line}`),
  );
  assert.ok(html.includes(`Now at ${current.field}, line ${current.line}`));
  assert.ok(html.includes(current.fix));
});

function yamlCopy(item) {
  const text = [
    "format_version: 1",
    "name: site-review",
    "version: 1.0.0",
    "items:",
    ...item,
  ].join("\n");
  return { ...entry([]), text };
}

for (const [key, item] of [
  [
    "tools[0].timeout",
    [
      "  - kind: tool",
      "    server: alpha",
      "    package: npm:alpha@1.0.0",
      "    tools:",
      "      - name: inspect",
      `        fingerprint: sha256:${"a".repeat(64)}`,
      "        timeout: 20",
    ],
  ],
  [
    "found_on[0]",
    [
      "  - kind: skill",
      "    name: site-check",
      "    repo: github.com/example-org/skills",
      "    path: skills/site-check",
      `    commit: ${"a".repeat(40)}`,
      "    found_on:",
      "      - Bad Site",
    ],
  ],
]) {
  test(`adding a literal ${key} does not move the nested YAML warning`, async () => {
    const { changes, view } = await compareCopies(
      yamlCopy(item),
      yamlCopy([...item, `    "${key}": 10`]),
    );
    const field = `items[0].${key}`;
    assert.deepEqual(changes.resolved, []);
    assert.deepEqual(fields(changes.new), [field]);
    assert.equal(changes.new[0].message, "Unknown field.");
    assert.equal(changes.new[0].line, 12);
    assert.equal(changes.continuing.length, 1);
    const [{ previous, current }] = changes.continuing;
    assert.equal(previous.field, field);
    assert.equal(previous.line, 11);
    assert.deepEqual(current, previous);
    const html = renderUpdate(view).main;
    assert.ok(html.includes(`Now at ${field}, line 11.`));
    assert.ok(html.includes(`Now at ${field}, line 12.`));
    assert.doesNotMatch(html, /Previously at/);
  });
}

test("literal keys and their values cannot relocate the first tool in duplicate fixes", async () => {
  const tool = `{name: inspect, fingerprint: sha256:${"b".repeat(64)}}`;
  for (const [item, literal, first, second] of [
    [
      [
        '  - "tools[0]": {name: extra}',
        "    kind: tool",
        "    server: alpha",
        "    tools:",
        `      - ${tool}`,
        `      - ${tool}`,
      ],
      5,
      9,
      10,
    ],
    [
      [
        "  -",
        "    kind: tool",
        "    server: alpha",
        `    tools: [${tool},`,
        `      ${tool}]`,
        '    "tools[0]":',
        "      name: extra",
      ],
      10,
      8,
      9,
    ],
    [
      [
        "  - {kind: tool, server: alpha,",
        `     tools: [${tool},`,
        `       ${tool}],`,
        '     "tools[0]":',
        "       {name: extra}}",
      ],
      8,
      6,
      7,
    ],
  ]) {
    const { problems } = readBelt(yamlCopy(item).text, "local");
    assert.deepEqual(
      problems.map(({ line }) => line),
      [literal, second, second],
    );
    assert.ok(problems[1].fix.includes(`items[0].tools[0] (line ${first})`));
    assert.ok(
      problems[2].fix.includes(`items[0].tools[0].name (line ${first})`),
    );
  }
});

test("a literal root marker cannot redirect a warning into an unrelated items list", async () => {
  const alpha = server("alpha", true);
  const selected = entry([
    { ...alpha, tools: [{ name: "inspect", fingerprint: "bad" }] },
  ]);
  const { changes } = await compareCopies(selected, {
    ...selected,
    text: JSON.stringify(
      { ...JSON.parse(selected.text), $: { items: [alpha] } },
      null,
      2,
    ),
  });
  assert.equal(changes.continuing.length, 1);
  const [{ previous, current }] = changes.continuing;
  assert.equal(previous.field, "items[0].tools[0].fingerprint");
  assert.deepEqual(current, previous);
});

test("a literal found_on key stays with the skill while the site warning moves", async () => {
  const [skill, tools] = await mixedItems();
  const broken = { ...skill, "found_on[0]": "extra" };
  const { changes } = await compareCopies(
    entry([{ ...broken, found_on: ["Bad Site", "skills.sh"] }, tools]),
    entry([tools, { ...broken, found_on: ["skills.sh", "Bad Site"] }]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.equal(changes.continuing.length, 2);
  const [literal, site] = changes.continuing;
  assert.equal(literal.current.message, "Unknown field.");
  assert.equal(literal.previous.field, "items[0].found_on[0]");
  assert.equal(literal.current.field, "items[1].found_on[0]");
  assert.equal(site.previous.field, "items[0].found_on[0]");
  assert.equal(site.current.field, "items[1].found_on[1]");
  assert.notEqual(literal.previous.line, site.previous.line);
});

test("different sites or skills cannot inherit a found_on warning", async () => {
  const [skill] = await mixedItems();
  const broken = { ...skill, found_on: ["Bad Site"] };
  for (const replacement of [
    { ...broken, found_on: ["Other Site"] },
    { ...broken, path: "skills/other" },
  ]) {
    const { changes } = await compareCopies(
      entry([broken]),
      entry([replacement]),
    );
    assert.deepEqual(changes.continuing, []);
    assert.deepEqual(fields(changes.resolved), ["items[0].found_on[0]"]);
    assert.deepEqual(fields(changes.new), ["items[0].found_on[0]"]);
  }
});

test("a skill missing its path still tracks repeated sites within its own list", async () => {
  const [skill] = await mixedItems();
  const broken = { ...skill, path: undefined };
  const { changes, view } = await compareCopies(
    entry([{ ...broken, found_on: ["skills.sh", "skills.sh", "skillsmp"] }]),
    entry([{ ...broken, found_on: ["skillsmp", "skills.sh", "skills.sh"] }]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  const duplicate = changes.continuing.find(({ current }) =>
    current.field.includes("found_on"),
  );
  assert.equal(duplicate.previous.field, "items[0].found_on[1]");
  assert.equal(duplicate.current.field, "items[0].found_on[2]");
  assert.match(duplicate.current.fix, /items\[0\]\.found_on\[1\]/);
  assert.ok(renderUpdate(view).main.includes(duplicate.current.fix));
});

test("a skill missing its path moves past a server while its repeated sites move", async () => {
  const [skill, tools] = await mixedItems();
  const broken = { ...skill, path: undefined };
  const { changes, view } = await compareCopies(
    entry([
      { ...broken, found_on: ["skills.sh", "skills.sh", "skillsmp"] },
      tools,
    ]),
    entry([
      tools,
      { ...broken, found_on: ["skillsmp", "skills.sh", "skills.sh"] },
    ]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ previous, current }) => [
      previous.field,
      current.field,
    ]),
    [
      ["items[0].path", "items[1].path"],
      ["items[0].found_on[1]", "items[1].found_on[2]"],
    ],
  );
  const { current } = changes.continuing[1];
  assert.match(current.fix, /items\[1\]\.found_on\[1\]/);
  assert.ok(renderUpdate(view).main.includes(current.fix));
});

test("an unnamed server moves with a reordered tool whose mapping keys also move", async () => {
  const [skill, tools] = await mixedItems();
  const [first, second] = tools.tools;
  const unnamed = { ...tools, server: undefined };
  const { changes } = await compareCopies(
    entry([
      { ...unnamed, tools: [{ ...first, fingerprint: "bad" }, second] },
      skill,
    ]),
    entry([
      skill,
      { ...unnamed, tools: [second, { fingerprint: "bad", name: first.name }] },
    ]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ previous, current }) => [
      previous.field,
      current.field,
    ]),
    [
      ["items[0].server", "items[1].server"],
      ["items[0].tools[0].fingerprint", "items[1].tools[1].fingerprint"],
    ],
  );
});

test("exact incomplete skills match first and reordered sites retain their counts", async () => {
  const [skill, tools] = await mixedItems();
  const missingPath = (...found_on) => ({
    ...skill,
    path: undefined,
    found_on,
  });
  const a = "skills.sh";
  const b = "skillsmp";
  const exact = missingPath(a, a, b);
  const { changes } = await compareCopies(
    entry([missingPath(a, b, b), exact, missingPath(a, b, a), tools]),
    entry([tools, missingPath(b, a, a), exact]),
  );
  assert.deepEqual(fields(changes.resolved), [
    "items[0].path",
    "items[0].found_on[2]",
  ]);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ previous, current }) => [
      previous.field,
      current.field,
    ]),
    [
      ["items[2].path", "items[1].path"],
      ["items[2].found_on[2]", "items[1].found_on[2]"],
      ["items[1].path", "items[2].path"],
      ["items[1].found_on[1]", "items[2].found_on[1]"],
    ],
  );
});

test("a bad commit follows the README skill past the server and shows both locations", async () => {
  const [skill, tools] = await mixedItems();
  const broken = { ...skill, commit: "abc" };
  const { changes, view } = await compareCopies(
    entry([broken, tools]),
    entry([tools, broken]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.equal(changes.continuing.length, 1);
  const [{ previous, current }] = changes.continuing;
  assert.equal(previous.field, "items[0].commit");
  assert.equal(current.field, "items[1].commit");
  assert.equal(current.server, null);
  const html = renderUpdate(view).main;
  assert.ok(
    html.includes(`Previously at ${previous.field}, line ${previous.line}`),
  );
  assert.ok(html.includes(`Now at ${current.field}, line ${current.line}`));
});

test("a different skill repository or path cannot inherit a bad commit", async () => {
  const [skill, tools] = await mixedItems();
  const broken = { ...skill, commit: "abc" };
  for (const replacement of [
    { ...broken, path: "skills/other" },
    { ...broken, repo: "github.com/example-org/other" },
  ]) {
    const { changes } = await compareCopies(
      entry([broken, tools]),
      entry([replacement, tools]),
    );
    assert.deepEqual(changes.continuing, []);
    assert.deepEqual(fields(changes.resolved), ["items[0].commit"]);
    assert.deepEqual(fields(changes.new), ["items[0].commit"]);
  }
});

test("a repeated skill keeps its identity and uses occurrence to break ties", async () => {
  const [skill] = await mixedItems();
  const broken = { ...skill, commit: "abc" };
  const repeated = entry([broken, skill]);
  const moved = await compareCopies(entry([broken]), entry([skill, broken]));
  assert.deepEqual(moved.changes.continuing, []);
  assert.deepEqual(fields(moved.changes.resolved), ["items[0].commit"]);
  assert.deepEqual(fields(moved.changes.new), ["items[1].commit", "items[1]"]);
  const replaced = await compareCopies(
    repeated,
    entry([broken, skill].map((item) => ({ ...item, path: "skills/other" }))),
  );
  assert.deepEqual(replaced.changes.continuing, []);
  assert.equal(replaced.changes.resolved.length, 2);
  assert.equal(replaced.changes.new.length, 2);
});

function assertMovedDuplicates({ changes, view }, from, to, first, suffixes) {
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.equal(changes.continuing.length, suffixes.length);
  const html = renderUpdate(view).main;
  for (const [i, suffix] of suffixes.entries()) {
    const { previous, current } = changes.continuing[i];
    assert.equal(previous.field, from + suffix);
    assert.equal(current.field, to + suffix);
    assert.ok(current.fix.includes(`${first}${suffix} (line `));
    assert.ok(html.includes(current.fix));
    assert.ok(!html.includes(previous.fix));
  }
}

async function duplicateCases() {
  const [skill] = await mixedItems();
  const alpha = { ...server("alpha"), package: "npm:preview@1.2.3" };
  const [inspect] = alpha.tools;
  return [
    {
      a: alpha,
      b: { ...alpha, package: "npm:preview@2.0.0" },
      copy: entry,
      list: "items",
      repeated: "Server name is repeated.",
    },
    {
      a: skill,
      b: { ...skill, commit: "d".repeat(40) },
      copy: entry,
      list: "items",
      repeated: "Skill repository and path are repeated.",
    },
    {
      a: inspect,
      b: { ...inspect, fingerprint: `sha256:${"b".repeat(64)}` },
      copy: (tools) => entry([{ ...alpha, tools }]),
      list: "items[0].tools",
      repeated: "Tool name is repeated on this server.",
    },
  ];
}

test("duplicate entries can move past a different value with the same identity", async () => {
  for (const { a, b, copy, list, repeated } of await duplicateCases()) {
    const reordered = Object.fromEntries(Object.entries(a).reverse());
    const { changes, view } = await compareCopies(
      copy([a, a, b]),
      copy([b, a, reordered]),
    );
    assert.deepEqual(changes.resolved, []);
    assert.deepEqual(changes.new, []);
    const [duplicate, ...others] = changes.continuing;
    assert.equal(duplicate.current.message, "Duplicate entry.");
    assert.equal(duplicate.previous.field, list + "[1]");
    assert.equal(duplicate.current.field, list + "[2]");
    assert.ok(duplicate.current.fix.includes(list + "[1] (line "));
    assert.ok(renderUpdate(view).main.includes(duplicate.current.fix));
    assert.deepEqual(
      others.map(({ current }) => current.message),
      [repeated, repeated],
    );
  }
});

test("a different duplicate at the same index replaces only the whole-value warning", async () => {
  for (const { a, b, copy, list, repeated } of await duplicateCases()) {
    const { changes, view } = await compareCopies(
      copy([a, b, a]),
      copy([a, b, b]),
    );
    for (const issues of [changes.resolved, changes.new]) {
      assert.deepEqual(fields(issues), [list + "[2]"]);
      assert.equal(issues[0].message, "Duplicate entry.");
    }
    assert.deepEqual(
      changes.continuing.map(({ current }) => current.message),
      [repeated, repeated],
    );
    assert.ok(changes.new[0].fix.includes(list + "[1] (line "));
    assert.ok(renderUpdate(view).main.includes(changes.new[0].fix));
  }
});

test("moving another server ahead of duplicate servers keeps both warnings", async () => {
  const alpha = { ...server("alpha"), package: "npm:alpha@1.2.3" };
  const beta = server("beta", true);
  const result = await compareCopies(
    entry([alpha, alpha, beta]),
    entry([beta, alpha, alpha]),
  );
  assertMovedDuplicates(result, "items[1]", "items[2]", "items[1]", [
    "",
    ".server",
  ]);
});

test("repeated README skills keep both warnings after a server moves ahead of them", async () => {
  const [skill, tools] = await mixedItems();
  const result = await compareCopies(
    entry([skill, skill, tools]),
    entry([tools, skill, skill]),
  );
  assertMovedDuplicates(result, "items[1]", "items[2]", "items[1]", ["", ""]);
});

test("inserting a named tool before duplicate tools keeps both warnings", async () => {
  const alpha = server("alpha", true);
  const [inspect] = alpha.tools;
  const publish = { ...inspect, name: "publish" };
  const result = await compareCopies(
    entry([{ ...alpha, tools: [inspect, inspect] }]),
    entry([{ ...alpha, tools: [publish, inspect, inspect] }]),
  );
  assertMovedDuplicates(
    result,
    "items[0].tools[1]",
    "items[0].tools[2]",
    "items[0].tools[1]",
    ["", ".name"],
  );
});

test("a tool warning follows the matching server and tool occurrences when both lists shift", async () => {
  const alpha = server("alpha", true);
  const [inspect] = alpha.tools;
  const bad = { ...inspect, fingerprint: "bad" };
  const publish = { ...inspect, name: "publish" };
  const { changes } = await compareCopies(
    entry([alpha, { ...alpha, tools: [inspect, bad] }]),
    entry([
      server("beta", true),
      alpha,
      { ...alpha, tools: [publish, inspect, bad] },
    ]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ previous, current }) => [
      previous.field,
      current.field,
    ]),
    [
      ["items[1].tools[1].fingerprint", "items[2].tools[2].fingerprint"],
      ["items[1].server", "items[2].server"],
      ["items[1].tools[1].name", "items[2].tools[2].name"],
    ],
  );
});

test("duplicate tools keep both current fixes after a line shift or server move", async () => {
  const alpha = server("alpha", true);
  alpha.tools.push(alpha.tools[0]);
  const selected = entry([alpha]);
  for (const [current, index] of [
    [{ ...selected, text: "\n" + selected.text }, 0],
    [entry([server("beta", true), alpha]), 1],
  ]) {
    const { changes, view } = await compareCopies(selected, current);
    assert.deepEqual(changes.resolved, []);
    assert.deepEqual(changes.new, []);
    assert.equal(changes.continuing.length, 2);
    const html = renderUpdate(view).main;
    for (const [i, suffix] of ["", ".name"].entries()) {
      const pair = changes.continuing[i];
      assert.equal(pair.current.scope, "shared");
      assert.equal(pair.current.field, `items[${index}].tools[1]${suffix}`);
      assert.ok(
        pair.current.fix.includes(`items[${index}].tools[0]${suffix} (line `),
      );
      if (index === 0) assert.ok(pair.current.fix.includes(`(line ${12 + i})`));
      assert.ok(html.includes(pair.current.fix));
      assert.ok(!html.includes(pair.previous.fix));
    }
  }
});

test("duplicate server names and list entries also survive line shifts", async () => {
  const alpha = server("alpha", true);
  const selected = entry([alpha, alpha]);
  const { changes } = await compareCopies(selected, {
    ...selected,
    text: "\n" + selected.text,
  });
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ current }) => current.field),
    ["items[1]", "items[1].server"],
  );
});

test("adding or removing a second alpha keeps the original server's origin warning", async () => {
  const local = server("alpha");
  const packaged = { ...local, package: "npm:alpha@1.2.3" };
  const single = entry([local]);
  const repeated = entry([local, packaged]);
  for (const [before, after, added, removed] of [
    [single, repeated, ["items[1].server"], []],
    [repeated, single, [], ["items[1].server"]],
  ]) {
    const { changes, view } = await compareCopies(before, after);
    assert.deepEqual(fields(changes.new), added);
    assert.deepEqual(fields(changes.resolved), removed);
    assert.equal(changes.continuing.length, 1);
    const [{ previous, current }] = changes.continuing;
    for (const issue of [previous, current]) {
      assert.equal(issue.server, "alpha");
      assert.equal(issue.field, "items[0]");
      assert.equal(issue.scope, "portable-only");
    }
    const html = renderUpdate(view).main;
    assert.match(html, /Continuing.*Server alpha/s);
    assert.doesNotMatch(html, /Other fields/);
  }
});

test("repeated servers cannot exchange warnings across positions or names", async () => {
  const alpha = entry([server("alpha"), server("alpha", true)]);
  const swapped = await compareCopies(
    alpha,
    entry([server("alpha", true), server("alpha")]),
  );
  assert.deepEqual(fields(swapped.changes.resolved), ["items[0]"]);
  assert.deepEqual(fields(swapped.changes.new), ["items[1]"]);
  const renamed = await compareCopies(
    alpha,
    entry([server("beta"), server("beta", true)]),
  );
  assert.deepEqual(renamed.changes.continuing, []);
  assert.deepEqual(
    renamed.changes.resolved.map((p) => p.server),
    ["alpha", "alpha"],
  );
  assert.deepEqual(
    renamed.changes.new.map((p) => p.server),
    ["beta", "beta"],
  );
});

test("a literal tools key stays with the server even when a tool has the same unknown field", async () => {
  const alpha = { ...server("alpha", true), "tools[0].timeout": 10 };
  const [inspect] = alpha.tools;
  const publish = { ...inspect, name: "publish" };
  for (const tool of [inspect, { ...inspect, timeout: 20 }]) {
    const { changes } = await compareCopies(
      entry([{ ...alpha, tools: [tool, publish] }]),
      entry([{ ...alpha, tools: [publish, tool] }]),
    );
    assert.deepEqual(changes.resolved, []);
    assert.deepEqual(changes.new, []);
    const expected = ["items[0].tools[0].timeout"];
    if ("timeout" in tool) expected.push("items[0].tools[1].timeout");
    assert.deepEqual(
      fields(changes.continuing.map((pair) => pair.current)),
      expected,
    );
    if ("timeout" in tool) {
      const [literal, nested] = changes.continuing;
      assert.equal(literal.previous.line, literal.current.line);
      assert.ok(nested.previous.line < nested.current.line);
      assert.ok(nested.current.line < literal.current.line);
    }
    for (const { previous, current } of changes.continuing) {
      assert.equal(previous.field, "items[0].tools[0].timeout");
      assert.equal(current.message, "Unknown field.");
      assert.equal(current.server, "alpha");
    }
  }
});

test("moving an unknown key from the server to a tool changes its identity", async () => {
  const alpha = server("alpha", true);
  const { changes } = await compareCopies(
    entry([{ ...alpha, "tools[0].timeout": 10 }]),
    entry([{ ...alpha, tools: [{ ...alpha.tools[0], timeout: 10 }] }]),
  );
  assert.deepEqual(changes.continuing, []);
  assert.deepEqual(fields(changes.resolved), ["items[0].tools[0].timeout"]);
  assert.deepEqual(fields(changes.new), ["items[0].tools[0].timeout"]);
});

test("a fingerprint problem follows its named tool and displays both paths", async () => {
  const alpha = server("alpha", true);
  const inspect = { name: "inspect", fingerprint: "bad" };
  const publish = { ...alpha.tools[0], name: "publish" };
  const beta = server("beta", true);
  const selected = entry([{ ...alpha, tools: [inspect, publish] }, beta]);
  const current = entry([{ ...alpha, tools: [publish, inspect] }, beta]);
  const { changes, view } = await compareCopies(selected, current);
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.equal(changes.continuing.length, 1);
  const [pair] = changes.continuing;
  assert.equal(pair.previous.field, "items[0].tools[0].fingerprint");
  assert.equal(pair.current.field, "items[0].tools[1].fingerprint");
  const html = renderUpdate(view).main;
  assert.ok(html.includes(`Previously at ${pair.previous.field}`));
  assert.ok(html.includes(`Now at ${pair.current.field}`));
});

test("the same error on a different named tool at the same position is new", async () => {
  const alpha = server("alpha", true);
  const broken = (name) => ({ name, fingerprint: "bad" });
  const { changes } = await compareCopies(
    entry([{ ...alpha, tools: [broken("inspect")] }]),
    entry([{ ...alpha, tools: [broken("publish")] }]),
  );
  assert.deepEqual(changes.continuing, []);
  assert.equal(changes.resolved.length, 1);
  assert.equal(changes.new.length, 1);
});

test("tool occurrences stay distinct even if only one copy has duplicates", async () => {
  const alpha = server("alpha", true);
  const bad = { name: "inspect", fingerprint: "bad" };
  const single = entry([{ ...alpha, tools: [bad] }]);
  const repeated = entry([{ ...alpha, tools: [bad, ...alpha.tools] }]);
  const swapped = entry([{ ...alpha, tools: [...alpha.tools, bad] }]);
  const added = await compareCopies(single, repeated);
  assert.deepEqual(
    added.changes.continuing.map(({ current }) => current.field),
    ["items[0].tools[0].fingerprint"],
  );
  const moved = await compareCopies(repeated, swapped);
  assert.deepEqual(
    moved.changes.resolved.map((p) => p.field),
    ["items[0].tools[0].fingerprint"],
  );
  assert.deepEqual(
    moved.changes.new.map((p) => p.field),
    ["items[0].tools[1].fingerprint"],
  );
});

test("different repeated tool names cannot inherit fingerprint or duplicate warnings", async () => {
  const alpha = server("alpha", true);
  function repeated(name) {
    const tools = [
      { name, fingerprint: "bad" },
      { ...alpha.tools[0], name },
    ];
    return entry([{ ...alpha, tools }]);
  }
  const { changes } = await compareCopies(
    repeated("inspect"),
    repeated("publish"),
  );
  assert.deepEqual(changes.continuing, []);
  for (const issues of [changes.resolved, changes.new]) {
    assert.deepEqual(fields(issues), [
      "items[0].tools[0].fingerprint",
      "items[0].tools[1].name",
    ]);
  }
});

test("tool names are matched within each occurrence of a repeated server", async () => {
  const alpha = server("alpha", true);
  const bad = { name: "inspect", fingerprint: "bad" };
  const publish = { ...alpha.tools[0], name: "publish" };
  const second = { ...alpha, tools: [...alpha.tools, ...alpha.tools] };
  const { changes } = await compareCopies(
    entry([{ ...alpha, tools: [bad, publish] }, second]),
    entry([{ ...alpha, tools: [publish, bad] }, second]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  const pair = changes.continuing.find(({ current }) =>
    current.field.endsWith(".fingerprint"),
  );
  assert.equal(pair.previous.field, "items[0].tools[0].fingerprint");
  assert.equal(pair.current.field, "items[0].tools[1].fingerprint");
});

test("identical unnamed tools follow their value and occurrence before using position", async () => {
  const alpha = server("alpha", true);
  const unnamed = { fingerprint: alpha.tools[0].fingerprint };
  const other = { fingerprint: `sha256:${"b".repeat(64)}` };
  const publish = { ...unnamed, name: "publish" };
  const copy = (tools) => entry([{ ...alpha, tools }]);
  const { changes, view } = await compareCopies(
    copy([unnamed, other, unnamed]),
    copy([publish, unnamed, unnamed, other]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  const [duplicate, ...names] = changes.continuing;
  assert.equal(duplicate.current.message, "Duplicate entry.");
  assert.match(duplicate.current.fix, /tools\[1\]/);
  assert.ok(renderUpdate(view).main.includes(duplicate.current.fix));
  assert.deepEqual(
    names.map(({ previous, current }) => [previous.field, current.field]),
    [
      ["items[0].tools[0].name", "items[0].tools[1].name"],
      ["items[0].tools[2].name", "items[0].tools[2].name"],
      ["items[0].tools[1].name", "items[0].tools[3].name"],
    ],
  );
});

test("moving an unnamed tool in one server cannot carry a warning between servers", async () => {
  const alpha = server("alpha", true);
  const beta = server("beta", true);
  const gamma = server("gamma", true);
  const tools = [{ fingerprint: alpha.tools[0].fingerprint }];
  const { changes } = await compareCopies(
    entry([{ ...alpha, tools }, beta, { ...gamma, tools }]),
    entry([
      alpha,
      { ...beta, tools },
      { ...gamma, tools: [...gamma.tools, ...tools] },
    ]),
  );
  assert.equal(changes.continuing.length, 1);
  assert.equal(changes.continuing[0].previous.field, "items[2].tools[0].name");
  assert.equal(changes.continuing[0].current.field, "items[2].tools[1].name");
  assert.deepEqual(fields(changes.resolved), ["items[0].tools[0].name"]);
  assert.deepEqual(fields(changes.new), ["items[1].tools[0].name"]);
});

test("incomplete items keep their diagnostics when a server is inserted", async () => {
  const [skill, tools] = await mixedItems();
  const items = [
    { ...skill, path: undefined },
    { ...skill, repo: " " },
    { ...tools, server: undefined, tools: [{ fingerprint: "bad" }] },
    { name: "unknown" },
    null,
  ];
  const { changes } = await compareCopies(
    entry(items),
    entry([server("alpha", true), ...items]),
  );
  assert.deepEqual(changes.resolved, []);
  assert.deepEqual(changes.new, []);
  assert.deepEqual(
    changes.continuing.map(({ current }) => current.field),
    [
      "items[1].path",
      "items[2].repo",
      "items[3].server",
      "items[3].tools[0].name",
      "items[3].tools[0].fingerprint",
      "items[4]",
      "items[5]",
    ],
  );
  for (const { previous, current } of changes.continuing) {
    assert.equal(
      current.field,
      previous.field.replace(
        /items\[(\d+)\]/,
        (_, i) => `items[${Number(i) + 1}]`,
      ),
    );
  }
});

test("a missing server name still keeps different tools at the same index separate", async () => {
  function unnamed(name) {
    return entry([
      {
        ...server("alpha", true),
        server: undefined,
        tools: [{ name, fingerprint: "bad" }],
      },
    ]);
  }
  const { changes } = await compareCopies(
    unnamed("inspect"),
    unnamed("publish"),
  );
  assert.deepEqual(
    changes.continuing.map(({ current }) => current.field),
    ["items[0].server"],
  );
  assert.equal(changes.continuing[0].current.server, null);
  assert.deepEqual(fields(changes.resolved), ["items[0].tools[0].fingerprint"]);
  assert.deepEqual(fields(changes.new), ["items[0].tools[0].fingerprint"]);
});

test("selection and diagnostics read the same snapshot of the current text", async () => {
  const selected = entry([server("preview", true)]);
  const changed = entry([server("preview")]);
  let reads = 0;
  const current = {
    ...changed,
    get text() {
      return ++reads === 1 ? changed.text : selected.text;
    },
  };
  const result = await review(selected, async () => ({
    entries: [current],
    unreadable: [],
  }));
  assert.equal(reads, 1);
  assert.equal(result.status, "revised");
  assert.equal(result.changes.new[0].server, "preview");
});

test("duplicate ids and entries rejected by the portability review cannot yield a comparison", async () => {
  const selected = entry([server("preview")]);
  for (const entries of [
    [selected, entry([server("preview", true)])],
    [{ ...selected, text: undefined }],
  ]) {
    const result = await review(selected, async () => ({
      entries,
      unreadable: [],
    }));
    assert.equal(result.status, "incomplete");
    assert.equal(result.changes, null);
    assert.deepEqual(result.unreadable, [selected.id]);
  }
});

test("a duplicate selected id takes precedence over an alternative in either order", async () => {
  const selected = entry([server("preview")]);
  const imported = {
    ...entry([server("preview", true)], "imported"),
    id: selected.id,
  };
  for (const entries of [
    [imported, selected],
    [selected, imported],
  ]) {
    const result = await review(selected, async () => ({
      entries,
      unreadable: [],
    }));
    assert.equal(result.status, "incomplete");
    assert.equal(result.reason, "unreadable-records");
    assert.deepEqual(result.unreadable, [selected.id]);
    assert.equal(result.changes, null);
    assert.match(renderUpdate(result.view).main, /incomplete/i);
    assert.ok(!("alternative" in result));
  }
});

test("document problems survive line shifts without an invented server", async () => {
  const selected = entry([server("preview", true)]);
  selected.text = selected.text.replace(
    '"items":',
    '"description": "", "items":',
  );
  const result = await review(selected, async () => ({
    entries: [{ ...selected, text: "\n" + selected.text }],
    unreadable: [],
  }));
  const [pair] = result.changes.continuing;
  assert.equal(pair.current.field, "description");
  assert.equal(pair.current.server, null);
  assert.equal(pair.current.line, pair.previous.line + 1);
});
