import assert from "node:assert/strict";
import {
  lstat,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { UPDATE_BELT_ACTION } from "../packages/picker/src/update-belt-screen.ts";
import {
  PREVIEW_DESTINATION_CHOICE,
  buildUpdateWritePreview,
  submitUpdateWithPreview,
  updateWritePreviewView,
} from "../packages/picker/src/update-write-preview.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const NOW = new Date("2026-12-31T12:00:00.000Z");

function skill(name, path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function makeBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [skill("site-check", "skills/site-check", COMMIT_A)],
    ...overrides,
  };
}

function libraryReader(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

async function withTempLibrary(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-write-preview-"));
  const root = await realpath(raw);
  const library = openBeltLibrary({
    root,
    read: libraryReader,
    now: () => NOW,
  });
  try {
    await run({ root, library });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

function spyNoWriteLibrary(base) {
  return {
    get: (id) => base.get(id),
    readOrThrow: (id) => base.readOrThrow(id),
    async put() {
      throw new Error("put must not be called during preview or cancellation");
    },
    async replaceIfUnchanged() {
      throw new Error(
        "replaceIfUnchanged must not be called during preview or cancellation",
      );
    },
  };
}

test("saved original shows original, in-place update, and save-as-new destinations", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({ name: "release-belt", version: "1.2.3" });
    const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("link-check", "skills/link-check", COMMIT_B),
    ]);
    assert.ok(offer);

    const listing = await library.list();
    const preview = buildUpdateWritePreview(
      offer,
      listing,
      "release-belt-plus",
    );

    assert.equal(preview.readOnly, true);
    assert.equal(preview.original.name, "release-belt");
    assert.equal(preview.original.origin, "saved");
    assert.equal(preview.original.version, "1.2.3");

    assert.equal(preview.inPlace.available, true);
    assert.equal(preview.inPlace.name, "release-belt");
    assert.equal(preview.inPlace.origin, "saved");
    assert.equal(preview.inPlace.version, "1.3.0");
    assert.equal(preview.inPlace.replacesOriginal, true);
    assert.equal(preview.inPlace.leavesOriginalUnchanged, false);

    assert.equal(preview.saveAsNew.status, "available");
    assert.equal(preview.saveAsNew.proposedName, "release-belt-plus");
    assert.equal(preview.saveAsNew.origin, "saved");
    assert.equal(preview.saveAsNew.version, "1.0.0");
    assert.equal(preview.saveAsNew.replacesOriginal, false);
    assert.equal(preview.saveAsNew.leavesOriginalUnchanged, true);
    assert.equal(preview.saveAsNew.collision, null);
    assert.deepEqual(preview.saveAsNew.sameNameOtherOrigin, []);
    assert.equal(preview.saveAsNew.canSubmit, true);

    const html = renderPage(
      updateWritePreviewView(offer, listing, {
        name: "release-belt-plus",
      }),
    );
    assert.match(html, /release-belt/);
    assert.match(html, /1\.2\.3/);
    assert.match(html, /1\.3\.0/);
    assert.match(html, /release-belt-plus/);
    assert.match(html, /Leaves original unchanged/i);
    assert.match(html, /Replaces original saved belt/i);
  });
});

test("imported original keeps imported origin for in-place update and leaves it unchanged on save-as-new", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({ name: "imported-belt", version: "2.4.1" });
    const stored = await library.put(JSON.stringify(belt, null, 2), "imported");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("extra-check", "skills/extra-check", COMMIT_B),
    ]);
    assert.ok(offer);

    const listing = await library.list();
    const preview = buildUpdateWritePreview(
      offer,
      listing,
      "imported-belt-fork",
    );

    assert.equal(preview.original.origin, "imported");
    assert.equal(preview.original.version, "2.4.1");
    assert.equal(preview.inPlace.origin, "imported");
    assert.equal(preview.inPlace.version, "2.5.0");
    assert.equal(preview.inPlace.replacesOriginal, true);

    assert.equal(preview.saveAsNew.origin, "saved");
    assert.equal(preview.saveAsNew.version, "1.0.0");
    assert.equal(preview.saveAsNew.leavesOriginalUnchanged, true);
    assert.match(
      preview.unchangedOnSaveAsNew,
      /imported belt "imported-belt" \(version 2\.4\.1\) unchanged/i,
    );

    const html = renderPage(
      updateWritePreviewView(offer, listing, {
        name: "imported-belt-fork",
      }),
    );
    assert.match(html, /imported/);
    assert.match(html, /saved/);
    assert.match(html, /2\.5\.0/);
    assert.match(html, /1\.0\.0/);
  });
});

