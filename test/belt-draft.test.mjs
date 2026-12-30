import assert from "node:assert/strict";
import test from "node:test";
import {
  createBeltDraft,
  partialBeltOffer,
} from "../packages/core/src/belt-draft.ts";

const belt = (items = []) => ({
  format_version: 1,
  name: "web-check",
  version: "1.0.0",
  items,
});
const skill = (repo, path, name = "skill") => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: "a".repeat(40),
});
const tool = (server, name) => ({
  kind: "tool",
  server,
  tools: [{ name, fingerprint: "sha256:" + "a".repeat(64) }],
});
const item = (ref, data, need) => ({
  ref,
  item: data,
  foundOn: "offline",
  need,
});
const loaded = async () => ({ status: "loaded" });

test("partial belt offer lists missing parts and handles a complete match", () => {
  assert.equal(
    partialBeltOffer({
      id: "p1",
      belt: belt(),
      matched: [],
      missing: ["lint", "test"],
    }),
    null,
  );
  assert.deepEqual(
    partialBeltOffer({
      id: "p1",
      belt: belt(),
      matched: ["check"],
      missing: ["lint", "test"],
    }),
    {
      id: "p1",
      name: "web-check",
      missing: ["lint", "test"],
      text: "The web-check belt is missing: lint, test.",
    },
  );
  assert.equal(
    partialBeltOffer({
      id: "p1",
      belt: belt(),
      matched: ["check"],
      missing: [],
    }).text,
    "The web-check belt covers the job.",
  );
});

test("draft without a start tracks only loaded items and returns copies", async () => {
  const draft = createBeltDraft({ needs: ["review", "test"] });
  assert.equal(draft.startBeltId, null);
  assert.deepEqual(draft.missing(), ["review", "test"]);
  const added = item({ kind: "skill", id: "one" }, skill("o/r", "a"), "review");
  assert.deepEqual(await draft.add(added, loaded), { status: "added" });
  assert.deepEqual(draft.missing(), ["test"]);
  const result = draft.added();
  assert.deepEqual(result, [{ ref: added.ref, item: added.item }]);
  result[0].item.path = "changed";
  assert.equal(draft.added()[0].item.path, "a");
});

test("skill found_on arrays are copied on add and when returning added items", async () => {
  const draft = createBeltDraft({ needs: ["test"] });
  const candidate = item(
    { kind: "skill", id: "one" },
    { ...skill("o/r", "a"), found_on: ["skills.sh"] },
    "test",
  );
  await draft.add(candidate, loaded);

  candidate.item.found_on.push("skillsmp");
  assert.deepEqual(draft.added()[0].item.found_on, ["skills.sh"]);

  const returned = draft.added();
  returned[0].item.found_on.push("another-source");
  assert.deepEqual(draft.added()[0].item.found_on, ["skills.sh"]);
});

test("refused, waiting, and thrown loads leave the draft unchanged", async () => {
  const draft = createBeltDraft({ needs: ["test"] });
  const candidate = item(
    { kind: "skill", id: "one" },
    skill("o/r", "a"),
    "test",
  );
  assert.deepEqual(
    await draft.add(candidate, async () => ({
      status: "refused",
      message: "no",
    })),
    { status: "refused", message: "no" },
  );
  assert.deepEqual(
    await draft.add(candidate, async () => ({
      status: "waiting",
      message: "later",
    })),
    { status: "waiting", message: "later" },
  );
  const failure = new Error("load failed");
  await assert.rejects(
    draft.add(candidate, async () => {
      throw failure;
    }),
    (error) => error === failure,
  );
  assert.deepEqual(draft.added(), []);
  assert.deepEqual(draft.missing(), ["test"]);
});

test("starting belt items and repeated items skip loading", async () => {
  const initial = skill("o/r", "a");
  const draft = createBeltDraft({
    needs: ["test"],
    start: {
      id: "partial",
      belt: belt([initial]),
      matched: ["other"],
      missing: ["test"],
    },
  });
  let calls = 0;
  const add = (candidate) =>
    draft.add(candidate, async () => {
      calls++;
      return { status: "loaded" };
    });
  assert.deepEqual(
    await add(
      item({ kind: "skill", id: "different-ref" }, skill("o/r", "a"), "test"),
    ),
    { status: "already-there" },
  );
  const fresh = item({ kind: "skill", id: "fresh" }, skill("x/y", "b"), "test");
  assert.deepEqual(await add(fresh), { status: "added" });
  assert.deepEqual(await add(fresh), { status: "already-there" });
  assert.equal(calls, 1);
});

