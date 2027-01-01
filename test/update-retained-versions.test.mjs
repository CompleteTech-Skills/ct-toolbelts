import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT_KEPT = "1".repeat(40);
const COMMIT_CONFLICT = "2".repeat(40);
const COMMIT_ADDED = "3".repeat(40);
const COMMIT_OTHER = "4".repeat(40);
const FP_KEPT = `sha256:${"a".repeat(64)}`;
const FP_CONFLICT = `sha256:${"b".repeat(64)}`;
const FP_ADDED = `sha256:${"c".repeat(64)}`;
const FIXED_NOW = new Date("2026-12-30T12:00:00.000Z");

function skill(
  name,
  path,
  commit = COMMIT_KEPT,
  repo = "github.com/example-org/sample-skills",
) {
  return {
    kind: "skill",
    name,
    repo,
    path,
    commit,
  };
}

function toolServer(server, tools, pkg = "npm:@example-org/site-tools@1.2.3") {
  return {
    kind: "tool",
    server,
    package: pkg,
    tools,
  };
}

function baseBelt(overrides = {}) {
  return {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [
      skill("site-check", "skills/site-check", COMMIT_KEPT),
      toolServer("site-tools", [{ name: "check_links", fingerprint: FP_KEPT }]),
    ],
    ...overrides,
  };
}

async function createTempLibrary(t, belt = baseBelt(), origin = "imported") {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-update-retained-")),
  );
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const library = openBeltLibrary({
    root: dir,
    read: (text, itemOrigin) =>
      readBelt(text, itemOrigin === "imported" ? "portable" : "local"),
    now: () => FIXED_NOW,
  });
  const stored = await library.put(JSON.stringify(belt, null, 2), origin);
  assert.equal(stored.status, "stored");
  return { dir, library, entry: stored.entry, belt };
}

function extractConflictsSection(html) {
  const match = /<h3>Conflicts<\/h3>[\s\S]*?<\/section>/.exec(html);
  assert.ok(match, "Expected Conflicts section in rendered HTML");
  return match[0];
}

function extractAddedItemsSection(html) {
  const match = /<h3>Added items<\/h3>[\s\S]*?<\/section>/.exec(html);
  assert.ok(match, "Expected Added items section in rendered HTML");
  return match[0];
}