test("distinguishes a real saved-origin collision from a same-name imported entry", async () => {
  await withTempLibrary(async ({ library }) => {
    const originalBelt = makeBelt({ name: "orig-belt", version: "1.0.0" });
    const otherOriginBelt = makeBelt({
      name: "shared-name",
      version: "3.0.0",
    });
    const savedCollisionBelt = makeBelt({
      name: "taken-name",
      version: "4.1.0",
    });

    const orig = await library.put(
      JSON.stringify(originalBelt, null, 2),
      "saved",
    );
    await library.put(JSON.stringify(otherOriginBelt, null, 2), "imported");
    await library.put(JSON.stringify(savedCollisionBelt, null, 2), "saved");
    assert.equal(orig.status, "stored");

    const offer = offerBeltUpdate(orig.entry, originalBelt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const listing = await library.list();

    // Same name in imported origin is NOT a collision for save-as-new (which writes to saved).
    const crossOrigin = buildUpdateWritePreview(offer, listing, "shared-name");
    assert.equal(crossOrigin.saveAsNew.status, "available");
    assert.equal(crossOrigin.saveAsNew.collision, null);
    assert.equal(crossOrigin.saveAsNew.canSubmit, true);
    assert.equal(crossOrigin.saveAsNew.sameNameOtherOrigin.length, 1);
    assert.equal(
      crossOrigin.saveAsNew.sameNameOtherOrigin[0].origin,
      "imported",
    );
    assert.equal(crossOrigin.saveAsNew.sameNameOtherOrigin[0].version, "3.0.0");

    const crossOriginHtml = renderPage(
      updateWritePreviewView(offer, listing, { name: "shared-name" }),
    );
    assert.match(crossOriginHtml, /not a collision/i);
    assert.match(crossOriginHtml, /Available:/i);

    // Same name in saved origin IS a real collision.
    const collision = buildUpdateWritePreview(offer, listing, "taken-name");
    assert.equal(collision.saveAsNew.status, "collision");
    assert.equal(collision.saveAsNew.canSubmit, false);
    assert.ok(collision.saveAsNew.collision);
    assert.equal(collision.saveAsNew.collision.origin, "saved");
    assert.equal(collision.saveAsNew.collision.version, "4.1.0");

    const collisionView = updateWritePreviewView(offer, listing, {
      name: "taken-name",
    });
    assert.match(collisionView.announcement ?? "", /Destination collision/i);
    assert.match(renderPage(collisionView), /Collision:/i);
  });
});

test("reports both a real saved collision and a same-name imported entry when both exist", async () => {
  await withTempLibrary(async ({ library }) => {
    const originalBelt = makeBelt({ name: "base-belt", version: "1.0.0" });
    const bothSaved = makeBelt({ name: "dup-name", version: "2.0.0" });
    const bothImported = makeBelt({ name: "dup-name", version: "5.0.0" });

    const orig = await library.put(
      JSON.stringify(originalBelt, null, 2),
      "imported",
    );
    await library.put(JSON.stringify(bothSaved, null, 2), "saved");
    await library.put(JSON.stringify(bothImported, null, 2), "imported");
    assert.equal(orig.status, "stored");

    const offer = offerBeltUpdate(orig.entry, originalBelt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const listing = await library.list();
    const preview = buildUpdateWritePreview(offer, listing, "dup-name");
    assert.equal(preview.saveAsNew.status, "collision");
    assert.equal(preview.saveAsNew.collision?.origin, "saved");
    assert.equal(preview.saveAsNew.collision?.version, "2.0.0");
    assert.equal(preview.saveAsNew.sameNameOtherOrigin.length, 1);
    assert.equal(preview.saveAsNew.sameNameOtherOrigin[0].origin, "imported");
    assert.equal(preview.saveAsNew.sameNameOtherOrigin[0].version, "5.0.0");
  });
});

for (const origin of ["saved", "imported"]) {
  test(`refresh keeps both origins when the name matches the ${origin} original`, async () => {
    await withTempLibrary(async ({ library }) => {
      const belt = makeBelt({ version: "1.0.0" });
      const original = await library.put(JSON.stringify(belt), origin);
      const other = await library.put(
        JSON.stringify({ ...belt, version: "4.2.0" }),
        origin === "saved" ? "imported" : "saved",
      );
      const offer = offerBeltUpdate(original.entry, belt, [
        skill("guide", "skills/guide"),
      ]);
      const listing = await library.list();
      const initial = buildUpdateWritePreview(offer, listing, belt.name);
      const reads = [];
      const refreshed = await submitUpdateWithPreview(
        offer,
        belt,
        {
          action: [UPDATE_BELT_ACTION],
          choice: [PREVIEW_DESTINATION_CHOICE],
          name: [belt.name],
        },
        listing,
        {
          ...spyNoWriteLibrary(library),
          readOrThrow(id) {
            reads.push(id);
            return library.readOrThrow(id);
          },
        },
      );
      assert.deepEqual(refreshed.preview, initial);
      assert.deepEqual(
        reads.sort(),
        [original.entry.id, other.entry.id].sort(),
      );
      const save = initial.saveAsNew;
      assert.equal(save.status, "same-as-original");
      assert.equal(save.canSubmit, false);
      assert.equal(
        save.collision.version,
        origin === "saved" ? "1.0.0" : "4.2.0",
      );
      assert.equal(save.sameNameOtherOrigin.length, 1);
      assert.equal(
        save.sameNameOtherOrigin[0].version,
        origin === "saved" ? "4.2.0" : "1.0.0",
      );
      for (const view of [
        updateWritePreviewView(offer, listing, { name: belt.name }),
        refreshed.view,
      ]) {
        const html = renderPage(view);
        assert.match(html, /must differ from the original/);
        if (origin === "imported") {
          assert.match(
            html,
            /Collision:.*saved belt named .*sample-belt.*version 4\.2\.0/,
          );
        } else {
          assert.match(html, /imported belt .*sample-belt.*version 4\.2\.0/);
          assert.doesNotMatch(html, /Collision:/);
        }
      }
    });
  });
}

test("initial and refreshed forms show each added item and retained conflict despite duplicate labels", async () => {
  await withTempLibrary(async ({ library }) => {
    const server = {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: "check", fingerprint: "sha256:" + "1".repeat(64) }],
    };
    const belt = makeBelt({
      items: [skill("example-skill", "skills/example-skill"), server],
    });
    const stored = await library.put(JSON.stringify(belt), "imported");
    assert.equal(stored.status, "stored");
    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("guide", "skills/one", COMMIT_B),
      skill("guide", "skills/two", COMMIT_B),
      skill("example-skill", "skills/example-skill", COMMIT_B),
      {
        ...server,
        tools: [
          { name: "check", fingerprint: "sha256:" + "2".repeat(64) },
          { name: "publish", fingerprint: "sha256:" + "3".repeat(64) },
        ],
      },
    ]);
    assert.deepEqual(offer.gained, ["guide", "site-tools/publish"]);
    const listing = await library.list();
    const refreshed = await submitUpdateWithPreview(
      offer,
      belt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: [PREVIEW_DESTINATION_CHOICE],
        name: ["copy"],
      },
      listing,
      spyNoWriteLibrary(library),
    );
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
    for (const view of [
      updateWritePreviewView(offer, listing),
      refreshed.view,
    ]) {
      const html = renderPage(view);
      assert.match(html, /Added items/);
      assert.equal(html.match(/<strong>guide<\/strong>/g)?.length, 2);
      assert.match(html, /skills\/one<\/code>, commit <code>b{40}/);
      assert.match(html, /skills\/two<\/code>, commit <code>b{40}/);
      assert.match(html, /publish<\/code>, fingerprint <code>sha256:3{64}/);
      assert.match(html, /Conflicts.*Keeping the original item versions/);
      assert.match(
        html,
        /example-skill — retained skill: .*skills\/example-skill<\/code>, commit <code>a{40}/,
      );
      assert.match(
        html,
        /site-tools\/check — retained tool: .*fingerprint <code>sha256:1{64}/,
      );
      assert.doesNotMatch(html, /sha256:2{64}/);
    }
  });
});

