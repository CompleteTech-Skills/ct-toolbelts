import test from "node:test";
import assert from "node:assert/strict";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const skill = (name, path) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit: "a".repeat(40),
});

const belt = {
  format_version: 1,
  name: "shared",
  version: "1.2.3",
  items: [skill("base", "skills/base")],
};

const itemRef = (kind, id) => ({ kind, id });
const event = (type, ref, cause = "user") =>
  type === "load"
    ? { type, item: ref, cause, time: "2026-12-30T10:00:00.000Z", round: 1 }
    : { type, item: ref, time: "2026-12-30T10:00:01.000Z", round: 1 };
const entry = (overrides = {}) => ({
  id: "loaded-library-id",
  origin: "imported",
  storedAt: "2026-12-30T10:00:00.000Z",
  name: belt.name,
  version: belt.version,
  text: JSON.stringify(belt, null, 2),
  ...overrides,
});
const addedCandidate = (id, item) => ({ ref: itemRef(item.kind, id), item });

function setup(current = entry()) {
  const lookedUp = [];
  return {
    lookedUp,
    library: {
      async get(id) {
        lookedUp.push(id);
        return id === current.id ? current : undefined;
      },
    },
  };
}

test("offers user additions from the exact loaded library entry", async () => {
  const loaded = entry();
  const importedSameName = entry({
    id: "other-imported-id",
    text: JSON.stringify({ ...belt, version: "8.0.0" }, null, 2),
    version: "8.0.0",
  });
  const loadedLibraryEntry = entry();
  const lookedUp = [];
  const newItem = skill("added", "skills/added");
  const ref = itemRef("skill", "added-ref");
  const result = await offerUpdateFromSession({
    library: {
      async get(id) {
        lookedUp.push(id);
        return id === importedSameName.id
          ? importedSameName
          : loadedLibraryEntry;
      },
    },
    loaded: { id: loaded.id, version: loaded.version },
    beltItems: [itemRef("skill", "base-ref")],
    events: [event("load", ref)],
    candidates: [{ ref, item: newItem }],
  });

  assert.deepEqual(lookedUp, [loaded.id]);
  assert.equal(result.status, "offered");
  assert.equal(result.offer.entry.id, loaded.id);
  assert.deepEqual(result.offer.gained, ["added"]);
  assert.deepEqual(result.offer.items, [belt.items[0], newItem]);
});

test("repeated additions become one metadata item", async () => {
  const current = entry();
  const { library } = setup(current);
  const ref = itemRef("skill", "added-ref");
  const newItem = skill("added", "skills/added");
  const result = await offerUpdateFromSession({
    library,
    loaded: { id: current.id, version: current.version },
    beltItems: [],
    events: [event("load", ref), event("load", ref)],
    candidates: [{ ref, item: newItem }],
  });

  assert.equal(result.status, "offered");
  assert.deepEqual(result.offer.gained, ["added"]);
});

test("returns missing metadata instead of a partial proposal", async () => {
  const current = entry();
  const { library } = setup(current);
  const present = itemRef("skill", "present");
  const absent = itemRef("tool", "absent");
  const result = await offerUpdateFromSession({
    library,
    loaded: { id: current.id, version: current.version },
    beltItems: [],
    events: [event("load", present), event("load", absent)],
    candidates: [{ ref: present, item: skill("present", "skills/present") }],
  });

  assert.deepEqual(result, { status: "missing-metadata", refs: [absent] });
});

test("automatic loads and items from other loaded belts do not get proposed", async () => {
  const current = entry();
  const { library } = setup(current);
  const refs = [itemRef("skill", "automatic"), itemRef("skill", "other-belt")];
  const result = await offerUpdateFromSession({
    library,
    loaded: { id: current.id, version: current.version },
    beltItems: [refs[1]],
    events: [event("load", refs[0], "automatic"), event("load", refs[1])],
    candidates: refs.map((ref, index) => ({
      ref,
      item: skill(`added-${index}`, `skills/added-${index}`),
    })),
  });

  assert.deepEqual(result, { status: "no-gains" });
});

test("reports a library version change since the belt was loaded", async () => {
  const current = entry({
    version: "1.3.0",
    text: JSON.stringify({ ...belt, version: "1.3.0" }, null, 2),
  });
  const { library } = setup(current);
  const result = await offerUpdateFromSession({
    library,
    loaded: { id: current.id, version: belt.version },
    beltItems: [],
    events: [event("load", itemRef("skill", "new"))],
    candidates: [
      {
        ref: itemRef("skill", "new"),
        item: skill("new", "skills/new"),
      },
    ],
  });

  assert.deepEqual(result, {
    status: "changed",
    loadedVersion: belt.version,
    currentVersion: "1.3.0",
  });
});
