import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import {
  UPDATE_GAINS_ACTION,
  reviewUpdateGains,
} from "../packages/picker/src/update-gains-selection.ts";

const tool = (name, digit) => ({
  name,
  fingerprint: "sha256:" + digit.repeat(64),
});
const existing = tool("inspect", "a");
const wanted = tool("format", "b");
const incidental = tool("publish", "c");
const server = {
  kind: "tool",
  server: "site",
  package: "npm:site@1.2.3",
  tools: [existing],
};
const skill = {
  kind: "skill",
  name: "review",
  repo: "github.com/example-org/reviews",
  path: "skills/base",
  commit: "1".repeat(40),
};

function fixture() {
  const belt = {
    format_version: 1,
    name: "release",
    version: "2.8.7",
    tasks: ["check a site"],
    items: structuredClone([skill, server]),
  };
  const entry = {
    id: "original",
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt, null, 2),
    origin: "imported",
    storedAt: "2026-12-30T00:00:00Z",
  };
  const entries = new Map([[entry.id, { ...entry }]]);
  const calls = [];
  function store(id, text, origin) {
    const parsed = readBelt(text, origin === "imported" ? "portable" : "local");
    assert.equal(parsed.ok, true);
    const { name, version } = parsed.belt;
    const stored = { ...entry, id, name, version, text, origin };
    entries.set(id, stored);
    return { status: "stored", entry: stored };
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
    async put(text, origin, options) {
      calls.push("put");
      assert.ok(!options?.replace);
      const taken = [...entries.values()].find(
        (item) => item.name === JSON.parse(text).name,
      );
      return taken
        ? { status: "exists", entry: taken }
        : store("copy", text, origin);
    },
  };
  const added = structuredClone([
    { ...server, tools: [existing, incidental, wanted] },
  ]);
  return { belt, entry, added, library, entries, calls };
}

const review = (...selected) => ({
  action: [UPDATE_GAINS_ACTION],
  choice: ["review"],
  selected,
});
const answer = (choice, name = "") => ({
  action: [UPDATE_BELT_ACTION],
  choice: [choice],
  name: [name],
});

async function run(options, ...steps) {
  const result = await reviewUpdateGains({
    ...options,
    async prompt(view) {
      assert.ok(steps.length, "unexpected prompt");
      const step = steps.shift();
      return typeof step === "function" ? step(renderUpdate(view).main) : step;
    },
  });
  assert.equal(steps.length, 0, "missing prompt");
  return result;
}

test("review just one new tool, then update the same name and keep every original member", async () => {
  const f = fixture();
  const before = structuredClone(f.added);
  const result = await run(
    f,
    (html) => {
      assert.match(html, /release/);
      assert.match(html, /inspect/);
      assert.equal(html.match(/type="checkbox"/g)?.length, 2);
      assert.match(html, /value="0"[^>]*checked[^>]*>[^<]*publish/);
      assert.match(html, /value="1"[^>]*checked[^>]*>[^<]*format/);
      assert.doesNotMatch(html, /value="(?:update|save-as-new)"/);
      return review("1");
    },
    (html) => {
      assert.deepEqual(f.calls, []);
      assert.match(html, /2\.9\.0/);
      assert.match(html, /site\/format/);
      assert.match(html, /npm:site@1\.2\.3/);
      assert.ok(html.includes(wanted.fingerprint));
      assert.doesNotMatch(html, /publish/);
      assert.match(html, /value="update"/);
      assert.match(html, /value="save-as-new"/);
      return answer("update");
    },
  );
  assert.equal(result.status, "updated");
  assert.deepEqual(f.calls, ["replace"]);
  assert.equal(f.entries.size, 1);
  assert.equal(f.entries.get("original").origin, "imported");
  assert.deepEqual(JSON.parse(f.entries.get("original").text), {
    ...f.belt,
    version: "2.9.0",
    items: [skill, { ...server, tools: [existing, wanted] }],
  });
  assert.deepEqual(f.added, before);
  assert.deepEqual(f.belt, JSON.parse(f.entry.text));
});