test("rejects empty, invalid, overlong, and same-as-original names", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({ name: "my-belt", version: "1.0.0" });
    const stored = await library.put(JSON.stringify(belt, null, 2), "imported");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);
    const { entries } = await library.list();

    assert.equal(
      buildUpdateWritePreview(offer, entries, "").saveAsNew.status,
      "empty",
    );

    for (const invalid of [
      "-bad-start",
      ".hidden",
      "has space",
      "bad/slash",
      "a".repeat(65),
    ]) {
      const result = buildUpdateWritePreview(offer, entries, invalid);
      assert.equal(
        result.saveAsNew.status,
        "invalid",
        `expected invalid for ${invalid}`,
      );
      assert.equal(result.saveAsNew.canSubmit, false);
    }

    const sameAsOriginal = buildUpdateWritePreview(offer, entries, "my-belt");
    assert.equal(sameAsOriginal.saveAsNew.status, "same-as-original");
    assert.equal(sameAsOriginal.saveAsNew.canSubmit, false);
    assert.match(sameAsOriginal.saveAsNew.problem ?? "", /must differ/i);
  });
});

test("refreshing preview updates destination without writing to library", async () => {
  await withTempLibrary(async ({ library }) => {
    const originalBelt = makeBelt({ name: "alpha-belt", version: "1.0.0" });
    const existingBelt = makeBelt({ name: "beta-belt", version: "2.0.0" });

    const orig = await library.put(
      JSON.stringify(originalBelt, null, 2),
      "saved",
    );
    await library.put(JSON.stringify(existingBelt, null, 2), "saved");
    assert.equal(orig.status, "stored");

    const offer = offerBeltUpdate(orig.entry, originalBelt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const noWrite = spyNoWriteLibrary(library);
    const initialEntries = (await library.list()).entries;

    const first = await submitUpdateWithPreview(
      offer,
      originalBelt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: [PREVIEW_DESTINATION_CHOICE],
        name: ["beta-belt"],
      },
      initialEntries,
      noWrite,
      { listEntries: async () => (await library.list()).entries },
    );
    assert.equal(first.result.status, "preview");
    assert.equal(first.preview.saveAsNew.status, "collision");
    assert.equal(first.requiresFreshOffer, false);

    const second = await submitUpdateWithPreview(
      offer,
      originalBelt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: [PREVIEW_DESTINATION_CHOICE],
        name: ["gamma-belt"],
      },
      initialEntries,
      noWrite,
      { listEntries: async () => (await library.list()).entries },
    );
    assert.equal(second.result.status, "preview");
    assert.equal(second.preview.saveAsNew.status, "available");
    assert.equal(second.preview.saveAsNew.proposedName, "gamma-belt");
    assert.match(renderPage(second.view), /gamma-belt/);

    // Confirm library still has only the 2 original entries.
    const after = await library.list();
    assert.equal(after.entries.length, 2);
  });
});

async function reviewBelt(library) {
  const belt = makeBelt({ version: "1.0.0" });
  const stored = await library.put(JSON.stringify(belt), "saved");
  assert.equal(stored.status, "stored");
  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);
  const { entries } = await library.list();
  return (choice, name, options, target = library) =>
    submitUpdateWithPreview(
      offer,
      belt,
      { action: [UPDATE_BELT_ACTION], choice: [choice], name: [name] },
      entries,
      target,
      options,
    );
}

test("default submission and refresh resolve a late saved claim by destination ID", async () => {
  await withTempLibrary(async ({ library }) => {
    const name = "claimed-name";
    await library.put(JSON.stringify(makeBelt({ name })), "imported");
    const submit = await reviewBelt(library);
    const claimed = await library.put(
      JSON.stringify(makeBelt({ name, version: "9.9.9" })),
      "saved",
    );
    assert.equal(claimed.status, "stored");

    await library.put(JSON.stringify(makeBelt({ version: "2.0.0" })), "saved", {
      replace: true,
    });
    const rejected = await submit("save-as-new", name);
    assert.equal(rejected.result.status, "name-taken");
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      name,
      undefined,
      spyNoWriteLibrary(library),
    );
    for (const response of [rejected, refreshed]) {
      assertStale(response, "2.0.0");
      const save = response.preview.saveAsNew;
      assert.equal(save.status, "collision");
      assert.equal(save.canSubmit, false);
      assert.equal(save.collision?.id, claimed.entry.id);
      assert.equal(save.collision?.version, "9.9.9");
      assert.equal(save.sameNameOtherOrigin[0].origin, "imported");
      const html = renderPage(response.view);
      assert.match(html, /Collision:.*9\.9\.9/);
      assert.doesNotMatch(html, /no saved belt currently uses/i);
    }
  });
});

test("refresh after rejection checks a saved claim missing from the same lagging listing", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const name = "copy";
    await library.put(JSON.stringify(makeBelt({ name })), "imported");
    const submit = await reviewBelt(library);
    const { entries } = await library.list();
    const options = { listEntries: async () => entries };
    const other = openBeltLibrary({
      root,
      read: libraryReader,
      now: () => NOW,
    });
    const claim = await other.put(
      JSON.stringify(makeBelt({ name, version: "2.0.0" })),
      "saved",
    );
    assert.equal(claim.status, "stored");

    const rejected = await submit("save-as-new", name, options);
    assert.equal(rejected.result.status, "name-taken");
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      name,
      options,
      spyNoWriteLibrary(library),
    );
    for (const response of [rejected, refreshed]) {
      const save = response.preview.saveAsNew;
      assert.equal(save.status, "collision");
      assert.equal(save.collision?.id, claim.entry.id);
      assert.equal(save.collision?.version, "2.0.0");
      assert.equal(save.canSubmit, false);
      assert.equal(save.sameNameOtherOrigin[0].origin, "imported");
      assert.doesNotMatch(
        renderPage(response.view),
        /no saved belt currently uses/i,
      );
    }
  });
});

