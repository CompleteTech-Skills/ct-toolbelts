import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["https://example.test"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(overrides.description === undefined
      ? {}
      : { description: overrides.description }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
  };
}

test("distinguishes colliding raw ID and printed JSON reference in the same snapshot", async () => {
  const index = await openLocalIndex(memoryFile());
  const firstId = "skill:alpha";
  const secondId = JSON.stringify(firstId); // '"skill:alpha"'
  const printedFirst = JSON.stringify(firstId);
  const printedSecond = JSON.stringify(secondId);

  await index.add("saved", [
    makeEntry({
      id: firstId,
      name: "Alpha First",
      description: "FIRST_ENTRY_DETAIL_MARKER",
    }),
    makeEntry({
      id: secondId,
      name: "Alpha Second",
      description: "SECOND_ENTRY_DETAIL_MARKER",
    }),
  ]);

  const session = startAgentQuery(index, { text: "alpha", limit: 5 });

  // Programmatic refs remain raw IDs.
  assert.deepEqual(
    [...session.firstPage.refs].sort(),
    [firstId, secondId].sort(),
  );

  // Both printed references appear verbatim in compact output.
  assert.ok(session.firstPage.text.includes(`- ${printedFirst} | Alpha First`));
  assert.ok(
    session.firstPage.text.includes(`- ${printedSecond} | Alpha Second`),
  );

  // Explicit "printed" lookups always return their own entry.
  const firstFromPrinted = session.details(printedFirst, "printed");
  assert.match(firstFromPrinted, /^Name: Alpha First$/m);
  assert.ok(firstFromPrinted.includes("FIRST_ENTRY_DETAIL_MARKER"));
  assert.ok(!firstFromPrinted.includes("SECOND_ENTRY_DETAIL_MARKER"));

  const secondFromPrinted = session.details(printedSecond, "printed");
  assert.match(secondFromPrinted, /^Name: Alpha Second$/m);
  assert.ok(secondFromPrinted.includes("SECOND_ENTRY_DETAIL_MARKER"));
  assert.ok(!secondFromPrinted.includes("FIRST_ENTRY_DETAIL_MARKER"));

  // Explicit "raw" lookups always return their own entry.
  const firstFromRaw = session.details(firstId, "raw");
  assert.match(firstFromRaw, /^Name: Alpha First$/m);
  assert.ok(firstFromRaw.includes("FIRST_ENTRY_DETAIL_MARKER"));

  const secondFromRaw = session.details(secondId, "raw");
  assert.match(secondFromRaw, /^Name: Alpha Second$/m);
  assert.ok(secondFromRaw.includes("SECOND_ENTRY_DETAIL_MARKER"));

  // Unambiguous unqualified calls continue to work.
  assert.match(session.details(firstId), /^Name: Alpha First$/m);
  assert.match(session.details(printedSecond), /^Name: Alpha Second$/m);

  // Ambiguous unqualified call refuses to guess between raw ID and printed ref.
  const ambiguous = session.details(secondId);
  assert.match(ambiguous, /^Ambiguous reference: /);
  assert.match(ambiguous, /raw/);
  assert.match(ambiguous, /printed/);
  assert.ok(!ambiguous.includes("FIRST_ENTRY_DETAIL_MARKER"));
  assert.ok(!ambiguous.includes("SECOND_ENTRY_DETAIL_MARKER"));

  // Invalid reference kind is rejected without mutating session state.
  assert.throws(() => session.details(firstId, "unknown"), TypeError);
  assert.equal(session.firstPage.count, 2);
});

test("round-trips escaped text in both printed and raw modes", async () => {
  const index = await openLocalIndex(memoryFile());
  const escapedId = 'skill:"quote"\nline\\slash\t\u0007';
  const printed = JSON.stringify(escapedId);

  await index.add("saved", [
    makeEntry({
      id: escapedId,
      name: "Escaped Tool",
      description: "ESCAPED_ENTRY_MARKER",
    }),
  ]);

  const session = startAgentQuery(index, { text: "escaped" });
  assert.deepEqual(session.firstPage.refs, [escapedId]);
  assert.ok(session.firstPage.text.includes(`- ${printed} | Escaped Tool`));

  const fromPrinted = session.details(printed, "printed");
  assert.ok(fromPrinted.includes(`Ref: ${printed}\n`));
  assert.ok(fromPrinted.includes("ESCAPED_ENTRY_MARKER"));

  const fromRaw = session.details(escapedId, "raw");
  assert.ok(fromRaw.includes(`Ref: ${printed}\n`));
  assert.ok(fromRaw.includes("ESCAPED_ENTRY_MARKER"));

  // Unambiguous unqualified calls work for both forms.
  assert.ok(session.details(printed).includes("ESCAPED_ENTRY_MARKER"));
  assert.ok(session.details(escapedId).includes("ESCAPED_ENTRY_MARKER"));
});

