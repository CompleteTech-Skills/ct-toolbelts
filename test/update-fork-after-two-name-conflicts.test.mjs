import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import { createUpdateOfferPageLifecycle } from "../packages/picker/src/update-offer-page-lifecycle.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const skill = (name, path, commit) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const original = {
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website"],
  category: "testing-and-quality",
  items: [
    skill("site-check", "skills/site-check", COMMIT_A),
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [
        { name: "check_links", fingerprint: FP_1 },
        { name: "check_headers", fingerprint: FP_2 },
      ],
    },
  ],
};

const addedTool = {
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
  tools: [{ name: "check_images", fingerprint: FP_3 }],
};
const addedSkill = skill("link-audit", "skills/link-audit", COMMIT_B);

function createMemoryLibrary(seed = []) {
  const entries = new Map();
  const writes = [];
  let nextId = 1;
  const parse = (text, origin) =>
    readBelt(text, origin === "imported" ? "portable" : "local");

  function store(text, origin, id = `belt-${nextId++}`) {
    const parsed = parse(text, origin);
    assert.equal(parsed.ok, true);
    const entry = {
      id,
      name: parsed.belt.name,
      version: parsed.belt.version,
      origin,
      storedAt: "2026-12-30T12:00:00.000Z",
      text,
    };
    entries.set(id, entry);
    return { ...entry };
  }

  for (const [belt, origin] of seed)
    store(JSON.stringify(belt, null, 2), origin);

  const library = {
    async get(id) {
      const entry = entries.get(id);
      return entry ? { ...entry } : undefined;
    },
    async put(text, origin, options) {
      writes.push({ method: "put", text, origin, options });
      const parsed = parse(text, origin);
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      if (
        [...entries.values()].some(
          (entry) => entry.origin === origin && entry.name === parsed.belt.name,
        ) &&
        !options?.replace
      ) {
        return { status: "exists" };
      }
      return { status: "stored", entry: store(text, origin) };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      writes.push({
        method: "replaceIfUnchanged",
        id,
        expectedText,
        text,
        origin,
      });
      const current = entries.get(id);
      if (!current || current.text !== expectedText)
        return { status: "changed" };
      const parsed = parse(text, origin);
      if (!parsed.ok) return { status: "invalid", problems: parsed.problems };
      const entry = store(text, origin, id);
      return { status: "stored", entry };
    },
    async list() {
      return {
        entries: [...entries.values()].map((entry) => ({ ...entry })),
        unreadable: [],
      };
    },
  };
  return { entries, library, writes, store };
}

function action(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name === undefined ? {} : { name: [name] }),
  };
}

async function begin(library, offer, belt) {
  const lifecycle = createUpdateOfferPageLifecycle({
    offer,
    belt,
    library,
    savePrompt: async () => null,
  });
  const outcome = lifecycle.presentUpdate();
  assert.match(await lifecycle.page(), /update-belt-answer/);
  return { lifecycle, outcome };
}

function parsed(entry) {
  const result = readBelt(
    entry.text,
    entry.origin === "imported" ? "portable" : "local",
  );
  assert.equal(result.ok, true);
  return result.belt;
}

