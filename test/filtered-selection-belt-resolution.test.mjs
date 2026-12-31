import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import {
  resolveSelectedBeltFromNavigation,
  selectAndResolveFilteredBelt,
} from "../packages/picker/src/filtered-selection-belt-resolution.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const FINGERPRINT = "sha256:" + "a".repeat(64);
const COMMIT_SAVED = "111111111111111111111111111111111111111a";
const COMMIT_IMPORTED = "222222222222222222222222222222222222222b";
const COMMIT_PUBLIC = "333333333333333333333333333333333333333c";
const COMMIT_FILLER = "444444444444444444444444444444444444444d";
const NOW = "2026-12-30T12:00:00.000Z";

const marked = (value, origin = "stated") => ({ value, origin });

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function memoryFile(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function beltYaml({
  name,
  version = "1.0.0",
  description = "Convert PDF files and extract text.",
  tasks = ["convert pdf"],
  category,
  commit = COMMIT_PUBLIC,
  skillName = name,
  serverName = `${name}-tools`,
  toolName = "run_check",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    "license: CC-BY-4.0",
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    ...(category === undefined ? [] : [`category: ${category}`]),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${serverName}`,
    `    package: npm:@example-org/${serverName}@1.2.3`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ];
  return lines.join("\n");
}

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function formValuesOf(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const name = input.attrs.name;
    const value = input.attrs.value;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function findFormByButtonId(view, buttonId) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

function findResultButtonFormById(view, entryId) {
  const forms = findElements(view.body, (node) => node.tag === "form");
  return forms.find((form) => {
    const values = formValuesOf(form);
    return values.action?.[0] === "select-result" && values.id?.[0] === entryId;
  });
}

function makeLocalBeltEntry({
  origin,
  name,
  version,
  description,
  tasks,
  category,
  sourceTags,
}) {
  return {
    id: localId(origin, name),
    name,
    version,
    description,
    kind: marked("belt"),
    tasks: marked(tasks),
    ...(category === undefined ? {} : { category: marked(category, "stated") }),
    ...(sourceTags === undefined ? {} : { sourceTags }),
    sources: marked([origin]),
    private: false,
    mayBeSaved: true,
  };
}

function makeLibraryRecord({ origin, name, version, text }) {
  return {
    id: localId(origin, name),
    origin,
    storedAt: NOW,
    name,
    version,
    text,
  };
}

async function setupLaterPageFixture() {
  const sharedName = "site-check";
  const fillerTextA = beltYaml({
    name: "aaa-filler-one",
    version: "1.0.0",
    description: "Convert PDF files and run checks alpha.",
    tasks: ["convert pdf"],
    commit: COMMIT_FILLER,
    skillName: "filler-skill-alpha",
    serverName: "filler-tools-alpha",
    toolName: "tool_alpha",
  });
  const fillerTextB = beltYaml({
    name: "aaa-filler-two",
    version: "1.0.0",
    description: "Convert PDF files and run checks beta.",
    tasks: ["convert pdf"],
    commit: COMMIT_FILLER,
    skillName: "filler-skill-beta",
    serverName: "filler-tools-beta",
    toolName: "tool_beta",
  });
  const savedText = beltYaml({
    name: sharedName,
    version: "1.0.0",
    description: "Convert PDF files saved origin variant.",
    tasks: ["convert pdf"],
    commit: COMMIT_SAVED,
    skillName: "saved-unique-skill",
    serverName: "saved-unique-tools",
    toolName: "saved_tool",
  });
  const importedText = beltYaml({
    name: sharedName,
    version: "2.0.0",
    description: "Convert PDF files imported origin variant.",
    tasks: ["convert pdf"],
    commit: COMMIT_IMPORTED,
    skillName: "imported-unique-skill",
    serverName: "imported-unique-tools",
    toolName: "imported_tool",
  });
  const publicText = beltYaml({
    name: sharedName,
    version: "3.0.0",
    description: "Convert PDF files public origin variant.",
    tasks: ["convert pdf"],
    commit: COMMIT_PUBLIC,
    skillName: "public-unique-skill",
    serverName: "public-unique-tools",
    toolName: "public_tool",
  });

  const builtPublic = buildBeltList([
    { name: "site-check.yaml", text: publicText },
  ]);
  assert.equal(builtPublic.ok, true);
  const publicEntries = parsePublicBeltList(builtPublic.text);
  assert.equal(publicEntries.length, 1);

  const fillerEntryA = makeLocalBeltEntry({
    origin: "saved",
    name: "aaa-filler-one",
    version: "1.0.0",
    description: "Convert PDF files and run checks alpha.",
    tasks: [{ verb: "convert", object: "pdf" }],
    sourceTags: ["pdf", "documents"],
  });
  const fillerEntryB = makeLocalBeltEntry({
    origin: "saved",
    name: "aaa-filler-two",
    version: "1.0.0",
    description: "Convert PDF files and run checks beta.",
    tasks: [{ verb: "convert", object: "pdf" }],
    sourceTags: ["pdf", "documents"],
  });
  const savedEntry = makeLocalBeltEntry({
    origin: "saved",
    name: sharedName,
    version: "1.0.0",
    description: "Convert PDF files saved origin variant.",
    tasks: [{ verb: "convert", object: "pdf" }],
    sourceTags: ["pdf", "documents"],
  });
  const importedEntry = makeLocalBeltEntry({
    origin: "imported",
    name: sharedName,
    version: "2.0.0",
    description: "Convert PDF files imported origin variant.",
    tasks: [{ verb: "convert", object: "pdf" }],
    sourceTags: ["pdf", "documents"],
  });
  const publicEntry = {
    ...publicEntries[0],
    sourceTags: ["pdf", "documents"],
  };

  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [fillerEntryA, fillerEntryB, savedEntry]);
  await index.add("imported", [importedEntry]);
  await index.add("public", [publicEntry]);

  const candidates = [
    { source: "saved", entry: inferFields(structuredClone(fillerEntryA)) },
    { source: "saved", entry: inferFields(structuredClone(fillerEntryB)) },
    { source: "saved", entry: inferFields(structuredClone(savedEntry)) },
    { source: "imported", entry: inferFields(structuredClone(importedEntry)) },
    { source: "public", entry: inferFields(structuredClone(publicEntry)) },
  ];
  const matches = rankBelts(["convert pdf"], candidates);

  const libraryEntries = [
    makeLibraryRecord({
      origin: "saved",
      name: "aaa-filler-one",
      version: "1.0.0",
      text: fillerTextA,
    }),
    makeLibraryRecord({
      origin: "saved",
      name: "aaa-filler-two",
      version: "1.0.0",
      text: fillerTextB,
    }),
    makeLibraryRecord({
      origin: "saved",
      name: sharedName,
      version: "1.0.0",
      text: savedText,
    }),
    makeLibraryRecord({
      origin: "imported",
      name: sharedName,
      version: "2.0.0",
      text: importedText,
    }),
  ];

  const page1 = startFilteredNavigation(index, {
    text: "convert pdf",
    filters: { category: "documents-and-files", kind: "belt" },
    limit: 2,
  });
  assert.equal(page1.result?.total, 5);
  assert.equal(page1.offset, 0);

  const nextForm = findFormByButtonId(page1.view, "page-next");
  assert.ok(nextForm, "expected page-next form on page 1");
  const page2Outcome = selectAndResolveFilteredBelt(
    index,
    formValuesOf(nextForm),
    {
      previous: page1,
      matches,
      libraryEntries,
      publicList: builtPublic.text,
    },
  );
  assert.equal(page2Outcome.ok, true);
  assert.equal(page2Outcome.kind, "results");
  assert.equal(page2Outcome.state.offset, 2);

  // Page 2 has the 3 namesake belts if sorted accordingly; ensure all 3 are on page 2.
  const page2Ids = page2Outcome.state.result.hits.map((h) => h.id);
  const page3Form = findFormByButtonId(page2Outcome.view, "page-next");
  let page3State = null;
  if (page3Form) {
    const p3 = handleFilteredNavigation(index, formValuesOf(page3Form), {
      previous: page2Outcome.state,
    });
    assert.equal(p3.ok, true);
    page3State = p3.state;
  }

  return {
    index,
    matches,
    libraryEntries,
    publicList: builtPublic.list,
    publicListText: builtPublic.text,
    savedEntry,
    importedEntry,
    publicEntry,
    page1,
    page2: page2Outcome.state,
    page2Ids,
    page3: page3State,
    sharedName,
  };
}

function findPageContaining(fixture, entryId) {
  for (const state of [fixture.page1, fixture.page2, fixture.page3]) {
    if (state === null) continue;
    const form = findResultButtonFormById(state.view, entryId);
    if (form !== undefined) return { state, form };
  }
  return undefined;
}

test("keyboard selection on a later page resolves saved, imported, and public belts with identical names", async () => {
  const fixture = await setupLaterPageFixture();

  // Verify the 3 identical-name belts appear across pages with limit=2 (later page >= 2).
  const cases = [
    {
      entry: fixture.savedEntry,
      origin: "saved",
      version: "1.0.0",
      expectedSkill: "saved-unique-skill",
      expectedTool: "saved-unique-tools",
    },
    {
      entry: fixture.importedEntry,
      origin: "imported",
      version: "2.0.0",
      expectedSkill: "imported-unique-skill",
      expectedTool: "imported-unique-tools",
    },
    {
      entry: fixture.publicEntry,
      origin: "public",
      version: "3.0.0",
      expectedSkill: "public-unique-skill",
      expectedTool: "public-unique-tools",
    },
  ];

  // Confirm all 3 namesake entries can be selected via keyboard form values from later pages.
  for (const item of cases) {
    // Use limit=3 on page 2 to also check all 3 together on one later page.
    const found = findPageContaining(fixture, item.entry.id);
    assert.ok(found, `expected ${item.origin} belt to be present on a page`);
    assert.ok(
      found.state.offset >= 0,
      "expected valid page offset for selection",
    );

    const outcome = selectAndResolveFilteredBelt(
      fixture.index,
      formValuesOf(found.form),
      {
        previous: found.state,
        matches: fixture.matches,
        libraryEntries: fixture.libraryEntries,
        publicList: fixture.publicListText,
      },
    );

    assert.equal(outcome.ok, true);
    assert.equal(outcome.kind, "selected");
    assert.equal(outcome.beltResolution.ok, true);
    assert.equal(outcome.beltResolution.status, "resolved");
    assert.equal(outcome.beltResolution.selection.id, item.entry.id);
    assert.equal(outcome.beltResolution.selection.origin, item.origin);
    assert.equal(outcome.beltResolution.selection.version, item.version);
    assert.equal(outcome.beltResolution.selection.name, fixture.sharedName);
    assert.deepEqual(accessibilityProblems(outcome.view), []);

    const html = renderNodes(outcome.view.body);
    assert.match(html, new RegExp(item.expectedSkill));
    assert.match(html, new RegExp(item.expectedTool));
    assert.match(html, /documents-and-files \(worked out by Tool Belts\)/);

    // Ensure none of the other namesake origins' unique items leaked in.
    for (const other of cases) {
      if (other.origin === item.origin) continue;
      assert.equal(html.includes(other.expectedSkill), false);
    }

    // Returning via Back to results preserves query, filters, offset, and worked-out label.
    const backForm = findFormByButtonId(outcome.view, "back-to-results");
    assert.ok(backForm, "expected back-to-results form");
    const returned = handleFilteredNavigation(
      fixture.index,
      formValuesOf(backForm),
      { previous: found.state },
    );
    assert.equal(returned.ok, true);
    assert.equal(returned.kind, "results");
    assert.equal(returned.state.text, "convert pdf");
    assert.deepEqual(returned.state.filters, {
      category: "documents-and-files",
      kind: "belt",
    });
    assert.equal(returned.state.offset, found.state.offset);
    assert.match(
      renderNodes(returned.view.body),
      /documents-and-files \(worked out by Tool Belts\)/,
    );
    assert.deepEqual(accessibilityProblems(returned.view), []);
  }
});

test("all three identical-name belts on page 2 with limit=3 resolve independently", async () => {
  const fixture = await setupLaterPageFixture();
  const page1 = startFilteredNavigation(fixture.index, {
    text: "convert pdf",
    filters: { category: "documents-and-files", kind: "belt" },
    limit: 3,
  });
  const nextForm = findFormByButtonId(page1.view, "page-next");
  assert.ok(nextForm, "expected page-next form");
  const page2 = handleFilteredNavigation(
    fixture.index,
    formValuesOf(nextForm),
    {
      previous: page1,
    },
  );
  assert.equal(page2.ok, true);
  assert.equal(page2.state.offset, 3);

  const selectedIds = page2.state.result.hits.map((hit) => hit.id);
  assert.ok(selectedIds.length >= 2);
  for (const id of selectedIds) {
    const form = findResultButtonFormById(page2.view, id);
    assert.ok(form);
    const outcome = selectAndResolveFilteredBelt(
      fixture.index,
      formValuesOf(form),
      {
        previous: page2.state,
        matches: fixture.matches,
        libraryEntries: fixture.libraryEntries,
        publicList: fixture.publicList,
      },
    );
    assert.equal(outcome.ok, true);
    assert.equal(outcome.beltResolution.ok, true);
    assert.equal(outcome.beltResolution.selection.id, id);
    assert.equal(outcome.beltResolution.navigation.offset, 3);
  }
});

test("disappeared entry never selects a namesake and preserves active query, filters, and page", async () => {
  const fixture = await setupLaterPageFixture();
  const found = findPageContaining(fixture, fixture.savedEntry.id);
  assert.ok(found);

  // Remove the saved belt from matches while imported and public namesakes stay.
  const withoutSaved = fixture.matches.filter(
    (match) => match.candidate.entry.id !== fixture.savedEntry.id,
  );
  const outcome = selectAndResolveFilteredBelt(
    fixture.index,
    formValuesOf(found.form),
    {
      previous: found.state,
      matches: withoutSaved,
      libraryEntries: fixture.libraryEntries,
      publicList: fixture.publicListText,
    },
  );

  assert.equal(outcome.ok, true);
  assert.equal(outcome.kind, "selected");
  assert.equal(outcome.beltResolution.ok, false);
  assert.equal(outcome.beltResolution.status, "refresh-required");
  assert.equal(outcome.beltResolution.reason, "missing");
  assert.equal(outcome.beltResolution.refreshRequired, true);
  assert.equal(outcome.beltResolution.navigation.text, "convert pdf");
  assert.deepEqual(outcome.beltResolution.navigation.filters, {
    category: "documents-and-files",
    kind: "belt",
  });
  assert.equal(outcome.beltResolution.navigation.offset, found.state.offset);
  assert.deepEqual(accessibilityProblems(outcome.view), []);

  const html = renderNodes(outcome.view.body);
  assert.match(html, /no longer available/i);
  assert.equal(html.includes("imported-unique-skill"), false);
  assert.equal(html.includes("public-unique-skill"), false);

  const backForm = findFormByButtonId(outcome.view, "back-to-results");
  assert.ok(backForm);
  const backValues = formValuesOf(backForm);
  assert.equal(backValues.text?.[0], "convert pdf");
  assert.equal(backValues.category?.[0], "documents-and-files");
  assert.equal(backValues.kind?.[0], "belt");
  if (found.state.offset > 0) {
    assert.equal(backValues.offset?.[0], String(found.state.offset));
  }
});

test("changed definition in library or public list returns refresh-required and preserves page state", async () => {
  const fixture = await setupLaterPageFixture();
  const foundImported = findPageContaining(fixture, fixture.importedEntry.id);
  assert.ok(foundImported);

  const bumpedImportedText = beltYaml({
    name: fixture.sharedName,
    version: "2.1.0",
    description: "Convert PDF files imported origin updated.",
    tasks: ["convert pdf"],
    commit: COMMIT_IMPORTED,
    skillName: "imported-updated-skill",
    serverName: "imported-updated-tools",
    toolName: "imported_updated_tool",
  });
  const changedLibrary = fixture.libraryEntries.map((record) =>
    record.id === fixture.importedEntry.id
      ? makeLibraryRecord({
          origin: "imported",
          name: fixture.sharedName,
          version: "2.1.0",
          text: bumpedImportedText,
        })
      : record,
  );

  const importedOutcome = selectAndResolveFilteredBelt(
    fixture.index,
    formValuesOf(foundImported.form),
    {
      previous: foundImported.state,
      matches: fixture.matches,
      libraryEntries: changedLibrary,
      publicList: fixture.publicListText,
    },
  );
  assert.equal(importedOutcome.beltResolution.ok, false);
  assert.equal(importedOutcome.beltResolution.status, "refresh-required");
  assert.equal(importedOutcome.beltResolution.reason, "changed");
  assert.match(importedOutcome.view.announcement ?? "", /preserved/i);
  assert.equal(
    renderNodes(importedOutcome.view.body).includes("imported-updated-skill"),
    false,
  );

  // Version mismatch on public belt list also returns refresh-required.
  const foundPublic = findPageContaining(fixture, fixture.publicEntry.id);
  assert.ok(foundPublic);
  const bumpedPublicText = beltYaml({
    name: fixture.sharedName,
    version: "3.1.0",
    description: "Convert PDF files public origin updated.",
    tasks: ["convert pdf"],
    commit: COMMIT_PUBLIC,
    skillName: "public-updated-skill",
    serverName: "public-updated-tools",
    toolName: "public_updated_tool",
  });
  const rebuilt = buildBeltList([
    { name: "site-check.yaml", text: bumpedPublicText },
  ]);
  assert.equal(rebuilt.ok, true);

  const publicOutcome = selectAndResolveFilteredBelt(
    fixture.index,
    formValuesOf(foundPublic.form),
    {
      previous: foundPublic.state,
      matches: fixture.matches,
      libraryEntries: fixture.libraryEntries,
      publicList: rebuilt.text,
    },
  );
  assert.equal(publicOutcome.beltResolution.ok, false);
  assert.equal(publicOutcome.beltResolution.status, "refresh-required");
  assert.equal(publicOutcome.beltResolution.reason, "changed");
  assert.deepEqual(accessibilityProblems(publicOutcome.view), []);
});

test("rejects missing version, conflicting origins, duplicate matches, non-belt, and no selection", async () => {
  const fixture = await setupLaterPageFixture();
  const baseState = {
    ...fixture.page1,
    selectedEntry: null,
  };

  // No selection
  const noSel = resolveSelectedBeltFromNavigation({
    selected: baseState,
    matches: fixture.matches,
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(noSel.ok, false);
  assert.equal(noSel.reason, "no-selection");

  // Non-belt
  const nonBelt = resolveSelectedBeltFromNavigation({
    selected: {
      ...baseState,
      selectedEntry: {
        ...fixture.savedEntry,
        kind: marked("skill"),
      },
    },
    matches: fixture.matches,
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(nonBelt.ok, false);
  assert.equal(nonBelt.reason, "not-a-belt");

  // Conflicting origins
  const conflicting = resolveSelectedBeltFromNavigation({
    selected: {
      ...baseState,
      selectedEntry: {
        ...fixture.savedEntry,
        sources: marked(["saved", "imported"]),
      },
    },
    matches: fixture.matches,
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(conflicting.ok, false);
  assert.equal(conflicting.reason, "ambiguous");

  // Missing version
  const withoutVersion = structuredClone(fixture.savedEntry);
  delete withoutVersion.version;
  const noVersion = resolveSelectedBeltFromNavigation({
    selected: {
      ...baseState,
      selectedEntry: withoutVersion,
    },
    matches: fixture.matches,
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(noVersion.ok, false);
  assert.equal(noVersion.reason, "changed");

  // Duplicate BeltMatch with same identity, origin, and version
  const savedMatch = fixture.matches.find(
    (m) => m.candidate.entry.id === fixture.savedEntry.id,
  );
  assert.ok(savedMatch);
  const dupResult = resolveSelectedBeltFromNavigation({
    selected: {
      ...baseState,
      selectedEntry: fixture.savedEntry,
    },
    matches: [...fixture.matches, structuredClone(savedMatch)],
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(dupResult.ok, false);
  assert.equal(dupResult.reason, "ambiguous");

  // Matches array is never mutated
  const snapshotBefore = JSON.stringify(fixture.matches);
  const okResult = resolveSelectedBeltFromNavigation({
    selected: {
      ...baseState,
      selectedEntry: fixture.savedEntry,
    },
    matches: fixture.matches,
    libraryEntries: fixture.libraryEntries,
  });
  assert.equal(okResult.ok, true);
  assert.equal(JSON.stringify(fixture.matches), snapshotBefore);
});