function assertBlockedInitialSave(offer, source, name, reason) {
  const preview = buildUpdateWritePreview(offer, source, name);
  assert.equal(preview.saveAsNew.status, "unavailable");
  assert.equal(preview.saveAsNew.canSubmit, false);
  assert.equal(preview.saveAsNew.collision, null);
  assert.match(preview.saveAsNew.problem, reason);
  const html = renderPage(updateWritePreviewView(offer, source, { name }));
  assert.match(html, reason);
  assert.match(html, /value="save-as-new"[^>]*disabled/);
  assert.doesNotMatch(html, /no saved belt currently uses/i);
  return preview;
}

test("readable entries alone cannot establish that a saved destination is free", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const submit = await reviewBelt(library);
    const [original] = (await library.list()).entries;
    const offer = offerBeltUpdate(original, JSON.parse(original.text), [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    const copy = await library.put(
      JSON.stringify(makeBelt({ name: "copy" })),
      "saved",
    );
    await writeFile(join(root, copy.entry.id + ".json"), "{");
    const { entries } = await library.list();
    const initial = assertBlockedInitialSave(
      offer,
      entries,
      "copy",
      /refresh/i,
    );
    assert.equal(initial.inPlace.available, true);
    assertBlockedInitialSave(offer, entries, "free", /refresh/i);
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      "free",
      undefined,
      spyNoWriteLibrary(library),
    );
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
  });
});

for (const method of ["list", "listDetailed"]) {
  test(`${method} initial preview blocks unreadable and rejected saved IDs only`, async () => {
    await withTempLibrary(async ({ root, library }) => {
      const belt = makeBelt();
      const original = await library.put(JSON.stringify(belt), "saved");
      const offer = offerBeltUpdate(original.entry, belt, [
        skill("new-skill", "skills/new-skill", COMMIT_B),
      ]);
      const put = async (name, origin) => {
        const stored = await library.put(
          JSON.stringify(makeBelt({ name })),
          origin,
        );
        assert.equal(stored.status, "stored");
        return stored.entry.id + ".json";
      };
      await put("copy", "imported");
      const unreadable = await put("copy", "saved");
      const rejected = await put("rejected", "saved");
      const imported = await put("other", "imported");
      await writeFile(join(root, unreadable), "{");
      await writeFile(join(root, imported), "{");
      await writeFile(
        join(root, rejected),
        JSON.stringify({
          format: 1,
          origin: "saved",
          storedAt: NOW.toISOString(),
          text: "{}",
        }),
      );
      const listing = await library[method]();
      if (method === "listDetailed") {
        assert.deepEqual(
          listing.rejected.map(({ file }) => file),
          [rejected],
        );
      }
      const initial = assertBlockedInitialSave(
        offer,
        listing,
        "copy",
        /could not be read/i,
      );
      assert.equal(initial.saveAsNew.sameNameOtherOrigin[0].origin, "imported");
      assert.equal(initial.inPlace.available, method === "list");
      assertBlockedInitialSave(
        offer,
        listing,
        "rejected",
        /could not be read/i,
      );
      const other = buildUpdateWritePreview(offer, listing, "other");
      assert.equal(other.saveAsNew.status, "available");
      assert.equal(other.saveAsNew.canSubmit, true);
    });
  });
}

for (const listed of [false, true]) {
  test(`an unreadable saved destination is unavailable ${listed ? "with" : "without"} a listing`, async () => {
    await withTempLibrary(async ({ root, library }) => {
      const submit = await reviewBelt(library);
      const copy = await library.put(
        JSON.stringify(makeBelt({ name: "copy" })),
        "saved",
      );
      assert.equal(copy.status, "stored");
      await writeFile(join(root, copy.entry.id + ".json"), "{");
      assert.equal(await library.get(copy.entry.id), undefined);
      const response = await submit(
        PREVIEW_DESTINATION_CHOICE,
        "copy",
        listed
          ? { listEntries: async () => (await library.list()).entries }
          : undefined,
        spyNoWriteLibrary(library),
      );
      assert.equal(response.preview.saveAsNew.status, "unavailable");
      assert.equal(response.preview.saveAsNew.canSubmit, false);
      assert.equal(response.preview.inPlace.available, true);
      assert.match(response.refreshWarning, /saved destination/i);
      const html = renderPage(response.view);
      assert.match(html, /could not check/i);
      assert.match(html, /value="save-as-new"[^>]*disabled/);
      assert.doesNotMatch(html, /no saved belt currently uses/i);
    });
  });
}

test("Save as new returns a blocked comparison for a late unreadable saved claim", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const name = "copy";
    const submit = await reviewBelt(library);
    const initial = await submit(PREVIEW_DESTINATION_CHOICE, name);
    assert.equal(initial.preview.saveAsNew.canSubmit, true);

    const text = JSON.stringify(makeBelt({ name }));
    const imported = await library.put(text, "imported");
    const claim = await library.put(text, "saved");
    const file = join(root, claim.entry.id + ".json");
    await writeFile(file, "{");

    const response = await submit("save-as-new", name);
    assert.equal(response.result.status, "invalid");
    assert.match(response.refreshWarning, /saved destination/i);
    assert.match(response.view.announcement, /saved destination/i);
    assert.equal(response.preview.inPlace.available, true);
    const save = response.preview.saveAsNew;
    assert.equal(save.proposedName, name);
    assert.equal(save.destinationId, claim.entry.id);
    assert.equal(save.status, "unavailable");
    assert.equal(save.canSubmit, false);
    assert.equal(save.collision, null);
    assert.equal(save.sameNameOtherOrigin[0].id, imported.entry.id);
    const html = renderPage(response.view);
    assert.match(html, /name="name"[^>]*value="copy"/);
    assert.match(html, /value="save-as-new"[^>]*disabled/);
    assert.doesNotMatch(html, /no saved belt currently uses/i);
    assert.equal(await readFile(file, "utf8"), "{");
  });
});