test("two save-as-new name conflicts preserve edits and keep update explicit", async () => {
  const competingA = { ...original, name: "first-copy", version: "4.0.0" };
  const competingB = { ...original, name: "second-copy", version: "5.0.0" };
  const env = createMemoryLibrary([
    [original, "imported"],
    [competingA, "saved"],
    [competingB, "saved"],
  ]);
  const originalEntry = (await env.library.list()).entries.find(
    (entry) => entry.name === original.name,
  );
  const originalBytes = originalEntry.text;
  const offer = offerBeltUpdate(originalEntry, original, [
    addedTool,
    addedSkill,
  ]);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["site-tools/check_images", "link-audit"]);

  // First submission proposes the tool gain alone and hits the first name.
  const toolOnlyItems = [
    original.items[0],
    {
      ...original.items[1],
      tools: [...original.items[1].tools, ...addedTool.tools],
    },
  ];
  offer.items = toolOnlyItems;
  offer.gained = ["site-tools/check_images"];
  offer.gainedItems = [addedTool];
  const { lifecycle, outcome } = await begin(env.library, offer, original);
  const first = await lifecycle.actions[UPDATE_BELT_ACTION](
    action("save-as-new", "first-copy"),
  );
  assert.match(first.main, /already taken/i);
  assert.match(first.announcement, /already taken/i);

  // Edit the selection before the next submission; now only the new skill is included.
  const skillOnlyItems = [...original.items, addedSkill];
  offer.items = skillOnlyItems;
  offer.gained = ["link-audit"];
  offer.gainedItems = [addedSkill];
  assert.match(await lifecycle.page(), /update-belt-answer/);
  const second = await lifecycle.actions[UPDATE_BELT_ACTION](
    action("save-as-new", "second-copy"),
  );
  assert.match(second.main, /already taken/i);
  assert.match(second.announcement, /already taken/i);

  assert.match(await lifecycle.page(), /update-belt-answer/);
  const savedPage = await lifecycle.actions[UPDATE_BELT_ACTION](
    action("save-as-new", "sample-belt-copy"),
  );
  assert.match(savedPage.main, /sample-belt-copy/);
  assert.match(savedPage.main, /version 1\.0\.0/i);
  assert.match(savedPage.announcement, /sample-belt-copy.*version 1\.0\.0/i);
  assert.deepEqual(await outcome, {
    status: "saved",
    name: "sample-belt-copy",
    version: "1.0.0",
  });

  assert.deepEqual(
    env.writes.map(({ method, origin, text }) => ({
      method,
      origin,
      belt: parsed({ text, origin }),
    })),
    [
      {
        method: "put",
        origin: "saved",
        belt: {
          ...original,
          name: "first-copy",
          version: "1.0.0",
          items: toolOnlyItems,
        },
      },
      {
        method: "put",
        origin: "saved",
        belt: {
          ...original,
          name: "second-copy",
          version: "1.0.0",
          items: skillOnlyItems,
        },
      },
      {
        method: "put",
        origin: "saved",
        belt: {
          ...original,
          name: "sample-belt-copy",
          version: "1.0.0",
          items: skillOnlyItems,
        },
      },
    ],
  );
  const storedOriginal = await env.library.get(originalEntry.id);
  assert.equal(storedOriginal.text, originalBytes);
  assert.equal(storedOriginal.name, original.name);
  assert.equal(storedOriginal.version, original.version);
  const savedCopy = (await env.library.list()).entries.find(
    (entry) => entry.name === "sample-belt-copy",
  );
  assert.ok(savedCopy);
  assert.deepEqual(parsed(savedCopy).items, [...original.items, addedSkill]);
  assert.equal(savedCopy.version, "1.0.0");

  // A separate fresh fixture proves that Update is an explicit one-step version bump.
  const updateEnv = createMemoryLibrary([[original, "imported"]]);
  const freshOriginal = (await updateEnv.library.list()).entries[0];
  const freshOffer = offerBeltUpdate(freshOriginal, original, [
    addedTool,
    addedSkill,
  ]);
  assert.ok(freshOffer);
  const explicit = await begin(updateEnv.library, freshOffer, original);
  const updatePage = await explicit.lifecycle.actions[UPDATE_BELT_ACTION](
    action("update"),
  );
  assert.deepEqual(await explicit.outcome, {
    status: "updated",
    name: original.name,
    version: "1.3.0",
  });
  assert.match(updatePage.main, /updated to version 1\.3\.0/i);
  assert.deepEqual(
    updateEnv.writes.map(({ method, id, expectedText, origin, text }) => ({
      method,
      id,
      expectedText,
      origin,
      belt: parsed({ text, origin }),
    })),
    [
      {
        method: "replaceIfUnchanged",
        id: freshOriginal.id,
        expectedText: freshOriginal.text,
        origin: "imported",
        belt: { ...original, version: "1.3.0", items: freshOffer.items },
      },
    ],
  );
  assert.equal(
    (await updateEnv.library.get(freshOriginal.id)).version,
    "1.3.0",
  );
});