test("update-belt-screen shows retained versions for skill and tool conflicts alongside additions", async (t) => {
  await t.test(
    "renders retained skill repo/path/commit and tool server/fingerprint and matches stored belt after update",
    async (t) => {
      const { library, entry, belt } = await createTempLibrary(t);
      const added = [
        skill("site-check", "skills/site-check", COMMIT_CONFLICT),
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_CONFLICT },
          { name: "check_headers", fingerprint: FP_ADDED },
        ]),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ];

      const offer = offerBeltUpdate(entry, belt, added);
      assert.ok(offer);
      assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);
      assert.equal(offer.nextVersion, "1.3.0");
      assert.deepEqual(offer.gained, [
        "site-tools/check_headers",
        "link-audit",
      ]);
      assert.deepEqual(offer.conflicts, [
        "site-check",
        "site-tools/check_links",
      ]);

      const html = renderPage(updateBeltView(offer));
      const conflictsHtml = extractConflictsSection(html);
      const addedItemsHtml = extractAddedItemsSection(html);

      assert.match(conflictsHtml, /site-check/);
      assert.match(conflictsHtml, /github\.com\/example-org\/sample-skills/);
      assert.match(conflictsHtml, /skills\/site-check/);
      assert.match(conflictsHtml, new RegExp(COMMIT_KEPT));
      assert.doesNotMatch(conflictsHtml, new RegExp(COMMIT_CONFLICT));

      assert.match(conflictsHtml, /site-tools\/check_links/);
      assert.match(conflictsHtml, /site-tools/);
      assert.match(conflictsHtml, new RegExp(FP_KEPT));
      assert.doesNotMatch(conflictsHtml, new RegExp(FP_CONFLICT));

      assert.match(addedItemsHtml, /link-audit/);
      assert.match(addedItemsHtml, /site-tools/);
      assert.match(addedItemsHtml, /check_headers/);
      assert.match(addedItemsHtml, new RegExp(FP_ADDED));
      assert.match(html, /1\.2\.3/);
      assert.match(html, /1\.3\.0/);

      const submitted = await submitUpdateBelt(
        offer,
        belt,
        { action: [UPDATE_BELT_ACTION], choice: ["update"] },
        library,
      );
      assert.equal(submitted.result.status, "updated");

      const updated = await library.get(entry.id);
      assert.ok(updated);
      assert.equal(updated.name, "sample-belt");
      assert.equal(updated.version, "1.3.0");

      const parsed = readBelt(updated.text, "portable");
      assert.equal(parsed.ok, true);

      const keptSkill = parsed.belt.items.find(
        (item) => item.kind === "skill" && item.name === "site-check",
      );
      assert.ok(keptSkill);
      assert.equal(keptSkill.repo, "github.com/example-org/sample-skills");
      assert.equal(keptSkill.path, "skills/site-check");
      assert.equal(keptSkill.commit, COMMIT_KEPT);
      assert.match(conflictsHtml, new RegExp(keptSkill.repo));
      assert.match(conflictsHtml, new RegExp(keptSkill.path));
      assert.match(conflictsHtml, new RegExp(keptSkill.commit));

      const keptServer = parsed.belt.items.find(
        (item) => item.kind === "tool" && item.server === "site-tools",
      );
      assert.ok(keptServer);
      const keptTool = keptServer.tools.find(
        (tool) => tool.name === "check_links",
      );
      assert.ok(keptTool);
      assert.equal(keptTool.fingerprint, FP_KEPT);
      assert.match(conflictsHtml, new RegExp(keptServer.server));
      assert.match(conflictsHtml, new RegExp(keptTool.fingerprint));

      const addedSkill = parsed.belt.items.find(
        (item) => item.kind === "skill" && item.name === "link-audit",
      );
      assert.ok(addedSkill);
      assert.equal(addedSkill.commit, COMMIT_ADDED);

      const addedTool = keptServer.tools.find(
        (tool) => tool.name === "check_headers",
      );
      assert.ok(addedTool);
      assert.equal(addedTool.fingerprint, FP_ADDED);
    },
  );

  await t.test(
    "save-as-new leaves original unchanged and stored new belt matches rendered retained details",
    async (t) => {
      const { library, entry, belt } = await createTempLibrary(t);
      const originalText = entry.text;
      const added = [
        skill("site-check", "skills/site-check", COMMIT_CONFLICT),
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_CONFLICT },
        ]),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ];

      const offer = offerBeltUpdate(entry, belt, added);
      assert.ok(offer);
      const conflictsHtml = extractConflictsSection(
        renderPage(updateBeltView(offer)),
      );

      const submitted = await submitUpdateBelt(
        offer,
        belt,
        {
          action: [UPDATE_BELT_ACTION],
          choice: ["save-as-new"],
          name: ["sample-belt-copy"],
        },
        library,
      );
      assert.equal(submitted.result.status, "saved");

      const original = await library.get(entry.id);
      assert.ok(original);
      assert.equal(original.text, originalText);
      assert.equal(original.version, "1.2.3");
      assert.equal(original.name, "sample-belt");

      const saved = await library.get(submitted.result.entry.id);
      assert.ok(saved);
      assert.equal(saved.name, "sample-belt-copy");
      assert.equal(saved.version, "1.0.0");
      assert.equal(saved.origin, "saved");

      const parsed = readBelt(saved.text, "local");
      assert.equal(parsed.ok, true);

      const keptSkill = parsed.belt.items.find(
        (item) => item.kind === "skill" && item.name === "site-check",
      );
      assert.ok(keptSkill);
      assert.equal(keptSkill.commit, COMMIT_KEPT);
      assert.match(conflictsHtml, new RegExp(keptSkill.repo));
      assert.match(conflictsHtml, new RegExp(keptSkill.path));
      assert.match(conflictsHtml, new RegExp(keptSkill.commit));

      const keptServer = parsed.belt.items.find(
        (item) => item.kind === "tool" && item.server === "site-tools",
      );
      assert.ok(keptServer);
      const keptTool = keptServer.tools.find(
        (tool) => tool.name === "check_links",
      );
      assert.ok(keptTool);
      assert.equal(keptTool.fingerprint, FP_KEPT);
      assert.match(conflictsHtml, new RegExp(keptServer.server));
      assert.match(conflictsHtml, new RegExp(keptTool.fingerprint));

      assert.ok(
        parsed.belt.items.some(
          (item) => item.kind === "skill" && item.name === "link-audit",
        ),
      );
    },
  );

  await t.test(
    "dismissal writes nothing to the temporary library",
    async (t) => {
      const { dir, library, entry, belt } = await createTempLibrary(t);
      const originalFiles = (await readdir(dir)).sort();
      const originalText = entry.text;

      const offer = offerBeltUpdate(entry, belt, [
        skill("site-check", "skills/site-check", COMMIT_CONFLICT),
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_CONFLICT },
        ]),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ]);
      assert.ok(offer);

      const submitted = await submitUpdateBelt(
        offer,
        belt,
        {
          action: [UPDATE_BELT_ACTION],
          choice: ["not-now"],
          name: ["ignored-name"],
        },
        library,
      );
      assert.equal(submitted.result.status, "not-saved");
      assert.deepEqual((await readdir(dir)).sort(), originalFiles);
      assert.equal((await library.get(entry.id))?.text, originalText);
    },
  );

  await t.test(
    "keeps ambiguous skill conflict labels explicit without guessing a record",
    async (t) => {
      const belt = baseBelt({
        items: [
          skill(
            "shared-check",
            "skills/shared-check",
            COMMIT_KEPT,
            "github.com/example-org/repo-one",
          ),
          skill(
            "shared-check",
            "skills/shared-check",
            COMMIT_OTHER,
            "github.com/example-org/repo-two",
          ),
        ],
      });
      const { entry } = await createTempLibrary(t, belt);
      const offer = offerBeltUpdate(entry, belt, [
        skill(
          "shared-check",
          "skills/shared-check",
          COMMIT_CONFLICT,
          "github.com/example-org/repo-two",
        ),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ]);
      assert.ok(offer);
      assert.deepEqual(offer.conflicts, ["shared-check"]);

      const conflictsHtml = extractConflictsSection(
        renderPage(updateBeltView(offer)),
      );
      assert.match(conflictsHtml, /shared-check/);
      assert.match(conflictsHtml, /ambiguous/i);
      assert.match(conflictsHtml, /2 matching retained items/);
      assert.doesNotMatch(conflictsHtml, new RegExp(COMMIT_KEPT));
      assert.doesNotMatch(conflictsHtml, new RegExp(COMMIT_OTHER));
      assert.doesNotMatch(conflictsHtml, new RegExp(COMMIT_CONFLICT));
    },
  );

  await t.test(
    "keeps cross-kind ambiguous conflict labels explicit without guessing",
    async (t) => {
      const belt = baseBelt({
        items: [
          skill("site-tools", "skills/site-tools", COMMIT_KEPT),
          toolServer("site-tools", [
            { name: "check_links", fingerprint: FP_KEPT },
          ]),
        ],
      });
      const { entry } = await createTempLibrary(t, belt);
      const offer = offerBeltUpdate(entry, belt, [
        skill("site-tools", "skills/site-tools", COMMIT_CONFLICT),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ]);
      assert.ok(offer);
      assert.deepEqual(offer.conflicts, ["site-tools"]);

      const conflictsHtml = extractConflictsSection(
        renderPage(updateBeltView(offer)),
      );
      assert.match(conflictsHtml, /site-tools/);
      assert.match(conflictsHtml, /ambiguous/i);
      assert.match(conflictsHtml, /2 matching retained items/);
      assert.doesNotMatch(conflictsHtml, new RegExp(COMMIT_KEPT));
    },
  );

  await t.test(
    "handles tool server origin conflict with no tool list and unmatched conflict labels explicitly",
    async (t) => {
      const { entry, belt } = await createTempLibrary(t);
      const offer = offerBeltUpdate(entry, belt, [
        toolServer("site-tools", [], "npm:@example-org/site-tools@2.0.0"),
        toolServer(
          "site-tools",
          [{ name: "missing_tool", fingerprint: FP_CONFLICT }],
          "npm:@example-org/site-tools@2.0.0",
        ),
        skill("link-audit", "skills/link-audit", COMMIT_ADDED),
      ]);
      assert.ok(offer);
      assert.deepEqual(offer.conflicts, [
        "site-tools",
        "site-tools/missing_tool",
      ]);

      const conflictsHtml = extractConflictsSection(
        renderPage(updateBeltView(offer)),
      );
      assert.match(
        conflictsHtml,
        /site-tools.*retained tool server.*no single tool specified/s,
      );
      assert.match(
        conflictsHtml,
        /site-tools\/missing_tool.*retained item details unavailable/s,
      );
    },
  );
});
