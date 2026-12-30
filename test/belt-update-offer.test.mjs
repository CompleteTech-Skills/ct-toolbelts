import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;

const skill = (name, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const toolServer = (
  server = "site-tools",
  tools = [{ name: "check_links", fingerprint: FP_1 }],
  pkg = "npm:@example-org/site-tools@1.2.3",
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const baseBelt = (overrides = {}) => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website", "review links"],
  category: "testing-and-quality",
  items: [skill("site-check", "skills/site-check", COMMIT_A), toolServer()],
  ...overrides,
});

async function sandbox(t) {
  const dir = await mkdtemp(join(tmpdir(), "belt-update-offer-"));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, 5 + tick++)),
  });
  return { root, library };
}

test("update raises version and keeps name, metadata fields, and origin", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const initialText = JSON.stringify(belt, null, 2);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const added = [skill("link-audit", "skills/link-audit", COMMIT_B)];
  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  assert.equal(offer.nextVersion, "1.3.0");
  assert.deepEqual(offer.gained, ["link-audit"]);
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "updated");
  assert.equal(result.entry.id, stored.entry.id);
  assert.equal(result.entry.origin, "imported");
  assert.equal(result.entry.name, "sample-belt");
  assert.equal(result.entry.version, "1.3.0");

  const reread = await library.get(stored.entry.id);
  assert.ok(reread);
  assert.equal(reread.text, result.entry.text);
  const parsed = JSON.parse(reread.text);
  assert.equal(parsed.format_version, 1);
  assert.equal(parsed.name, "sample-belt");
  assert.equal(parsed.version, "1.3.0");
  assert.equal(parsed.description, belt.description);
  assert.equal(parsed.license, belt.license);
  assert.deepEqual(parsed.tasks, belt.tasks);
  assert.equal(parsed.category, belt.category);
  assert.equal(parsed.items.length, 3);
  assert.equal(reread.text, JSON.stringify(parsed, null, 2));
});

test("save as new leaves original text identical and stores version 1.0.0 as saved", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const initialText = JSON.stringify(belt, null, 2);
  const stored = await library.put(initialText, "imported");
  assert.equal(stored.status, "stored");

  const added = [skill("link-audit", "skills/link-audit", COMMIT_B)];
  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "sample-belt-v2" },
    library,
  });
  assert.equal(result.status, "saved");
  assert.equal(result.entry.name, "sample-belt-v2");
  assert.equal(result.entry.version, "1.0.0");
  assert.equal(result.entry.origin, "saved");
  assert.notEqual(result.entry.id, stored.entry.id);

  const original = await library.get(stored.entry.id);
  assert.ok(original);
  assert.equal(original.text, initialText);
  assert.equal(original.origin, "imported");
  assert.equal(original.version, "1.2.3");

  const savedDoc = JSON.parse(result.entry.text);
  assert.equal(savedDoc.name, "sample-belt-v2");
  assert.equal(savedDoc.version, "1.0.0");
  assert.equal(savedDoc.description, belt.description);
  assert.equal(savedDoc.license, belt.license);
  assert.deepEqual(savedDoc.tasks, belt.tasks);
  assert.equal(savedDoc.category, belt.category);
  assert.equal(savedDoc.items.length, 3);
});

test("nothing gained returns null, including empty or conflict-only additions", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  assert.equal(offerBeltUpdate(stored.entry, belt, []), null);
  assert.equal(
    offerBeltUpdate(stored.entry, belt, [
      skill("site-check", "skills/site-check", COMMIT_A),
    ]),
    null,
  );
  assert.equal(
    offerBeltUpdate(stored.entry, belt, [
      skill("site-check", "skills/site-check", COMMIT_C),
    ]),
    null,
  );
});

