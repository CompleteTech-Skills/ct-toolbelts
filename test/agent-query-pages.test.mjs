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
    ...(overrides.version === undefined ? {} : { version: overrides.version }),
    ...(overrides.provider === undefined
      ? {}
      : { provider: overrides.provider }),
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
    ...(overrides.sourceTags === undefined
      ? {}
      : { sourceTags: overrides.sourceTags }),
    ...(overrides.sourceCategories === undefined
      ? {}
      : { sourceCategories: overrides.sourceCategories }),
  };
}

test("validates index and query arguments via startLocalQuery", async () => {
  const index = await openLocalIndex(memoryFile());

  assert.throws(() => startAgentQuery(null, { text: "pdf" }), TypeError);
  assert.throws(() => startAgentQuery({}, { text: "pdf" }), TypeError);
  assert.throws(() => startAgentQuery(index, {}), TypeError);
  assert.throws(() => startAgentQuery(index, { text: "   " }), TypeError);
  assert.throws(() => startAgentQuery(index, { filters: {} }), TypeError);
  assert.throws(
    () => startAgentQuery(index, { text: "pdf", limit: 0 }),
    RangeError,
  );
  assert.throws(
    () => startAgentQuery(index, { text: "pdf", offset: -1 }),
    RangeError,
  );
});

test("formats compact one-line hits without descriptions and keeps details on demand", async () => {
  const index = await openLocalIndex(memoryFile());
  const secretDescription =
    "Convert PDF files into text. Detailed notes: VERY_LONG_DETAILED_DESCRIPTION_MARKER.";
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-converter",
      name: "PDF Converter",
      kind: marked("belt"),
      description: secretDescription,
      version: "1.2.3",
      provider: marked("example-org"),
      sourceTags: ["pdf", "documents"],
    }),
  ]);

  const session = startAgentQuery(index, { text: "pdf converter", limit: 5 });
  const lines = session.firstPage.text.split("\n");

  assert.equal(session.firstPage.total, 1);
  assert.equal(session.firstPage.count, 1);
  assert.equal(session.firstPage.offset, 0);
  assert.equal(session.firstPage.hasMore, false);
  assert.equal(session.firstPage.nextOffset, undefined);
  assert.deepEqual(session.firstPage.refs, ["belt:pdf-converter"]);
  assert.equal(session.firstPage.hiddenTotal, 0);

  // Header + one compact line for the single hit; no hidden notice.
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^Results 1-1 of 1 \(end of results\)$/);
  assert.match(lines[1], /^- "belt:pdf-converter" \| PDF Converter /);
  assert.match(lines[1], /\[belt; documents-and-files \(worked out\)\]/);
  assert.match(lines[1], /matched: .*name\(pdf, converter\)/);
  assert.ok(
    !session.firstPage.text.includes("VERY_LONG_DETAILED_DESCRIPTION_MARKER"),
  );
  assert.ok(!session.firstPage.text.includes("Notice:"));

  // Details include the full description and worked-out markers from the snapshot.
  const detailText = session.details("belt:pdf-converter");
  assert.match(detailText, /^Ref: "belt:pdf-converter"$/m);
  assert.match(detailText, /^Name: PDF Converter$/m);
  assert.match(detailText, /^Kind: belt$/m);
  assert.match(detailText, /^Category: documents-and-files \(worked out\)$/m);
  assert.match(detailText, /^Version: 1\.2\.3$/m);
  assert.match(detailText, /^Provider: example-org$/m);
  assert.ok(detailText.includes(secretDescription));
  assert.match(detailText, /^Tasks: .*worked out\)$/m);
  assert.match(detailText, /^Tags: pdf, documents$/m);
  assert.match(detailText, /^May be saved: yes$/m);
});

test("repeated queries return identical text, order, and stable references", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:b",
      name: "PDF Helper",
      description: "Extract PDF documents and summarize reports.",
      sourceTags: ["pdf"],
    }),
    makeEntry({
      id: "skill:a",
      name: "PDF Helper",
      description: "Extract PDF documents and summarize reports.",
      sourceTags: ["pdf"],
    }),
    makeEntry({
      id: "skill:c",
      name: "PDF Reader",
      description: "Read PDF files quickly.",
      sourceTags: ["pdf"],
    }),
  ]);

  const query = {
    text: "pdf",
    filters: { category: "documents-and-files" },
    limit: 2,
  };
  const first = startAgentQuery(index, query);
  const second = startAgentQuery(index, query);

  assert.deepEqual(second.firstPage, first.firstPage);
  assert.deepEqual(first.firstPage.refs, ["skill:a", "skill:b"]);

  const firstFinal = first.nextPage();
  const secondFinal = second.nextPage();
  assert.deepEqual(secondFinal, firstFinal);
  assert.deepEqual(firstFinal?.refs, ["skill:c"]);
  assert.equal(firstFinal?.hasMore, false);
  assert.equal(firstFinal?.nextOffset, undefined);
  assert.match(firstFinal?.text ?? "", /Results 3-3 of 3 \(end of results\)/);
  assert.equal(first.nextPage(), undefined);
  assert.equal(second.nextPage(), undefined);
});