for (const stage of ["lstat", "readFile"]) {
  test(`Save as new keeps a retry form when ${stage} fails on a late claim`, async () => {
    await withTempLibrary(async ({ root, library }) => {
      const submit = await reviewBelt(library);
      const name = "copy";
      const initial = await submit(PREVIEW_DESTINATION_CHOICE, name);
      assert.equal(initial.preview.saveAsNew.canSubmit, true);
      const writer = openBeltLibrary({
        root,
        read: libraryReader,
        now: () => NOW,
      });
      const claim = await writer.put(
        JSON.stringify(makeBelt({ name })),
        "saved",
      );
      const file = join(root, claim.entry.id + ".json");
      const before = await writer.list();
      let failed = false;
      const flaky = openBeltLibrary({
        root,
        read: libraryReader,
        now: () => NOW,
        fs: {
          async [stage](path, encoding) {
            if (path === file && !failed) {
              failed = true;
              throw Object.assign(new Error("claim read failed"), {
                code: "EIO",
              });
            }
            return stage === "lstat" ? lstat(path) : readFile(path, encoding);
          },
        },
      });
      const response = await submit("save-as-new", name, undefined, flaky);
      assert.equal(failed, true);
      assert.equal(response.result.status, "invalid");
      assert.match(response.refreshWarning, /saved destination/i);
      assert.match(response.view.announcement, /saved destination/i);
      assert.equal(response.preview.saveAsNew.status, "unavailable");
      assert.equal(response.preview.saveAsNew.canSubmit, false);
      const html = renderPage(response.view);
      assert.match(html, /name="name"[^>]*value="copy"/);
      assert.match(html, /value="save-as-new"[^>]*disabled/);
      assert.doesNotMatch(
        html,
        /claim read failed|no saved belt currently uses/i,
      );
      assert.deepEqual(await writer.list(), before);
      const retry = await submit(
        PREVIEW_DESTINATION_CHOICE,
        name,
        undefined,
        flaky,
      );
      assert.equal(retry.preview.saveAsNew.collision.id, claim.entry.id);
    });
  });
}

test("Save as new propagates a link failure even with the same I/O code as a failed read", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const submit = await reviewBelt(library);
    const before = await library.list();
    const error = Object.assign(new Error("link failed"), { code: "EIO" });
    const failing = openBeltLibrary({
      root,
      read: libraryReader,
      now: () => NOW,
      fs: {
        async link() {
          throw error;
        },
      },
    });
    await assert.rejects(
      submit("save-as-new", "copy", undefined, failing),
      (caught) => caught === error,
    );
    assert.deepEqual(await library.list(), before);
  });
});

test("an unreadable claim that disappears after put stays blocked until refresh", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const submit = await reviewBelt(library);
    const name = "vanishing-copy";
    const claim = await library.put(
      JSON.stringify(makeBelt({ name })),
      "saved",
    );
    const file = join(root, claim.entry.id + ".json");
    await writeFile(file, "{");
    const response = await submit("save-as-new", name, {
      requiresFreshOffer: true,
      async listEntries() {
        await rm(file);
        return (await library.list()).entries;
      },
    });
    assert.equal(response.requiresFreshOffer, true);
    assert.equal(response.preview.saveAsNew.status, "unavailable");
    assert.equal(response.preview.saveAsNew.canSubmit, false);
    assert.match(response.refreshWarning, /saved destination/i);
    const refreshed = await submit(PREVIEW_DESTINATION_CHOICE, name);
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
  });
});

test("Save as new propagates unrelated put failures unchanged", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    class UnreadableLibraryEntryError extends Error {}
    for (const error of [
      new UnreadableLibraryEntryError("Existing library entry is unreadable"),
      new Error("write failed"),
      new Error("Existing library entry is unreadable"),
    ]) {
      await assert.rejects(
        submit("save-as-new", "copy", undefined, {
          ...library,
          async put() {
            throw error;
          },
        }),
        (caught) => caught === error,
      );
    }
  });
});

test("a lagging full listing cannot hide changes to the original and both same-name entries", async () => {
  await withTempLibrary(async ({ library }) => {
    const name = "fork";
    const put = (origin, version) =>
      library.put(JSON.stringify(makeBelt({ name, version })), origin, {
        replace: true,
      });
    await put("saved", "2.0.0");
    await put("imported", "3.0.0");
    const submit = await reviewBelt(library);
    const { entries } = await library.list();
    await put("saved", "2.1.0");
    await put("imported", "3.1.0");
    await library.put(JSON.stringify(makeBelt({ version: "1.1.0" })), "saved", {
      replace: true,
    });

    const response = await submit(
      PREVIEW_DESTINATION_CHOICE,
      name,
      { listEntries: async () => entries },
      spyNoWriteLibrary(library),
    );
    assertStale(response, "1.1.0");
    const save = response.preview.saveAsNew;
    assert.equal(save.collision?.version, "2.1.0");
    assert.equal(save.sameNameOtherOrigin[0].version, "3.1.0");
  });
});

test("a summary alone needs a refresh before enabling replacement", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const [original] = (await library.list()).entries;
    const offer = offerBeltUpdate(original, JSON.parse(original.text), [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    const { entries } = await library.listDetailed();
    const initial = buildUpdateWritePreview(offer, entries, "copy");
    assert.equal(initial.inPlace.available, false);
    assert.match(initial.inPlace.unavailableReason, /refresh/i);
    assert.equal(initial.requiresFreshOffer, false);
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      "copy",
      {
        listEntries: async () => entries,
        requiresFreshOffer: initial.requiresFreshOffer,
      },
      spyNoWriteLibrary(library),
    );
    assert.equal(refreshed.preview.inPlace.available, true);

    const changed = buildUpdateWritePreview(offer, [
      { ...original, text: original.text + " " },
    ]);
    assert.equal(changed.requiresFreshOffer, true);
    assert.equal(changed.inPlace.available, false);
  });
});