test("conflicts keep the belt's own version while reporting gained items", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const added = [
    skill("site-check", "skills/site-check", COMMIT_C),
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ];
  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["new-skill"]);
  assert.deepEqual(offer.conflicts, ["site-check"]);
  const kept = offer.items.find(
    (item) => item.kind === "skill" && item.name === "site-check",
  );
  assert.equal(kept?.commit, COMMIT_A);
});

test("nextVersion drops prerelease/build and uses BigInt for minor bump", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt({ version: "2.9007199254740991.5-alpha.1+build.42" });
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);
  assert.equal(offer.nextVersion, "2.9007199254740992.0");
});

test("changed meanwhile (modified or deleted) returns changed and writes nothing", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);

  const modifiedBelt = { ...belt, description: "Changed elsewhere." };
  const modifiedText = JSON.stringify(modifiedBelt, null, 2);
  const replaced = await library.put(modifiedText, "saved", { replace: true });
  assert.equal(replaced.status, "stored");

  const changedResult = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.deepEqual(changedResult, { status: "changed" });
  assert.equal((await library.get(stored.entry.id))?.text, modifiedText);

  const deletedLibrary = {
    get: async () => undefined,
    put: async () => {
      throw new Error("put must not be called");
    },
    replaceIfUnchanged: async () => ({ status: "changed" }),
  };
  const missingResult = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library: deletedLibrary,
  });
  assert.deepEqual(missingResult, { status: "changed" });
});

test("a removed library folder makes an accepted update return changed", async (t) => {
  const { library, root } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");
  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);

  await rm(root, { recursive: true, force: true });
  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });

  assert.deepEqual(result, { status: "changed" });
});

test("mismatched belt name cannot redirect an update to another entry", async (t) => {
  const { library } = await sandbox(t);
  const beltA = baseBelt({ name: "belt-a" });
  const beltB = baseBelt({ name: "belt-b" });
  const storedA = await library.put(JSON.stringify(beltA, null, 2), "saved");
  const storedB = await library.put(JSON.stringify(beltB, null, 2), "saved");
  assert.equal(storedA.status, "stored");
  assert.equal(storedB.status, "stored");
  const offer = offerBeltUpdate(storedA.entry, beltA, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);

  const result = await answerBeltUpdate({
    offer,
    belt: beltB,
    answer: { choice: "update" },
    library,
  });
  assert.deepEqual(result, { status: "changed" });
  assert.equal((await library.get(storedA.entry.id))?.text, storedA.entry.text);
  assert.equal((await library.get(storedB.entry.id))?.text, storedB.entry.text);
});

test("concurrent child processes allow only one replacement", async (t) => {
  const { library, root } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");
  const offers = ["link-audit", "image-audit"].map((name) =>
    offerBeltUpdate(stored.entry, belt, [
      skill(name, `skills/${name}`, COMMIT_B),
    ]),
  );
  assert.ok(offers.every(Boolean));
  const script = `
    import { openBeltLibrary } from "./packages/core/src/belt-library.ts";
    import { readBelt } from "./packages/core/src/belt-reader.ts";
    import { answerBeltUpdate } from "./packages/core/src/belt-update-offer.ts";
    const belt = ${JSON.stringify(belt)};
    const library = openBeltLibrary({ root: process.env.LIBRARY_ROOT, read: (text, origin) => readBelt(text, origin === "imported" ? "portable" : "local"), now: () => new Date("2026-01-02T03:04:06.000Z") });
    const offer = JSON.parse(process.env.OFFER);
    const result = await answerBeltUpdate({ offer, belt, answer: { choice: "update" }, library });
    process.stdout.write(result.status);
  `;
  const run = (offer) =>
    new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--experimental-strip-types", "--input-type=module", "-e", script],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            LIBRARY_ROOT: root,
            OFFER: JSON.stringify(offer),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.setEncoding("utf8").on("data", (chunk) => {
        stderr += chunk;
      });
      child.on("error", reject);
      child.on("close", (code) =>
        code === 0 ? resolve(stdout) : reject(new Error(stderr)),
      );
    });
  const results = await Promise.all(offers.map(run));
  assert.deepEqual(results.sort(), ["changed", "updated"]);
  const current = await library.get(stored.entry.id);
  assert.ok(current);
  const itemNames = JSON.parse(current.text).items.map((item) => item.name);
  assert.equal(itemNames.length, 3);
  assert.equal(
    itemNames.includes("link-audit") !== itemNames.includes("image-audit"),
    true,
  );
});