test("resolves colliding hidden results without changing notices", async () => {
  const index = await openLocalIndex(memoryFile());
  const firstId = "belt:hidden-a";
  const secondId = JSON.stringify(firstId);
  const printedFirst = JSON.stringify(firstId);
  const printedSecond = JSON.stringify(secondId);

  await index.add("saved", [
    makeEntry({
      id: firstId,
      name: "Hidden First",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      description: "PDF hidden first HIDDEN_FIRST_MARKER",
    }),
    makeEntry({
      id: secondId,
      name: "Hidden Second",
      kind: marked("belt"),
      category: marked("documents-and-files"),
      description: "PDF hidden second HIDDEN_SECOND_MARKER",
    }),
  ]);

  const session = startAgentQuery(index, {
    text: "pdf hidden",
    filters: { category: "security" },
  });

  assert.equal(session.firstPage.total, 0);
  assert.equal(session.firstPage.hiddenTotal, 2);
  assert.deepEqual(session.firstPage.refs, []);
  assert.ok(
    session.firstPage.text.includes(`- ${printedFirst} | Hidden First`),
  );
  assert.ok(
    session.firstPage.text.includes(`- ${printedSecond} | Hidden Second`),
  );

  assert.ok(
    session.details(printedFirst, "printed").includes("HIDDEN_FIRST_MARKER"),
  );
  assert.ok(
    session.details(printedSecond, "printed").includes("HIDDEN_SECOND_MARKER"),
  );
  assert.ok(session.details(firstId, "raw").includes("HIDDEN_FIRST_MARKER"));
  assert.ok(session.details(secondId, "raw").includes("HIDDEN_SECOND_MARKER"));
  assert.match(session.details(secondId), /^Ambiguous reference: /);
});

test("resolves colliding IDs on later pages and leaves paging unchanged", async () => {
  const index = await openLocalIndex(memoryFile());
  const firstId = "tool:page-one";
  const secondId = JSON.stringify(firstId);
  const printedFirst = JSON.stringify(firstId);
  const printedSecond = JSON.stringify(secondId);

  await index.add("saved", [
    makeEntry({
      id: firstId,
      name: "Page Alpha",
      description: "LATER_PAGE_FIRST_MARKER",
    }),
    makeEntry({
      id: secondId,
      name: "Page Beta",
      description: "LATER_PAGE_SECOND_MARKER",
    }),
  ]);

  const session = startAgentQuery(index, { text: "page", limit: 1 });
  const page1 = session.firstPage;
  assert.equal(page1.total, 2);
  assert.equal(page1.offset, 0);
  assert.equal(page1.count, 1);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.nextOffset, 1);
  assert.deepEqual(page1.refs, [secondId]);

  const page2 = session.nextPage();
  assert.ok(page2);
  assert.equal(page2.total, 2);
  assert.equal(page2.offset, 1);
  assert.equal(page2.count, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.nextOffset, undefined);
  assert.deepEqual(page2.refs, [firstId]);
  assert.equal(session.nextPage(), undefined);

  // Explicit lookups work regardless of which page is currently shown.
  assert.ok(
    session
      .details(printedFirst, "printed")
      .includes("LATER_PAGE_FIRST_MARKER"),
  );
  assert.ok(
    session
      .details(printedSecond, "printed")
      .includes("LATER_PAGE_SECOND_MARKER"),
  );
  assert.ok(
    session.details(firstId, "raw").includes("LATER_PAGE_FIRST_MARKER"),
  );
  assert.ok(
    session.details(secondId, "raw").includes("LATER_PAGE_SECOND_MARKER"),
  );

  // Re-reading page 2 with explicit offset matches nextPage().
  const explicitPage2 = session.page({ offset: 1, limit: 1 });
  assert.deepEqual(explicitPage2, page2);
});

test("reports missing, mismatched-mode, and invalid references cleanly", async () => {
  const index = await openLocalIndex(memoryFile());
  const id = "skill:present";
  const printed = JSON.stringify(id);

  await index.add("saved", [
    makeEntry({
      id,
      name: "Present Skill",
      description: "PRESENT_MARKER",
    }),
  ]);

  const session = startAgentQuery(index, { text: "present" });

  assert.match(
    session.details("skill:missing"),
    /^Unavailable reference: skill:missing is not in this query snapshot\.$/,
  );
  assert.match(
    session.details(JSON.stringify("skill:missing")),
    /^Unavailable reference: "skill:missing" is not in this query snapshot\.$/,
  );
  assert.match(
    session.details("skill:missing", "raw"),
    /^Unavailable reference: skill:missing is not in this query snapshot\.$/,
  );
  assert.match(
    session.details(JSON.stringify("skill:missing"), "printed"),
    /^Unavailable reference: "skill:missing" is not in this query snapshot\.$/,
  );

  // Mode mismatch does not fall back to the other interpretation.
  assert.match(
    session.details(id, "printed"),
    /^Unavailable reference: skill:present is not in this query snapshot\.$/,
  );
  assert.match(
    session.details(printed, "raw"),
    /^Unavailable reference: "skill:present" is not in this query snapshot\.$/,
  );

  // Empty, whitespace, and non-string references are rejected cleanly.
  assert.equal(
    session.details("", "raw"),
    "Unavailable reference: reference must be a non-empty string.",
  );
  assert.equal(
    session.details("   ", "printed"),
    "Unavailable reference: reference must be a non-empty string.",
  );
  assert.equal(
    session.details(null, "printed"),
    "Unavailable reference: reference must be a non-empty string.",
  );

  // After refused calls, valid lookups remain unaffected.
  assert.ok(session.details(printed, "printed").includes("PRESENT_MARKER"));
  assert.ok(session.details(id, "raw").includes("PRESENT_MARKER"));
});
