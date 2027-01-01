import assert from "node:assert/strict";
import test from "node:test";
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

const docs = {
  server: "docs",
  package: "npm:@example/docs@1.2.3-rc.1+build.7",
};
const site = {
  server: "site",
  url: "https://Tools.example.org:8443/Site%2FDocs?view=full&order=asc",
};
const archive = { server: "archive", package: "oci:example.org/archive@2.0.1" };
const tool = (name, digit) => ({
  name,
  fingerprint: "sha256:" + digit.repeat(64),
});
const server = (source, ...tools) => ({ kind: "tool", ...source, tools });

function parse(text, origin) {
  const result = readBelt(text, origin === "imported" ? "portable" : "local");
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.belt;
}

function fixture(items, additions, origin = "imported") {
  const original = {
    format_version: 1,
    name: "publishing",
    version: "2.4.9",
    items,
  };
  const entry = {
    id: "original",
    storedAt: "2026-12-31T12:00:00Z",
    origin,
    name: original.name,
    version: original.version,
    text: JSON.stringify(original, null, 2),
  };
  const belt = parse(entry.text, origin);
  const offer = offerBeltUpdate(entry, belt, additions);
  assert.ok(offer);
  return { entry, belt, offer };
}

function mixedOffer() {
  return fixture(
    [
      server(docs, tool("search", "1"), tool("read", "2")),
      server(site, tool("read", "3")),
    ],
    [
      server(site, tool("publish", "4"), tool("search", "5")),
      server(docs, tool("publish", "6")),
      server(docs, tool("publish", "6")),
      server(archive, tool("read", "7"), tool("publish", "8")),
      server(
        { ...docs, package: "npm:@example/docs@2.0.0" },
        tool("remove", "9"),
      ),
      server(site, tool("read", "a")),
    ],
  );
}

test("keeps existing tools and groups each gain under its exact server definition", () => {
  const { offer } = mixedOffer();
  const before = structuredClone(offer);
  const review = updateOfferSharedServerReview(offer);
  assert.deepEqual(review, {
    status: "ready",
    sharedServers: [
      { ...docs, existingTools: ["search", "read"], addedTools: ["publish"] },
      { ...site, existingTools: ["read"], addedTools: ["publish", "search"] },
    ],
    newServers: [
      { ...archive, existingTools: [], addedTools: ["read", "publish"] },
    ],
    conflicts: ["docs/remove", "site/read"],
  });
  assert.deepEqual(offer, before);
  assert.notEqual(review.conflicts, offer.conflicts);
});

test("shows names and origins as text with separate new servers and conflicts", () => {
  const { offer } = mixedOffer();
  const { main } = renderUpdate(updateOfferSharedServerReviewView(offer));
  const [existing, rest] = main.split("<h2>New servers</h2>");
  const [added, conflicts] = rest.split("<h2>Conflicts</h2>");
  assert.match(existing, /Existing servers/);
  assert.ok(existing.includes(docs.package));
  assert.ok(existing.includes(site.url.replace("&", "&amp;")));
  assert.match(
    existing,
    /<h3>docs<.*?Existing tools<.*?search, read<.*?Added tools<.*?publish</s,
  );
  assert.match(
    existing,
    /<h3>site<.*?Existing tools<.*?read<.*?Added tools<.*?publish, search</s,
  );
  assert.ok(added.includes(archive.package));
  assert.match(added, /archive.*Added tools.*read, publish/s);
  assert.doesNotMatch(existing + added, /remove/);
  assert.match(conflicts, /docs\/remove.*site\/read/s);
  assert.doesNotMatch(main, /<(?:a|form|button|input)\b|@2\.0\.0/);
});

test("a conflicting address alone cannot extend a server or create an offer", () => {
  const incompatible = server(
    { ...site, url: site.url + "/" },
    tool("publish", "4"),
  );
  const skill = {
    kind: "skill",
    name: "review",
    repo: "github.com/example/skills",
    path: "review",
    commit: "b".repeat(40),
  };
  const { entry, belt, offer } = fixture(
    [server(site, tool("read", "1"))],
    [incompatible, skill],
  );
  assert.equal(offerBeltUpdate(entry, belt, [incompatible]), null);
  assert.deepEqual(updateOfferSharedServerReview(offer), {
    status: "ready",
    sharedServers: [],
    newServers: [],
    conflicts: ["site/publish"],
  });
});