test("name taken and invalid names on save-as-new do not overwrite", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const existingOther = baseBelt({ name: "existing-belt", version: "1.0.0" });
  const existingText = JSON.stringify(existingOther, null, 2);
  const otherStored = await library.put(existingText, "saved");
  assert.equal(otherStored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);

  const taken = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "existing-belt" },
    library,
  });
  assert.deepEqual(taken, { status: "name-taken" });
  assert.equal((await library.get(otherStored.entry.id))?.text, existingText);

  for (const badName of [
    "",
    "-bad",
    "has space",
    "a".repeat(65),
    "sample-belt",
    123,
  ]) {
    const invalid = await answerBeltUpdate({
      offer,
      belt,
      answer: { choice: "save-as-new", name: badName },
      library,
    });
    assert.equal(invalid.status, "invalid");
  }
});

test("unknown answer and not-now return not-saved and call no put", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const offer = offerBeltUpdate(stored.entry, belt, [
    skill("new-skill", "skills/new-skill", COMMIT_B),
  ]);
  assert.ok(offer);

  let putCalls = 0;
  let getCalls = 0;
  const spyLibrary = {
    get: async (id) => {
      getCalls++;
      return library.get(id);
    },
    put: async (...args) => {
      putCalls++;
      return library.put(...args);
    },
  };

  for (const answer of [
    { choice: "not-now" },
    { choice: "delete-all" },
    {},
    null,
    undefined,
    "update",
    ["update"],
  ]) {
    const result = await answerBeltUpdate({
      offer,
      belt,
      answer,
      library: spyLibrary,
    });
    assert.deepEqual(result, { status: "not-saved" });
  }
  assert.equal(putCalls, 0);
  assert.equal(getCalls, 0);
});

test("tool added to an existing server entry merges into that server", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const added = [
    toolServer("site-tools", [
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_images", fingerprint: FP_2 },
    ]),
    toolServer("site-tools", [{ name: "check_links", fingerprint: FP_3 }]),
  ];

  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  assert.deepEqual(offer.gained, ["site-tools/check_images"]);
  assert.deepEqual(offer.conflicts, ["site-tools/check_links"]);

  const servers = offer.items.filter((item) => item.kind === "tool");
  assert.equal(servers.length, 1);
  assert.deepEqual(servers[0].tools, [
    { name: "check_links", fingerprint: FP_1 },
    { name: "check_images", fingerprint: FP_2 },
  ]);

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "updated");
  const parsed = JSON.parse(result.entry.text);
  assert.equal(parsed.items.filter((item) => item.kind === "tool").length, 1);
  assert.equal(
    parsed.items.find((item) => item.kind === "tool").tools.length,
    2,
  );
});

test("offerBeltUpdate and answerBeltUpdate never mutate their inputs", async (t) => {
  const { library } = await sandbox(t);
  const belt = baseBelt();
  const added = [skill("new-skill", "skills/new-skill", COMMIT_B)];
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");

  const beltSnapshot = structuredClone(belt);
  const addedSnapshot = structuredClone(added);
  const entrySnapshot = structuredClone(stored.entry);

  const offer = offerBeltUpdate(stored.entry, belt, added);
  assert.ok(offer);
  const offerSnapshot = structuredClone(offer);

  await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });

  assert.deepEqual(belt, beltSnapshot);
  assert.deepEqual(added, addedSnapshot);
  assert.deepEqual(stored.entry, entrySnapshot);
  assert.deepEqual(offer, offerSnapshot);
});