test("parallel adds for one identity load once", async () => {
  const draft = createBeltDraft({ needs: ["test"] });
  const candidate = item(
    { kind: "tool", id: "server/tool" },
    tool("server", "tool"),
    "test",
  );
  let calls = 0;
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const load = async () => {
    calls++;
    await wait;
    return { status: "loaded" };
  };
  const first = draft.add(candidate, load);
  const second = draft.add(candidate, load);
  release();
  assert.deepEqual(await Promise.all([first, second]), [
    { status: "added" },
    { status: "added" },
  ]);
  assert.equal(calls, 1);
  assert.equal(draft.added().length, 1);
});

test("deduplicated adds record every need, including while the item is loading", async () => {
  const draft = createBeltDraft({ needs: ["lint", "test"] });
  const first = item(
    { kind: "skill", id: "checks" },
    skill("o/r", "checks"),
    "lint",
  );
  const second = item(
    { kind: "skill", id: "other-ref" },
    skill("o/r", "checks"),
    "test",
  );
  let calls = 0;
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const load = async () => {
    calls++;
    await wait;
    return { status: "loaded" };
  };

  const firstAdd = draft.add(first, load);
  const concurrentAdd = draft.add(second, load);
  release();
  assert.deepEqual(await Promise.all([firstAdd, concurrentAdd]), [
    { status: "added" },
    { status: "added" },
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(draft.missing(), []);
  assert.deepEqual(await draft.add(second, load), { status: "already-there" });
  assert.deepEqual(draft.missing(), []);

  assert.equal(draft.remove(first.ref), true);
  assert.deepEqual(draft.missing(), ["lint", "test"]);
});

test("remove restores a need unless another item covers it", async () => {
  const draft = createBeltDraft({ needs: ["test"] });
  const a = item({ kind: "skill", id: "a" }, skill("o/r", "a"), "test");
  const b = item({ kind: "skill", id: "b" }, skill("o/r", "b"), "test");
  await draft.add(a, loaded);
  await draft.add(b, loaded);
  assert.equal(draft.remove(a.ref), true);
  assert.deepEqual(draft.missing(), []);
  assert.equal(draft.remove(b.ref), true);
  assert.deepEqual(draft.missing(), ["test"]);
  assert.equal(draft.remove(b.ref), false);
});

test("tool draft item must contain exactly one tool and need must be known", async () => {
  const draft = createBeltDraft({ needs: ["test"] });
  await assert.rejects(
    draft.add(
      item(
        { kind: "tool", id: "x" },
        { ...tool("s", "one"), tools: [] },
        "test",
      ),
      loaded,
    ),
    TypeError,
  );
  await assert.rejects(
    draft.add(
      item(
        { kind: "tool", id: "x" },
        {
          ...tool("s", "one"),
          tools: [tool("s", "one").tools[0], tool("s", "two").tools[0]],
        },
        "test",
      ),
      loaded,
    ),
    TypeError,
  );
  await assert.rejects(
    draft.add(
      item({ kind: "skill", id: "x" }, skill("o/r", "x"), "unknown"),
      loaded,
    ),
    TypeError,
  );
});

test("remove accepts a copied reference and starting belt is unchanged", async () => {
  const original = {
    id: "partial",
    belt: belt([skill("o/r", "base")]),
    matched: ["base"],
    missing: ["test"],
  };
  const before = structuredClone(original);
  const draft = createBeltDraft({ needs: ["test"], start: original });
  const candidate = item(
    { kind: "skill", id: "added" },
    skill("x/y", "new"),
    "test",
  );
  await draft.add(candidate, loaded);
  assert.equal(draft.remove({ ...candidate.ref }), true);
  assert.deepEqual(original, before);
  assert.deepEqual(draft.added(), []);
});