test("a later conflict with an accepted gain does not hide the accepted tool", () => {
  const { offer } = fixture(
    [server(docs, tool("read", "1"))],
    [server(docs, tool("publish", "2")), server(docs, tool("publish", "3"))],
  );
  const review = updateOfferSharedServerReview(offer);
  assert.deepEqual(review.sharedServers, [
    { ...docs, existingTools: ["read"], addedTools: ["publish"] },
  ]);
  assert.deepEqual(review.conflicts, ["docs/publish"]);
  assert.deepEqual(offer.items[0].tools[1], tool("publish", "2"));
  const { main } = renderUpdate(updateOfferSharedServerReviewView(offer));
  assert.match(main, /Conflicts.*keeps the first definition.*docs\/publish/s);
});

test("accepts local servers but never guesses groups from an unreadable or mismatched original", () => {
  const local = { server: "local" };
  const { offer, entry } = fixture(
    [server(local, tool("read", "1"))],
    [server(local, tool("write", "2")), server(local, tool("read", "3"))],
    "saved",
  );
  assert.deepEqual(updateOfferSharedServerReview(offer).sharedServers, [
    { ...local, existingTools: ["read"], addedTools: ["write"] },
  ]);
  for (const change of [
    { origin: "imported" },
    { text: "" },
    { version: "2.5.0" },
    { name: "other" },
  ]) {
    const invalid = { ...offer, entry: { ...entry, ...change } };
    assert.deepEqual(updateOfferSharedServerReview(invalid), {
      status: "unavailable",
      sharedServers: [],
      newServers: [],
      conflicts: ["local/read"],
    });
    const { main } = renderUpdate(updateOfferSharedServerReviewView(invalid));
    assert.match(main, /unavailable/i);
    assert.doesNotMatch(main, /write/);
  }
});

function fakeLibrary(original) {
  const entries = new Map([[original.id, structuredClone(original)]]);
  function store(id, text, origin) {
    const { name, version } = parse(text, origin);
    const entry = {
      id,
      text,
      origin,
      name,
      version,
      storedAt: "2027-01-01T12:00:00Z",
    };
    entries.set(id, entry);
    return { status: "stored", entry };
  }
  return {
    entries,
    async get(id) {
      return entries.get(id);
    },
    async put(text, origin) {
      const { name } = parse(text, origin);
      const existing = [...entries.values()].find(
        (e) => e.origin === origin && e.name === name,
      );
      return existing
        ? { status: "exists", entry: existing }
        : store(name, text, origin);
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      if (entries.get(id)?.text !== expectedText) return { status: "changed" };
      return store(id, text, origin);
    },
  };
}

for (const choice of ["update", "save-as-new"]) {
  test(
    choice + " stores the previewed groups and keeps the accepted definitions",
    async () => {
      const { entry, belt, offer } = mixedOffer();
      const library = fakeLibrary(entry);
      const preview = updateOfferSharedServerReview(offer);
      const update = choice === "update";
      const answer = update ? { choice } : { choice, name: "publishing-copy" };
      const result = await answerBeltUpdate({ offer, belt, answer, library });
      assert.equal(result.status, update ? "updated" : "saved");
      const stored = await library.get(result.entry.id);
      assert.deepEqual(stored, result.entry);
      assert.equal(stored.origin, update ? "imported" : "saved");
      const saved = parse(stored.text, stored.origin);
      assert.equal(saved.name, update ? entry.name : answer.name);
      assert.equal(saved.version, update ? "2.5.0" : "1.0.0");
      assert.deepEqual(saved.items, offer.items);
      assert.deepEqual(
        saved.items.map(({ server, tools, ...item }) => ({
          server,
          package: item.package,
          url: item.url,
          names: tools.map((tool) => tool.name),
        })),
        [...preview.sharedServers, ...preview.newServers].map((group) => ({
          server: group.server,
          package: group.package,
          url: group.url,
          names: [...group.existingTools, ...group.addedTools],
        })),
      );
      assert.equal(library.entries.size, update ? 1 : 2);
      if (update) {
        assert.equal(stored.id, entry.id);
      } else {
        assert.notEqual(stored.id, entry.id);
        assert.deepEqual(await library.get(entry.id), entry);
      }
    },
  );
}

test("declining, reusing the original name and submitting a stale update leave the library alone", async () => {
  const { entry, belt, offer } = mixedOffer();
  const library = fakeLibrary(entry);
  const submit = (answer) => answerBeltUpdate({ offer, belt, answer, library });
  assert.equal((await submit({ choice: "not-now" })).status, "not-saved");
  assert.equal(
    (await submit({ choice: "save-as-new", name: entry.name })).status,
    "invalid",
  );
  assert.deepEqual([...library.entries.values()], [entry]);

  const newer = {
    ...entry,
    text: JSON.stringify({ ...belt, description: "Revised" }),
  };
  library.entries.set(entry.id, newer);
  assert.equal((await submit({ choice: "update" })).status, "changed");
  assert.deepEqual([...library.entries.values()], [newer]);
});