test("save as new retries a taken name with the same selection and leaves the original intact", async () => {
  const f = fixture();
  const get = f.library.get;
  const readsAfterSave = [];
  f.library.get = (id) => {
    if (f.entries.has("copy")) readsAfterSave.push(id);
    return get(id);
  };
  f.entries.set("taken", { ...f.entry, id: "taken", name: "busy" });
  const original = structuredClone(f.entry);
  const result = await run(
    f,
    review("1"),
    answer("save-as-new", "busy"),
    (html) => {
      assert.match(html, /already taken/);
      assert.doesNotMatch(html, /publish/);
      return answer("save-as-new", "copy");
    },
  );
  assert.equal(result.status, "saved");
  assert.deepEqual(readsAfterSave, []);
  assert.deepEqual(f.calls, ["put", "put"]);
  assert.deepEqual(f.entries.get("original"), original);
  assert.equal(f.entries.get("copy").origin, "saved");
  assert.deepEqual(JSON.parse(f.entries.get("copy").text), {
    ...f.belt,
    name: "copy",
    version: "1.0.0",
    items: [skill, { ...server, tools: [existing, wanted] }],
  });
});

test("same-name skills and tools remain distinct, and a new server keeps its origin", async () => {
  const f = fixture();
  const other = { ...skill, path: "skills/other" };
  const remote = {
    kind: "tool",
    server: "remote",
    url: "https://example.org/tools",
    tools: [wanted, incidental],
  };
  f.added = [
    { ...skill, commit: "2".repeat(40) },
    { ...skill, path: "skills/extra" },
    other,
    other,
    { ...server, tools: [tool("inspect", "d"), wanted] },
    remote,
  ];
  const result = await run(
    f,
    (html) => {
      assert.equal(html.match(/type="checkbox"/g)?.length, 5);
      assert.match(html, /skills\/other/);
      assert.match(html, /skills\/extra/);
      return review("3", "1");
    },
    (html) => {
      assert.match(html, /skills\/other/);
      assert.match(html, /remote\/format/);
      assert.match(html, /site\/inspect/);
      assert.doesNotMatch(html, /skills\/extra|site\/format|publish/);
      return answer("update");
    },
  );
  assert.equal(result.status, "updated");
  assert.deepEqual(JSON.parse(result.entry.text).items, [
    skill,
    server,
    other,
    { ...remote, tools: [wanted] },
  ]);
});

test("empty selection can return to unchecked gains without writing", async () => {
  const f = fixture();
  const result = await run(
    f,
    { action: [UPDATE_GAINS_ACTION], choice: ["review"] },
    (html) => {
      assert.match(html, /no additions selected/i);
      assert.match(html, /value="back"/);
      assert.doesNotMatch(html, /value="(?:update|save-as-new)"/);
      return { action: [UPDATE_GAINS_ACTION], choice: ["back"] };
    },
    (html) => {
      assert.doesNotMatch(html, /checked/);
      return review("0");
    },
    (html) => {
      assert.match(html, /site\/publish/);
      assert.doesNotMatch(html, /site\/format/);
      return answer("not-now");
    },
  );
  assert.equal(result.status, "not-saved");
  assert.deepEqual(f.calls, []);
});

test("cancellation, unknown selections and out-of-step submissions cannot write", async () => {
  for (const steps of [
    [null],
    [{ action: [UPDATE_GAINS_ACTION], choice: ["not-now"] }],
    [answer("update")],
    [review("0", "2")],
    [review("0", "0")],
    [review("site/format")],
    [review(), answer("update")],
    [review("0"), null],
    [review("0"), { ...answer("update"), choice: ["update", "save-as-new"] }],
  ]) {
    const f = fixture();
    assert.equal((await run(f, ...steps)).status, "not-saved");
    assert.deepEqual(f.calls, []);
  }
});

