import assert from "node:assert/strict";
import test from "node:test";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  analyzeUpdateForkPinConsequences,
  updateForkPinConsequencesSection,
} from "../packages/picker/src/update-fork-pin-consequences.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const TIME = "2026-12-30T10:00:00.000Z";
const PROJECT_ALPHA = "/projects/alpha";
const PROJECT_BETA = "/projects/beta";

function skill(name, path, commit = COMMIT_A) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function makeOffer(name = "sample-belt", version = "1.2.3") {
  const belt = {
    format_version: 1,
    name,
    version,
    description: "Check a small website before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website"],
    category: "testing-and-quality",
    items: [skill("site-check", "skills/site-check", COMMIT_A)],
  };
  const entry = {
    id: `id-${name}`,
    origin: "imported",
    storedAt: TIME,
    name,
    version,
    text: JSON.stringify(belt, null, 2),
  };
  const offer = offerBeltUpdate(entry, belt, [
    skill("link-check", "skills/link-check", COMMIT_B),
  ]);
  assert.ok(offer, "expected a valid update offer");
  return { offer, entry, belt };
}

function deepSnapshot(value) {
  return JSON.stringify(value);
}

test("multiple agents across global and project scopes", () => {
  const { offer } = makeOffer("sample-belt", "1.2.3");
  const pins = [
    { belt: "sample-belt", agent: "codex", project: PROJECT_BETA },
    { belt: "sample-belt", agent: "claude-code", project: null },
    { belt: "sample-belt", agent: "claude-code", project: PROJECT_ALPHA },
    { belt: "sample-belt", agent: "pi", project: null },
    { belt: "sample-belt", agent: "antigravity", project: PROJECT_ALPHA },
    // Duplicate entry should be deduplicated
    { belt: "sample-belt", agent: "claude-code", project: null },
    // Pin to an unrelated belt should be ignored
    { belt: "other-belt", agent: "codex", project: PROJECT_ALPHA },
  ];
  const offerBefore = deepSnapshot(offer);
  const pinsBefore = deepSnapshot(pins);

  const report = analyzeUpdateForkPinConsequences(offer, pins, {
    proposedName: "sample-belt-copy",
  });

  // Pure: inputs unchanged
  assert.equal(deepSnapshot(offer), offerBefore);
  assert.equal(deepSnapshot(pins), pinsBefore);

  assert.equal(report.readOnly, true);
  assert.equal(report.originalName, "sample-belt");
  assert.equal(report.originalVersion, "1.2.3");
  assert.equal(report.nextVersion, "1.3.0");
  assert.equal(report.isPinned, true);
  assert.equal(report.originalPins.length, 5);

  // Update keeps the original name and raises the version
  assert.equal(report.update.choice, "update");
  assert.equal(report.update.name, "sample-belt");
  assert.equal(report.update.fromVersion, "1.2.3");
  assert.equal(report.update.toVersion, "1.3.0");
  assert.equal(report.update.versionChanges, true);
  assert.deepEqual(report.update.affectedPins, report.originalPins);

  // Save as new leaves original pins on the original name and never inherits
  assert.equal(report.saveAsNew.choice, "save-as-new");
  assert.equal(report.saveAsNew.originalName, "sample-belt");
  assert.equal(report.saveAsNew.originalVersion, "1.2.3");
  assert.equal(report.saveAsNew.proposedName, "sample-belt-copy");
  assert.equal(report.saveAsNew.newVersion, "1.0.0");
  assert.equal(report.saveAsNew.inheritsPins, false);
  assert.equal(report.saveAsNew.nameInUse, false);
  assert.equal(report.saveAsNew.nameMatchesOriginal, false);
  assert.deepEqual(report.saveAsNew.originalPinsRemain, report.originalPins);
  assert.deepEqual(report.saveAsNew.existingProposedNamePins, []);

  // Explicitly states sessions do not reload
  assert.match(report.sessionReloadNote, /do not reload automatically/i);

  // Verify deterministic ordering: agent ascending, global before project
  assert.deepEqual(
    report.originalPins.map((p) => [p.agent, p.project]),
    [
      ["antigravity", PROJECT_ALPHA],
      ["claude-code", null],
      ["claude-code", PROJECT_ALPHA],
      ["codex", PROJECT_BETA],
      ["pi", null],
    ],
  );

  // Verify rendered HTML is read-only and contains key distinctions
  const section = updateForkPinConsequencesSection(offer, pins, {
    proposedName: "sample-belt-copy",
  });
  const html = renderNodes([section]);
  assert.equal(section.tag, "section");
  assert.doesNotMatch(html, /<(form|input|button|select)\b/i);
  assert.match(html, /sample-belt/);
  assert.match(html, /1\.2\.3/);
  assert.match(html, /1\.3\.0/);
  assert.match(html, /sample-belt-copy/);
  assert.match(html, /1\.0\.0/);
  assert.match(html, /antigravity/);
  assert.match(html, /claude-code/);
  assert.match(html, /codex/);
  assert.match(html, /pi/);
  assert.match(html, /Global \(all projects\)/);
  assert.match(html, /\/projects\/alpha/);
  assert.match(html, /\/projects\/beta/);
  assert.match(html, /does not inherit/i);
  assert.match(html, /do not reload automatically/i);
});