test("interleaved queries keep independent snapshots, cursors, and references", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-1",
      name: "PDF One",
      kind: marked("belt"),
      description: "Convert PDF files to text.",
    }),
    makeEntry({
      id: "belt:pdf-2",
      name: "PDF Two",
      kind: marked("belt"),
      description: "Convert PDF files to markdown.",
    }),
    makeEntry({
      id: "belt:pdf-3",
      name: "PDF Three",
      kind: marked("belt"),
      description: "Convert PDF files to HTML.",
    }),
    makeEntry({
      id: "tool:sec-1",
      name: "Security One",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan packages for vulnerabilities.",
    }),
    makeEntry({
      id: "tool:sec-2",
      name: "Security Two",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan containers for vulnerabilities.",
    }),
  ]);

  const pdfSession = startAgentQuery(index, { text: "pdf", limit: 1 });
  const secSession = startAgentQuery(index, { text: "security", limit: 1 });

  // Mutate the live index after both queries started.
  await index.refresh("saved", [
    makeEntry({
      id: "belt:pdf-new",
      name: "PDF New",
      kind: marked("belt"),
      description: "Brand new PDF entry.",
    }),
  ]);

  // Interleave pagination and details calls across both sessions.
  assert.deepEqual(pdfSession.firstPage.refs, ["belt:pdf-1"]);
  assert.deepEqual(secSession.firstPage.refs, ["tool:sec-1"]);

  const secPage2 = secSession.nextPage();
  assert.deepEqual(secPage2?.refs, ["tool:sec-2"]);
  assert.equal(secPage2?.hasMore, false);
  assert.equal(secSession.nextPage(), undefined);

  const pdfPage2 = pdfSession.nextPage();
  assert.deepEqual(pdfPage2?.refs, ["belt:pdf-2"]);
  assert.equal(pdfPage2?.hasMore, true);

  const pdfPage3 = pdfSession.nextPage(pdfPage2);
  assert.deepEqual(pdfPage3?.refs, ["belt:pdf-3"]);
  assert.equal(pdfPage3?.hasMore, false);
  assert.equal(pdfSession.nextPage(pdfPage3), undefined);

  // Each session resolves references only within its own snapshot.
  assert.match(pdfSession.details("belt:pdf-1"), /Name: PDF One/);
  assert.match(secSession.details("tool:sec-2"), /Name: Security Two/);
  assert.match(
    pdfSession.details("belt:pdf-new"),
    /^Unavailable reference: belt:pdf-new is not in this query snapshot\.$/,
  );
  assert.match(
    secSession.details("belt:pdf-new"),
    /^Unavailable reference: belt:pdf-new is not in this query snapshot\.$/,
  );
});

test("warns clearly when a wrongly guessed category hides a good match", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:pdf-kit",
      name: "PDF Toolkit",
      kind: marked("belt"),
      description: "DETAILED_HIDDEN_DESC for converting PDF files and text.",
      sourceTags: ["pdf", "documents"],
    }),
    makeEntry({
      id: "tool:security-scan",
      name: "Security Scanner",
      kind: marked("tool"),
      category: marked("security", "stated"),
      description: "Scan packages for vulnerabilities.",
    }),
  ]);

  const session = startAgentQuery(index, {
    text: "PDF convert",
    filters: { category: "security" },
  });

  assert.equal(session.firstPage.total, 0);
  assert.equal(session.firstPage.count, 0);
  assert.deepEqual(session.firstPage.refs, []);
  assert.equal(session.firstPage.hasMore, false);
  assert.equal(session.firstPage.hiddenTotal, 1);

  assert.match(session.firstPage.text, /^No matching results\.$/m);
  assert.match(
    session.firstPage.text,
    /^Notice: Filters hid 1 word match \(category\):$/m,
  );
  assert.match(
    session.firstPage.text,
    /^- "belt:pdf-kit" \| PDF Toolkit \[belt; documents-and-files \(worked out\)\] \| hidden by: category$/m,
  );
  assert.ok(!session.firstPage.text.includes("DETAILED_HIDDEN_DESC"));

  // The hidden match can still be inspected via its stable reference from the notice.
  const detail = session.details("belt:pdf-kit");
  assert.match(detail, /^Ref: "belt:pdf-kit"$/m);
  assert.match(detail, /^Category: documents-and-files \(worked out\)$/m);
  assert.ok(detail.includes("DETAILED_HIDDEN_DESC"));
});

test("printed JSON references round-trip for shown and hidden whitespace IDs", async () => {
  const index = await openLocalIndex(memoryFile());
  const id =
    'skill:["repo","github.com/example-org/skills","skills/pdf  kit\t"]';
  await index.add("saved", [
    makeEntry({
      id,
      name: "PDF Kit",
      description: "Convert PDF files to text.",
    }),
  ]);

  const shown = startAgentQuery(index, { text: "pdf" });
  const shownRef = JSON.stringify(id);
  assert.ok(shown.firstPage.text.includes(`- ${shownRef} | PDF Kit`));
  assert.ok(shown.details(shownRef).includes(`Ref: ${shownRef}\n`));
  assert.ok(shown.details(id).includes(`Ref: ${shownRef}\n`));

  const hidden = startAgentQuery(index, {
    text: "pdf",
    filters: { category: "security" },
  });
  assert.ok(hidden.firstPage.text.includes(`- ${shownRef} | PDF Kit`));
  assert.ok(hidden.details(shownRef).includes(`Ref: ${shownRef}\n`));
});