for (const method of ["list", "listDetailed"]) {
  test(`${method} refresh detects different original text with the same version and timestamp`, async () => {
    await withTempLibrary(async ({ library }) => {
      const submit = await reviewBelt(library);
      const [original] = (await library.list()).entries;
      const reformatted = JSON.stringify(JSON.parse(original.text), null, 2);
      assert.notEqual(reformatted, original.text);
      const replacement = await library.put(reformatted, "saved", {
        replace: true,
      });
      assert.equal(replacement.status, "stored");
      assert.equal(replacement.entry.storedAt, original.storedAt);
      const response = await submit(
        PREVIEW_DESTINATION_CHOICE,
        "copy",
        { listEntries: async () => (await library[method]()).entries },
        spyNoWriteLibrary(library),
      );
      assertStale(response, original.version);
      assert.equal(response.preview.saveAsNew.canSubmit, true);
      assert.equal((await submit("update", "")).result.status, "changed");
    });
  });
}

test("default refresh replaces and clears same-name import details independently of the saved name", async () => {
  await withTempLibrary(async ({ root, library }) => {
    const name = "fork";
    const imported = await library.put(
      JSON.stringify(makeBelt({ name, version: "1.0.0" })),
      "imported",
    );
    assert.equal(imported.status, "stored");
    const submit = await reviewBelt(library);
    const refresh = () =>
      submit(
        PREVIEW_DESTINATION_CHOICE,
        name,
        undefined,
        spyNoWriteLibrary(library),
      );
    await library.put(
      JSON.stringify(makeBelt({ name, version: "2.0.0" })),
      "imported",
      { replace: true },
    );
    const latest = await refresh();
    assert.equal(
      latest.preview.saveAsNew.sameNameOtherOrigin[0].version,
      "2.0.0",
    );
    assert.match(
      renderPage(latest.view),
      /imported belt .*fork.*version 2\.0\.0/i,
    );
    assert.equal(latest.preview.saveAsNew.canSubmit, true);

    const file = join(root, imported.entry.id + ".json");
    await writeFile(file, "{");
    const unreadable = await refresh();
    assert.match(unreadable.refreshWarning, /imported/i);
    assert.match(
      renderPage(unreadable.view),
      /imported.*could not be refreshed/i,
    );
    await rm(file);
    const missing = await refresh();
    assert.equal(missing.refreshWarning, null);
    for (const response of [unreadable, missing]) {
      assert.deepEqual(response.preview.saveAsNew.sameNameOtherOrigin, []);
      assert.equal(response.preview.saveAsNew.status, "available");
      assert.equal(response.preview.saveAsNew.canSubmit, true);
      assert.doesNotMatch(
        renderPage(response.view),
        /same name in another origin/i,
      );
    }
  });
});

test("a rejected name stays blocked when conflict details cannot be read", async () => {
  await withTempLibrary(async ({ library }) => {
    const name = "taken";
    const submit = await reviewBelt(library);
    await library.put(JSON.stringify(makeBelt({ name })), "saved");
    for (const get of [
      async () => undefined,
      async () => {
        throw new Error("read failed");
      },
    ]) {
      const rejected = await submit(
        "save-as-new",
        name,
        { listEntries: async () => [] },
        { ...library, get, readOrThrow: get },
      );
      assert.equal(rejected.result.status, "name-taken");
      const save = rejected.preview.saveAsNew;
      assert.equal(save.status, "collision");
      assert.equal(save.canSubmit, false);
      assert.equal(save.collision, null);
      assert.match(save.problem, /taken/i);
      const html = renderPage(rejected.view);
      assert.match(html, /Collision:.*unavailable/i);
      assert.doesNotMatch(html, /no saved belt currently uses/i);
    }
  });
});

test("a failed preview read cannot advertise either destination as available", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const failRead = async () => {
      throw new Error("read failed");
    };
    const response = await submit(
      PREVIEW_DESTINATION_CHOICE,
      "unchecked",
      undefined,
      {
        ...spyNoWriteLibrary(library),
        get: failRead,
        readOrThrow: failRead,
      },
    );
    assert.equal(response.result.status, "preview");
    assert.equal(response.preview.inPlace.currentVersion, null);
    assert.equal(response.preview.inPlace.available, false);
    assert.equal(response.preview.saveAsNew.status, "unavailable");
    assert.equal(response.preview.saveAsNew.canSubmit, false);
    const html = renderPage(response.view);
    assert.match(html, /could not check/i);
    assert.doesNotMatch(
      html,
      /Replaces original|no saved belt currently uses/i,
    );
  });
});

test("a lagging listing does not replace the write confirmation", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const { entries } = await library.list();
    const response = await submit("update", "", {
      listEntries: async () => entries,
    });
    assert.equal(response.result.status, "updated");
    assert.equal(response.preview, null);
    assert.match(response.refreshWarning, /written version/);
    assert.match(renderPage(response.view), /updated to version 1\.1\.0/i);
  });
});

test("successful updates retire the reviewed comparison and show the written version", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const options = { listEntries: async () => (await library.list()).entries };
    const updated = await submit("update", "", options);
    assert.equal(updated.result.status, "updated");
    assert.equal(updated.preview, null);
    const html = renderPage(updated.view);
    assert.match(html, /updated to version 1\.1\.0/i);
    assert.doesNotMatch(html, /1\.0\.0|<form|Compare destinations/);

    const retry = await submit("update", "", options);
    assert.equal(retry.result.status, "changed");
    assertStale(retry, "1.1.0");
  });
});