test("unpinned original belt explains both choices without fabricating pins", () => {
  const { offer } = makeOffer("fresh-belt", "2.0.1");
  const pins = [{ belt: "unrelated-belt", agent: "codex", project: null }];

  const report = analyzeUpdateForkPinConsequences(offer, pins, {
    proposedName: "fresh-belt-alt",
  });

  assert.equal(report.isPinned, false);
  assert.deepEqual(report.originalPins, []);
  assert.deepEqual(report.update.affectedPins, []);
  assert.deepEqual(report.saveAsNew.originalPinsRemain, []);
  assert.equal(report.saveAsNew.inheritsPins, false);
  assert.match(report.update.summary, /no existing saved pins/i);
  assert.match(report.saveAsNew.summary, /no existing saved pins/i);

  const html = renderNodes([
    updateForkPinConsequencesSection(offer, pins, {
      proposedName: "fresh-belt-alt",
    }),
  ]);
  assert.match(html, /No saved pins currently refer to/);
  assert.match(html, /fresh-belt/);
  assert.match(html, /2\.0\.1/);
  assert.match(html, /2\.1\.0/);
  assert.match(html, /fresh-belt-alt/);
  assert.match(html, /does not inherit/i);
  assert.match(html, /do not reload automatically/i);
});

test("matches library ID pins for the original and an existing proposed name", () => {
  const { offer } = makeOffer("original-name", "1.2.3");
  const savedEntry = { id: "a".repeat(64), name: "shared-name" };
  const importedEntry = { id: "b".repeat(64), name: "shared-name" };
  const pins = [
    { belt: offer.entry.id, agent: "claude-code", project: PROJECT_ALPHA },
    { belt: savedEntry.id, agent: "codex", project: null },
    { belt: importedEntry.id, agent: "pi", project: PROJECT_BETA },
  ];

  const report = analyzeUpdateForkPinConsequences(offer, pins, {
    proposedName: "shared-name",
    existingEntries: [savedEntry, importedEntry],
  });

  assert.equal(report.isPinned, true);
  assert.deepEqual(
    report.originalPins.map(({ agent, project }) => [agent, project]),
    [["claude-code", PROJECT_ALPHA]],
  );
  assert.equal(report.saveAsNew.nameMatchesOriginal, false);
  assert.equal(report.saveAsNew.nameInUse, true);
  assert.deepEqual(
    report.saveAsNew.existingProposedNamePins.map(({ agent, project }) => [
      agent,
      project,
    ]),
    [
      ["codex", null],
      ["pi", PROJECT_BETA],
    ],
  );
});