for (const [choice, version] of [
  ["update", "4.0.0"],
  ["save-as-new", "2.8.7"],
]) {
  test(`${choice} after the original was edited during selection at version ${version}`, async () => {
    const f = fixture();
    const latest = {
      ...f.entry,
      version,
      text: JSON.stringify({ ...f.belt, version, description: "Other edit" }),
    };
    const result = await run(
      f,
      () => {
        f.entries.set(f.entry.id, latest);
        return review("1");
      },
      (html) => {
        assert.match(html, /value="update"[^>]*disabled/);
        assert.doesNotMatch(html, /2\.9\.0|publish/);
        assert.match(html, /site\/format/);
        assert.match(html, /copy at version 1\.0\.0/);
        assert.match(html, /value="save-as-new"/);
        assert.doesNotMatch(html, /value="save-as-new"[^>]*disabled/);
        return answer(choice, "copy");
      },
    );
    assert.deepEqual(f.entries.get(f.entry.id), latest);
    if (choice === "update") {
      assert.equal(result.status, "changed");
      assert.deepEqual(f.calls, []);
    } else {
      assert.equal(result.status, "saved");
      assert.deepEqual(f.calls, ["put"]);
      assert.deepEqual(JSON.parse(f.entries.get("copy").text), {
        ...f.belt,
        name: "copy",
        version: "1.0.0",
        items: [skill, { ...server, tools: [existing, wanted] }],
      });
    }
  });
}

test("a stale offer never overwrites an intervening same-version change", async () => {
  const f = fixture();
  const latest = {
    ...f.entry,
    text: JSON.stringify({ ...f.belt, description: "Other edit" }),
  };
  const result = await run(f, review("1"), () => {
    f.entries.set("original", latest);
    return answer("update");
  });
  assert.equal(result.status, "changed");
  assert.deepEqual(f.entries.get("original"), latest);
  assert.deepEqual(f.calls, ["replace"]);
});

test("reject a supplied original that disagrees with the entry before review", async () => {
  const f = fixture();
  f.belt.items.pop();
  assert.equal((await run(f)).status, "changed");
  assert.deepEqual(f.calls, []);
});

test("excluding a new server's first tool cannot promote a conflicting origin", async () => {
  const f = fixture();
  const remote = { ...server, server: "other", tools: [wanted] };
  f.added = [
    { ...remote, tools: [incidental] },
    {
      ...remote,
      package: "npm:other@2.0.0",
      tools: [tool("format", "e"), tool("extra", "f")],
    },
    remote,
    { ...remote, tools: [incidental] },
  ];
  const result = await run(
    f,
    (html) => {
      assert.equal(html.match(/type="checkbox"/g)?.length, 2);
      return review("1");
    },
    (html) => {
      assert.ok(html.includes(wanted.fingerprint));
      assert.doesNotMatch(html, /publish|npm:other/);
      return answer("update");
    },
  );
  assert.equal(result.status, "updated");
  assert.deepEqual(JSON.parse(result.entry.text).items, [
    skill,
    server,
    remote,
  ]);
});

test("changes to caller-owned data cannot substitute a different selection during review", async () => {
  const f = fixture();
  const result = await run(f, review("1"), (html) => {
    assert.match(html, /site\/format/);
    f.added[0].tools.reverse();
    f.belt.items.length = 0;
    f.belt.tasks.push("new task");
    return answer("save-as-new", "copy");
  });
  assert.equal(result.status, "saved");
  const saved = JSON.parse(result.entry.text);
  assert.deepEqual(saved.tasks, ["check a site"]);
  assert.deepEqual(saved.items, [
    skill,
    { ...server, tools: [existing, wanted] },
  ]);
});

test("only repeats and conflicts leave nothing to select", async () => {
  const f = fixture();
  f.added = [server, { ...skill, commit: "3".repeat(40) }];
  assert.equal((await run(f)).status, "not-saved");
  assert.deepEqual(f.calls, []);
});

test("a failed update never falls back to another write", async () => {
  const f = fixture();
  f.library.replaceIfUnchanged = async () => {
    f.calls.push("replace");
    throw new Error("Storage unavailable");
  };
  await assert.rejects(
    run(f, review("1"), answer("update")),
    /Storage unavailable/,
  );
  assert.deepEqual(f.calls, ["replace"]);
  assert.deepEqual(f.entries.get("original"), f.entry);
});

test("a copy retry cannot resubmit Update after losing the reviewed entry", async () => {
  const f = fixture();
  const result = await run(
    f,
    review("1"),
    () => {
      f.entries.delete(f.entry.id);
      return answer("save-as-new", "bad name");
    },
    (html) => {
      assert.match(html, /value="update"[^>]*disabled/);
      f.entries.set(f.entry.id, f.entry);
      return answer("update");
    },
  );
  assert.equal(result.status, "changed");
  assert.deepEqual(f.calls, []);
});
