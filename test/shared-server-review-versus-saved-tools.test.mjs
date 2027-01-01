import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";
import {
  updateOfferSharedServerReview,
  updateOfferSharedServerReviewView,
} from "../packages/picker/src/update-offer-shared-server-review.ts";

const alpha = {
  server: "alpha",
  url: "https://tools.example.org/alpha/mcp",
};
const beta = {
  server: "beta",
  package: "npm:@example/beta-tools@1.2.3",
};
const alphaMoved = {
  server: "alpha",
  url: "https://tools.example.org/alpha/v2",
};

const tool = (name, digit) => ({
  name,
  fingerprint: "sha256:" + digit.repeat(64),
});

const serverItem = (source, ...tools) => ({
  kind: "tool",
  ...source,
  tools,
});

function parseBelt(text, origin) {
  const result = readBelt(text, origin === "imported" ? "portable" : "local");
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.belt;
}

function originalDocument() {
  return {
    format_version: 1,
    name: "field-notes",
    version: "2.4.9",
    items: [serverItem(alpha, tool("inspect", "1"))],
  };
}

function additions() {
  return [
    // Existing server gains a second tool.
    serverItem(alpha, tool("export", "2")),
    // New server offers the same tool name ("export") with its own fingerprint, plus another tool.
    serverItem(beta, tool("export", "3"), tool("format", "4")),
    // Later conflicting definition for the accepted gain on alpha (must not hide alpha/export or affect beta/export).
    serverItem(alpha, tool("export", "9")),
  ];
}

async function createTempLibrary(t, startTime = "2027-01-01T12:00:00.000Z") {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "ct-shared-server-review-")),
  );
  t.after(async () => {
    await rm(root, { recursive: true, force: true });
  });
  let tick = Date.parse(startTime);
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(tick++),
  });
  const stored = await library.put(
    JSON.stringify(originalDocument(), null, 2),
    "imported",
  );
  assert.equal(stored.status, "stored");
  const entry = stored.entry;
  const belt = parseBelt(entry.text, entry.origin);
  return { root, library, entry, belt };
}

function summarizeGroups(review) {
  return [...review.sharedServers, ...review.newServers].map((group) => ({
    server: group.server,
    package: group.package,
    url: group.url,
    tools: [...group.existingTools, ...group.addedTools],
  }));
}

function summarizeSavedItems(belt) {
  return belt.items.map((item) => {
    assert.equal(item.kind, "tool");
    return {
      server: item.server,
      package: item.package,
      url: item.url,
      tools: item.tools.map((entry) => entry.name),
    };
  });
}

test("review assigns colliding tool names and later conflicts to the right servers", async (t) => {
  const { entry, belt } = await createTempLibrary(t);
  const offer = offerBeltUpdate(entry, belt, additions());
  assert.ok(offer);
  const before = structuredClone(offer);

  const review = updateOfferSharedServerReview(offer);
  assert.deepEqual(review, {
    status: "ready",
    sharedServers: [
      {
        ...alpha,
        existingTools: ["inspect"],
        addedTools: ["export"],
      },
    ],
    newServers: [
      {
        ...beta,
        existingTools: [],
        addedTools: ["export", "format"],
      },
    ],
    conflicts: ["alpha/export"],
  });
  assert.deepEqual(offer, before);

  // Confirm offer.gainedItems lists accepted gains without origins while the review restores them.
  assert.deepEqual(offer.gained, [
    "alpha/export",
    "beta/export",
    "beta/format",
  ]);
  assert.deepEqual(offer.gainedItems, [
    { kind: "tool", server: "alpha", tools: [tool("export", "2")] },
    { kind: "tool", server: "beta", tools: [tool("export", "3")] },
    { kind: "tool", server: "beta", tools: [tool("format", "4")] },
  ]);

  const { main } = renderUpdate(updateOfferSharedServerReviewView(offer));
  const [existingPart, rest] = main.split("<h2>New servers</h2>");
  const [newPart, conflictPart] = rest.split("<h2>Conflicts</h2>");
  assert.ok(existingPart.includes(alpha.url));
  assert.match(
    existingPart,
    /<h3>alpha<.*?Existing tools<.*?inspect<.*?Added tools<.*?export</s,
  );
  assert.ok(newPart.includes(beta.package));
  assert.match(newPart, /<h3>beta<.*?Added tools<.*?export, format</s);
  assert.match(conflictPart, /alpha\/export/);
  assert.doesNotMatch(conflictPart, /beta\/export/);
  assert.doesNotMatch(main, /<(?:a|form|button|input)\b/);
});