test("proposed name already in use via existing library names, saved pins, or result", async (t) => {
  const { offer } = makeOffer("docs-belt", "1.0.0");
  const pins = [
    { belt: "docs-belt", agent: "claude-code", project: PROJECT_ALPHA },
    { belt: "team-docs", agent: "codex", project: null },
    { belt: "team-docs", agent: "pi", project: PROJECT_BETA },
  ];

  await t.test("collision with existing library name and pins", () => {
    const report = analyzeUpdateForkPinConsequences(offer, pins, {
      proposedName: "team-docs",
      existingNames: ["docs-belt", "team-docs"],
    });

    assert.equal(report.saveAsNew.nameInUse, true);
    assert.equal(report.saveAsNew.nameMatchesExistingLibrary, true);
    assert.equal(report.saveAsNew.nameMatchesOriginal, false);
    assert.equal(report.saveAsNew.nameTakenByResult, false);
    assert.equal(report.saveAsNew.inheritsPins, false);
    assert.deepEqual(
      report.saveAsNew.originalPinsRemain.map((p) => [p.agent, p.project]),
      [["claude-code", PROJECT_ALPHA]],
    );
    assert.deepEqual(
      report.saveAsNew.existingProposedNamePins.map((p) => [
        p.agent,
        p.project,
      ]),
      [
        ["codex", null],
        ["pi", PROJECT_BETA],
      ],
    );

    const html = renderNodes([
      updateForkPinConsequencesSection(offer, pins, {
        proposedName: "team-docs",
        existingNames: ["docs-belt", "team-docs"],
      }),
    ]);
    assert.match(html, /already in use/i);
    assert.match(html, /team-docs/);
    assert.match(html, /Existing pins already referring to/i);
    assert.match(html, /codex/);
    assert.match(html, /pi/);
    assert.match(html, /\/projects\/beta/);
  });

  await t.test("proposed name matches original belt name", () => {
    const report = analyzeUpdateForkPinConsequences(offer, pins, {
      proposedName: "docs-belt",
    });

    assert.equal(report.saveAsNew.nameInUse, true);
    assert.equal(report.saveAsNew.nameMatchesOriginal, true);
    assert.deepEqual(report.saveAsNew.existingProposedNamePins, []);
    assert.match(report.saveAsNew.summary, /different name/i);
  });

  await t.test("proposed name rejected by BeltUpdateResult name-taken", () => {
    const report = analyzeUpdateForkPinConsequences(offer, pins, {
      proposedName: "team-docs",
      result: { status: "name-taken" },
    });

    assert.equal(report.saveAsNew.nameInUse, true);
    assert.equal(report.saveAsNew.nameTakenByResult, true);
    assert.match(report.resultNote ?? "", /already taken/i);
  });
});

test("uses existing BeltUpdateResult statuses for read-only outcome notes", async (t) => {
  const { offer, entry } = makeOffer("web-check", "1.2.3");
  const pins = [{ belt: "web-check", agent: "claude-code", project: null }];

  await t.test("updated result", () => {
    const updatedEntry = { ...entry, version: "1.3.0" };
    const report = analyzeUpdateForkPinConsequences(offer, pins, {
      result: { status: "updated", entry: updatedEntry },
    });
    assert.match(report.resultNote ?? "", /updated.*web-check.*1\.3\.0/i);
    assert.match(report.resultNote ?? "", /do not reload automatically/i);
  });

  await t.test("saved result", () => {
    const savedEntry = {
      ...entry,
      id: "id-copy",
      name: "web-check-v2",
      version: "1.0.0",
    };
    const report = analyzeUpdateForkPinConsequences(offer, pins, {
      proposedName: "web-check-v2",
      result: { status: "saved", entry: savedEntry },
    });
    assert.match(report.resultNote ?? "", /saved.*web-check-v2.*1\.0\.0/i);
    assert.match(report.resultNote ?? "", /web-check.*1\.2\.3/i);
    assert.match(report.resultNote ?? "", /did not inherit/i);
  });

  await t.test("changed, not-saved, and invalid results", () => {
    const changed = analyzeUpdateForkPinConsequences(offer, pins, {
      result: { status: "changed" },
    });
    assert.match(changed.resultNote ?? "", /original belt changed/i);
    assert.match(changed.resultNote ?? "", /neither.*library.*pins/i);

    const notSaved = analyzeUpdateForkPinConsequences(offer, pins, {
      result: { status: "not-saved" },
    });
    assert.match(notSaved.resultNote ?? "", /nothing was saved/i);

    const invalid = analyzeUpdateForkPinConsequences(offer, pins, {
      result: { status: "invalid", problems: ["Invalid belt name."] },
    });
    assert.match(invalid.resultNote ?? "", /not saved/i);
  });
});

test("escapes special HTML characters in names and project paths", () => {
  const { offer } = makeOffer("safe-belt", "1.0.0");
  const pins = [
    {
      belt: "safe-belt",
      agent: "codex",
      project: '/projects/a&b<"test">',
    },
  ];
  const html = renderNodes([
    updateForkPinConsequencesSection(offer, pins, {
      proposedName: "<script>alert(1)</script>",
    }),
  ]);
  assert.doesNotMatch(html, /<script>/i);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /\/projects\/a&amp;b&lt;&quot;test&quot;&gt;/);
});

test("omitted or blank proposed name renders clearly without false collision", () => {
  const { offer } = makeOffer("solo-belt", "1.0.0");
  const pins = [{ belt: "solo-belt", agent: "pi", project: null }];
  const report = analyzeUpdateForkPinConsequences(offer, pins, {
    proposedName: "   ",
  });
  assert.equal(report.saveAsNew.proposedName, null);
  assert.equal(report.saveAsNew.nameInUse, false);
  assert.equal(report.saveAsNew.nameMatchesOriginal, false);
  assert.deepEqual(report.saveAsNew.existingProposedNamePins, []);
});