test("a listing failure after a write preserves the result and reports the refresh separately", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    let reads = 0;
    const options = {
      listEntries: async () => {
        reads++;
        throw new Error("private read error");
      },
    };
    const saved = await submit("save-as-new", "fresh", options);
    assert.equal(saved.result.status, "saved");
    assert.equal(saved.result.entry.name, "fresh");
    assert.deepEqual(
      await library.get(saved.result.entry.id),
      saved.result.entry,
    );
    assert.equal(saved.preview, null);
    assert.match(saved.view.announcement, /saved as "fresh"/i);
    assert.match(saved.refreshWarning, /comparison.*unavailable/i);
    const html = renderPage(saved.view);
    assert.match(html, /comparison.*unavailable/i);
    assert.doesNotMatch(html, /private read error|<form|Compare destinations/);
    assert.equal(reads, 1);

    const retry = await submit("save-as-new", "fresh", options);
    assert.equal(retry.result.status, "name-taken");
    assert.equal(retry.preview.saveAsNew.collision?.id, saved.result.entry.id);
    assert.equal(retry.preview.saveAsNew.canSubmit, false);
    assert.match(renderPage(retry.view), /already taken/i);
  });
});

function assertStale(response, version) {
  assert.equal(response.requiresFreshOffer, true);
  assert.equal(response.preview.original.version, "1.0.0");
  assert.equal(response.preview.inPlace.currentVersion, version);
  assert.equal(response.preview.inPlace.available, false);
  assert.equal(response.preview.inPlace.replacesOriginal, false);
  assert.equal(response.preview.inPlace.leavesOriginalUnchanged, true);
  assert.match(
    response.preview.inPlace.unavailableReason,
    /fresh update offer/i,
  );
  const html = renderPage(response.view);
  assert.match(html, /reviewed snapshot/i);
  assert.ok(html.includes(version));
  assert.match(html, /Unavailable/);
  assert.match(html, /value="update"[^>]*disabled/);
  assert.doesNotMatch(
    html,
    /Current entry in library|Replaces original|version 1\.0\.0\) unchanged/i,
  );
}

test("a changed listing retires the in-place option before submitting", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    await library.put(JSON.stringify(makeBelt({ version: "2.0.0" })), "saved", {
      replace: true,
    });
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      "another",
      {
        listEntries: async () => (await library.list()).entries,
      },
      spyNoWriteLibrary(library),
    );
    assertStale(refreshed, "2.0.0");
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
  });
});

test("a fresh offer requirement survives refresh even if the version looks unchanged", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const refreshed = await submit(
      PREVIEW_DESTINATION_CHOICE,
      "another",
      {
        requiresFreshOffer: true,
      },
      spyNoWriteLibrary(library),
    );
    assertStale(refreshed, "1.0.0");
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
  });
});

test("preserves submit-time conflict check on concurrent name claim", async () => {
  await withTempLibrary(async ({ library }) => {
    const originalBelt = makeBelt({ name: "origin-belt", version: "1.0.0" });
    const orig = await library.put(
      JSON.stringify(originalBelt, null, 2),
      "imported",
    );
    assert.equal(orig.status, "stored");

    const offer = offerBeltUpdate(orig.entry, originalBelt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const snapshot = await library.list();
    const preview = buildUpdateWritePreview(offer, snapshot, "claimed-name");
    assert.equal(preview.saveAsNew.status, "available");

    // Concurrent actor claims "claimed-name" in saved origin after preview was rendered.
    const claimedBelt = makeBelt({ name: "claimed-name", version: "9.9.9" });
    const claimed = await library.put(
      JSON.stringify(claimedBelt, null, 2),
      "saved",
    );
    assert.equal(claimed.status, "stored");

    const submission = await submitUpdateWithPreview(
      offer,
      originalBelt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: ["save-as-new"],
        name: ["claimed-name"],
      },
      snapshot,
      library,
      { listEntries: async () => (await library.list()).entries },
    );

    assert.equal(submission.result.status, "name-taken");
    assert.equal(submission.preview.saveAsNew.status, "collision");
    assert.equal(submission.preview.saveAsNew.collision?.version, "9.9.9");
    assert.match(renderPage(submission.view), /already taken/i);

    // Original imported belt and claiming saved belt are both untouched.
    const afterOrig = await library.get(orig.entry.id);
    const afterClaim = await library.get(claimed.entry.id);
    assert.equal(afterOrig?.version, "1.0.0");
    assert.equal(afterClaim?.version, "9.9.9");
  });
});

test("preserves submit-time conflict check when original changes before update", async () => {
  await withTempLibrary(async ({ library }) => {
    const originalBelt = makeBelt({ name: "race-belt", version: "1.0.0" });
    const orig = await library.put(
      JSON.stringify(originalBelt, null, 2),
      "saved",
    );
    assert.equal(orig.status, "stored");

    const offer = offerBeltUpdate(orig.entry, originalBelt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const snapshot = (await library.list()).entries;

    // Concurrent actor updates the original belt before user confirms update.
    const updatedOther = makeBelt({ name: "race-belt", version: "1.0.1" });
    const replaced = await library.put(
      JSON.stringify(updatedOther, null, 2),
      "saved",
      { replace: true },
    );
    assert.equal(replaced.status, "stored");

    const submission = await submitUpdateWithPreview(
      offer,
      originalBelt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: ["update"],
      },
      snapshot,
      library,
      { listEntries: async () => (await library.list()).entries },
    );

    assert.equal(submission.result.status, "changed");
    assertStale(submission, "1.0.1");

    const after = await library.get(orig.entry.id);
    assert.equal(after?.version, "1.0.1");
  });
});

test("cancelling after the original changes retires the comparison even with a stale listing", async () => {
  await withTempLibrary(async ({ library }) => {
    const submit = await reviewBelt(library);
    const { entries } = await library.list();
    const replacement = await library.put(
      JSON.stringify(makeBelt({ version: "2.0.0" })),
      "saved",
      { replace: true },
    );
    assert.equal(replacement.status, "stored");
    let listings = 0;
    for (const options of [
      undefined,
      {
        listEntries: async () => {
          listings++;
          return entries;
        },
        requiresFreshOffer: true,
      },
    ]) {
      const cancelled = await submit(
        "not-now",
        "copy",
        options,
        spyNoWriteLibrary(library),
      );
      assert.equal(cancelled.result.status, "not-saved");
      assert.equal(cancelled.preview, null);
      assert.equal(cancelled.refreshWarning, null);
      assert.equal(
        cancelled.requiresFreshOffer,
        options?.requiresFreshOffer ?? false,
      );
      assert.equal(cancelled.view.announcement, "Nothing was saved.");
      const html = renderPage(cancelled.view);
      assert.match(html, /Nothing was saved\./);
      assert.doesNotMatch(
        html,
        /<form|Compare destinations|Replaces original|1\.0\.0/,
      );
    }
    assert.equal(listings, 0);
    assert.deepEqual(
      await library.get(replacement.entry.id),
      replacement.entry,
    );
  });
});