test("conflicting origin on existing server cannot hijack gains or hide same-name tool on new server", async (t) => {
  const { entry, belt } = await createTempLibrary(t);
  const offer = offerBeltUpdate(entry, belt, [
    ...additions(),
    // Different address for alpha offering "format" (which beta validly adds).
    serverItem(alphaMoved, tool("format", "a")),
  ]);
  assert.ok(offer);

  const review = updateOfferSharedServerReview(offer);
  assert.deepEqual(review.sharedServers, [
    {
      ...alpha,
      existingTools: ["inspect"],
      addedTools: ["export"],
    },
  ]);
  assert.deepEqual(review.newServers, [
    {
      ...beta,
      existingTools: [],
      addedTools: ["export", "format"],
    },
  ]);
  assert.deepEqual(review.conflicts, ["alpha/export", "alpha/format"]);

  const alphaItem = offer.items.find((item) => item.server === "alpha");
  const betaItem = offer.items.find((item) => item.server === "beta");
  assert.equal(alphaItem.url, alpha.url);
  assert.deepEqual(alphaItem.tools, [
    tool("inspect", "1"),
    tool("export", "2"),
  ]);
  assert.equal(betaItem.package, beta.package);
  assert.deepEqual(betaItem.tools, [tool("export", "3"), tool("format", "4")]);
});

for (const choice of ["update", "save-as-new"]) {
  test(`${choice} against a fresh temporary library matches the reviewed servers, addresses, fingerprints and versions`, async (t) => {
    const { library, entry, belt } = await createTempLibrary(t);
    const originalSnapshot = structuredClone(await library.get(entry.id));
    const offer = offerBeltUpdate(entry, belt, additions());
    assert.ok(offer);

    const review = updateOfferSharedServerReview(offer);
    const isUpdate = choice === "update";
    const copyName = "field-notes-copy";
    const answer = isUpdate ? { choice } : { choice, name: copyName };

    const result = await answerBeltUpdate({ offer, belt, answer, library });
    assert.equal(result.status, isUpdate ? "updated" : "saved");

    const stored = await library.get(result.entry.id);
    assert.deepEqual(stored, result.entry);
    assert.equal(stored.origin, isUpdate ? "imported" : "saved");

    const saved = parseBelt(stored.text, stored.origin);
    assert.equal(saved.name, isUpdate ? originalSnapshot.name : copyName);
    assert.equal(saved.version, isUpdate ? "2.5.0" : "1.0.0");

    // Saved items match the review grouping, addresses, and accepted fingerprints.
    assert.deepEqual(summarizeSavedItems(saved), summarizeGroups(review));
    assert.deepEqual(saved.items, [
      {
        kind: "tool",
        ...alpha,
        tools: [tool("inspect", "1"), tool("export", "2")],
      },
      {
        kind: "tool",
        ...beta,
        tools: [tool("export", "3"), tool("format", "4")],
      },
    ]);

    const listed = await library.list();
    if (isUpdate) {
      assert.equal(stored.id, entry.id);
      assert.equal(listed.entries.length, 1);
      assert.equal(listed.entries[0].id, entry.id);
    } else {
      assert.notEqual(stored.id, entry.id);
      assert.equal(listed.entries.length, 2);
      const originalAfter = await library.get(entry.id);
      assert.deepEqual(originalAfter, originalSnapshot);
      const parsedOriginal = parseBelt(
        originalAfter.text,
        originalAfter.origin,
      );
      assert.equal(parsedOriginal.name, "field-notes");
      assert.equal(parsedOriginal.version, "2.4.9");
      assert.deepEqual(parsedOriginal.items, [
        serverItem(alpha, tool("inspect", "1")),
      ]);
    }
  });
}

test("declining, reusing the original name, and stale updates leave the temporary library unchanged", async (t) => {
  const { library, entry, belt } = await createTempLibrary(t);
  const offer = offerBeltUpdate(entry, belt, additions());
  assert.ok(offer);

  const declined = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "not-now" },
    library,
  });
  assert.equal(declined.status, "not-saved");

  const reusedName = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: entry.name },
    library,
  });
  assert.equal(reusedName.status, "invalid");

  assert.deepEqual(await library.get(entry.id), entry);
  assert.equal((await library.list()).entries.length, 1);

  const revisedText = JSON.stringify(
    { ...originalDocument(), description: "Revised concurrently" },
    null,
    2,
  );
  const replaced = await library.replaceIfUnchanged(
    entry.id,
    entry.text,
    revisedText,
    entry.origin,
  );
  assert.equal(replaced.status, "stored");

  const stale = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(stale.status, "changed");
  assert.deepEqual(await library.get(entry.id), replaced.entry);
  assert.equal((await library.list()).entries.length, 1);
});