test("handles empty result, final page, and unavailable references cleanly", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "skill:only-one",
      name: "Only Skill",
      description: "Just one skill in the index.",
    }),
  ]);

  // Empty result with no hidden matches.
  const empty = startAgentQuery(index, { text: "nonexistentterm" });
  assert.equal(empty.firstPage.total, 0);
  assert.equal(empty.firstPage.count, 0);
  assert.equal(empty.firstPage.hasMore, false);
  assert.equal(empty.firstPage.hiddenTotal, 0);
  assert.equal(empty.firstPage.text, "No matching results.");
  assert.equal(empty.nextPage(), undefined);

  // Final page on a single-result query and explicit out-of-range offset.
  const single = startAgentQuery(index, { text: "only", limit: 2 });
  assert.equal(single.firstPage.total, 1);
  assert.equal(single.firstPage.hasMore, false);
  assert.match(single.firstPage.text, /end of results/);
  assert.equal(single.nextPage(), undefined);

  const pastEnd = single.page({ offset: 5 });
  assert.equal(pastEnd.count, 0);
  assert.equal(pastEnd.hasMore, false);
  assert.match(pastEnd.text, /^No results at offset 5 of 1\.$/);

  // Unavailable references never throw and never leak control characters.
  assert.match(
    single.details("missing:ref"),
    /^Unavailable reference: missing:ref is not in this query snapshot\.$/,
  );
  assert.match(
    single.details("bad\nref\r\twith-controls"),
    /^Unavailable reference: bad ref with-controls is not in this query snapshot\.$/,
  );
  assert.equal(
    single.details(""),
    "Unavailable reference: reference must be a non-empty string.",
  );
  assert.equal(
    single.details("   "),
    "Unavailable reference: reference must be a non-empty string.",
  );
});

test("supports explicit page options and handles initial query offset accurately", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({ id: "item:1", name: "Alpha 1", kind: marked("skill") }),
    makeEntry({ id: "item:2", name: "Alpha 2", kind: marked("skill") }),
    makeEntry({ id: "item:3", name: "Alpha 3", kind: marked("skill") }),
    makeEntry({ id: "item:4", name: "Alpha 4", kind: marked("skill") }),
  ]);

  const session = startAgentQuery(index, {
    text: "alpha",
    limit: 2,
    offset: 2,
  });

  assert.equal(session.firstPage.offset, 2);
  assert.equal(session.firstPage.count, 2);
  assert.equal(session.firstPage.hasMore, false);
  assert.deepEqual(session.firstPage.refs, ["item:3", "item:4"]);
  assert.match(
    session.firstPage.text,
    /^Results 3-4 of 4 \(end of results\)$/m,
  );
  assert.equal(session.nextPage(), undefined);

  const fromStart = session.page({ offset: 0, limit: 2 });
  assert.equal(fromStart.offset, 0);
  assert.equal(fromStart.hasMore, true);
  assert.equal(fromStart.nextOffset, 2);
  assert.deepEqual(fromStart.refs, ["item:1", "item:2"]);
  assert.match(
    fromStart.text,
    /^Results 1-2 of 4 \(more available; next offset 2\)$/m,
  );

  const second = session.nextPage();
  assert.deepEqual(second?.refs, ["item:3", "item:4"]);
  assert.equal(second?.hasMore, false);
  assert.equal(session.nextPage(), undefined);

  assert.throws(() => session.page({ offset: -1 }), RangeError);
  assert.throws(() => session.page({ limit: 0 }), RangeError);
});

test("caps hidden match preview to top entries and keeps descriptions out", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({
      id: "belt:1",
      name: "PDF One",
      kind: marked("belt"),
      description: "HIDDEN_DESC_1 convert PDF files.",
    }),
    makeEntry({
      id: "belt:2",
      name: "PDF Two",
      kind: marked("belt"),
      description: "HIDDEN_DESC_2 convert PDF files.",
    }),
    makeEntry({
      id: "belt:3",
      name: "PDF Three",
      kind: marked("belt"),
      description: "HIDDEN_DESC_3 convert PDF files.",
    }),
    makeEntry({
      id: "belt:4",
      name: "PDF Four",
      kind: marked("belt"),
      description: "HIDDEN_DESC_4 convert PDF files.",
    }),
  ]);

  const session = startAgentQuery(index, {
    text: "pdf convert",
    filters: { category: "security" },
  });

  assert.equal(session.firstPage.total, 0);
  assert.equal(session.firstPage.hiddenTotal, 4);
  assert.match(
    session.firstPage.text,
    /Notice: Filters hid 4 word matches \(category\):/,
  );
  assert.match(session.firstPage.text, /Showing top 3 of 4 hidden matches\./);
  assert.ok(!session.firstPage.text.includes("HIDDEN_DESC_"));
});