test("cancellation makes no writes and leaves library unchanged", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({ name: "cancel-belt", version: "1.0.0" });
    const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const snapshot = (await library.list()).entries;
    const submission = await submitUpdateWithPreview(
      offer,
      belt,
      {
        action: [UPDATE_BELT_ACTION],
        choice: ["not-now"],
        name: ["unused-name"],
      },
      snapshot,
      spyNoWriteLibrary(library),
    );

    assert.equal(submission.result.status, "not-saved");
    assert.equal(submission.requiresFreshOffer, false);
    assert.match(renderPage(submission.view), /Nothing was saved\./);

    const after = await library.list();
    assert.equal(after.entries.length, 1);
    assert.equal(after.entries[0].version, "1.0.0");
  });
});

test("reflects unavailable in-place update without hiding save-as-new destination", async () => {
  await withTempLibrary(async ({ library }) => {
    const longMinor = "9".repeat(60);
    const belt = makeBelt({
      name: "max-version-belt",
      version: `1.${longMinor}.0`,
    });
    const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);
    assert.ok(offer.updateUnavailableReason);

    const listing = await library.list();
    const preview = buildUpdateWritePreview(
      offer,
      listing,
      "fresh-version-belt",
    );
    assert.equal(preview.inPlace.available, false);
    assert.equal(preview.inPlace.replacesOriginal, false);
    assert.equal(preview.inPlace.leavesOriginalUnchanged, true);
    assert.equal(preview.saveAsNew.status, "available");
    assert.equal(preview.saveAsNew.canSubmit, true);

    const html = renderPage(
      updateWritePreviewView(offer, listing, {
        name: "fresh-version-belt",
      }),
    );
    assert.match(html, /Unavailable/);
    assert.doesNotMatch(html, /value="update"/);
  });
});

test("a local-only server blocks imported replacement but still allows a saved copy", async () => {
  await withTempLibrary(async ({ library }) => {
    const tools = [
      { name: "inspect", fingerprint: "sha256:" + "a".repeat(64) },
    ];
    const belt = makeBelt({
      name: "launch-website",
      version: "1.0.0",
      items: [
        skill("site-check", "skills/site-check"),
        {
          kind: "tool",
          server: "packaged",
          package: "npm:site-tools@1.2.3",
          tools,
        },
      ],
    });
    const stored = await library.put(JSON.stringify(belt), "imported");
    assert.equal(stored.status, "stored");
    const added = { kind: "tool", server: "local", tools };
    const offer = offerBeltUpdate(stored.entry, belt, [added]);
    const listing = await library.list();
    const name = "local-copy";
    const submit = (choice) =>
      submitUpdateWithPreview(
        offer,
        belt,
        { action: [UPDATE_BELT_ACTION], choice: [choice], name: [name] },
        listing,
        library,
      );
    const initial = buildUpdateWritePreview(offer, listing, name);
    const refreshed = await submit(PREVIEW_DESTINATION_CHOICE);
    const rejected = await submit("update");
    assert.equal(rejected.result.status, "invalid");
    for (const preview of [initial, refreshed.preview, rejected.preview]) {
      assert.equal(preview.requiresFreshOffer, false);
      assert.equal(preview.inPlace.available, false);
      assert.equal(preview.inPlace.replacesOriginal, false);
      assert.match(
        preview.inPlace.unavailableReason,
        /portable tool servers require an origin/i,
      );
    }
    assert.match(renderPage(refreshed.view), /value="update"[^>]*disabled/);
    assert.doesNotMatch(renderPage(rejected.view), /Replaces original/i);
    assert.equal(refreshed.preview.saveAsNew.canSubmit, true);
    const saved = await submit("save-as-new");
    assert.equal(saved.result.status, "saved");
    assert.equal(saved.result.entry.origin, "saved");
    assert.deepEqual(JSON.parse(saved.result.entry.text).items.at(-1), added);
    assert.deepEqual(await library.get(stored.entry.id), stored.entry);
    const localOffer = offerBeltUpdate(
      saved.result.entry,
      JSON.parse(saved.result.entry.text),
      [skill("extra", "skills/extra")],
    );
    assert.equal(
      buildUpdateWritePreview(localOffer, [saved.result.entry]).inPlace
        .available,
      true,
    );
  });
});

test("a merged belt over the item limit is unavailable for either destination", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({
      items: Array.from({ length: 50 }, (_, i) =>
        skill("check-" + i, "skills/check-" + i),
      ),
    });
    const stored = await library.put(JSON.stringify(belt), "saved");
    assert.equal(stored.status, "stored");
    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("extra", "skills/extra"),
    ]);
    const preview = buildUpdateWritePreview(
      offer,
      await library.list(),
      "copy",
    );
    assert.equal(preview.inPlace.available, false);
    assert.ok(preview.inPlace.unavailableReason);
    assert.equal(preview.saveAsNew.status, "unavailable");
    assert.equal(preview.saveAsNew.canSubmit, false);
    assert.ok(preview.saveAsNew.problem);
  });
});

test("escapes untrusted characters in previewed names and renders valid picker HTML", async () => {
  await withTempLibrary(async ({ library }) => {
    const belt = makeBelt({ name: "safe-belt", version: "1.0.0" });
    const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
    assert.equal(stored.status, "stored");

    const offer = offerBeltUpdate(stored.entry, belt, [
      skill("new-skill", "skills/new-skill", COMMIT_B),
    ]);
    assert.ok(offer);

    const listing = await library.list();
    const xss = '<script>alert("x")</script>';
    const html = renderPage(
      updateWritePreviewView(offer, listing, { name: xss }),
    );
    assert.doesNotMatch(html, /<script>alert\(/);
    assert.match(html, /&lt;script&gt;alert/);
  });
});
