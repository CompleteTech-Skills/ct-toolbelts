import assert from "node:assert/strict";
import test from "node:test";
import {
  entryDetails,
  searchIndex,
} from "../packages/core/src/index-search.ts";

const marked = (value) => ({ value, origin: "stated" });
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const graphemes = (text) =>
  [...segmenter.segment(text)].map((part) => part.segment);

function makeEntry(overrides) {
  return {
    id: overrides.id,
    name: overrides.name,
    kind: marked("skill"),
    category: marked("testing-and-quality"),
    description: overrides.description,
    tasks: marked([{ verb: "search", object: "boundary" }]),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

function assertTruncationIsWholeGraphemes(line, source, suffix = "") {
  const body = line.slice(0, line.length - suffix.length);
  assert.ok(
    body.endsWith("…"),
    `expected an ellipsis in ${JSON.stringify(line)}`,
  );
  const prefix = body.slice(0, -1);
  assert.ok(graphemes(source).join("").startsWith(prefix));
  assert.deepEqual(graphemes(prefix).join(""), prefix);
  assert.ok(line.length <= 160);
}

test("long names truncate at grapheme boundaries and retain suffixes and details", () => {
  const clusters = ["e\u0301", "👩‍💻", "🇺🇳"];
  const entries = clusters.map((cluster, index) =>
    makeEntry({
      id: `name:${index}`,
      name: `${"A".repeat(150)}${cluster}${"B".repeat(20)}`,
      description: "full description stays available",
    }),
  );
  entries.push(
    makeEntry({
      id: "name:oversized-cluster",
      name: `${"A".repeat(149)}👨‍👩‍👧‍👦${"B".repeat(20)}`,
      description: "oversized cluster details",
    }),
  );

  const result = searchIndex(entries, { text: "boundary", limit: 10 });
  assert.equal(result.hits.length, entries.length);
  assert.deepEqual(
    searchIndex(entries, { text: "ｂｏｕｎｄａｒｙ", limit: 10 }),
    result,
  );
  assert.deepEqual(
    result.hits.map((hit) => hit.id),
    ["name:0", "name:1", "name:2", "name:oversized-cluster"],
  );
  assert.deepEqual(result.hits[0].matched, [
    { field: "task", word: "boundary" },
  ]);
  const firstPage = searchIndex(entries, {
    text: "boundary",
    limit: 2,
  });
  const secondPage = searchIndex(entries, {
    text: "boundary",
    limit: 2,
    offset: firstPage.nextOffset,
  });
  assert.deepEqual(
    [...firstPage.hits, ...secondPage.hits].map((hit) => hit.id),
    result.hits.map((hit) => hit.id),
  );
  assert.equal(secondPage.nextOffset, undefined);
  for (const hit of result.hits) {
    const source = entries.find((entry) => entry.id === hit.id).name;
    const suffix = " [skill; testing-and-quality]";
    assert.ok(hit.line.endsWith(suffix));
    assertTruncationIsWholeGraphemes(hit.line, source, suffix);
    assert.equal(entryDetails(entries, hit.id).name, source);
  }
});

test("long descriptions truncate at grapheme boundaries, including hidden results", () => {
  const clusters = ["e\u0301", "👩‍💻", "🇺🇳"];
  const entries = clusters.map((cluster, index) =>
    makeEntry({
      id: `description:${index}`,
      name: `Item ${index}`,
      description: `${"x".repeat(145)}${cluster}${"y".repeat(30)}`,
    }),
  );
  entries.push(
    makeEntry({
      id: "description:oversized-cluster",
      name: "Oversized",
      description: `${"x".repeat(145)}👨‍👩‍👧‍👦${"y".repeat(30)}`,
    }),
  );
  entries.push(
    makeEntry({
      id: "description:hidden",
      name: "Hidden plain ASCII result",
      category: marked("documents-and-files"),
      description: `${"z".repeat(145)}🇨🇦${"q".repeat(30)}`,
    }),
  );
  entries.push(
    makeEntry({
      id: "description:ascii-control",
      name: "ASCII control",
      description: `${"m".repeat(145)}${"n".repeat(30)}`,
    }),
  );

  const visible = searchIndex([...entries.slice(0, 4), entries.at(-1)], {
    text: "boundary",
    limit: 10,
  });
  assert.equal(visible.hits.length, 5);
  for (const hit of visible.hits) {
    const entry = entries.find((item) => item.id === hit.id);
    const source = `${entry.name} [skill; testing-and-quality] - ${entry.description}`;
    assertTruncationIsWholeGraphemes(hit.line, source);
    assert.equal(
      entryDetails(entries, hit.id).description,
      entries.find((item) => item.id === hit.id).description,
    );
  }

  const hidden = searchIndex([entries.at(-2)], {
    text: "boundary",
    filters: { category: "security" },
  });
  assert.equal(hidden.hits.length, 0);
  const hiddenHit = hidden.hidden.best.find(
    (item) => item.id === "description:hidden",
  );
  assert.ok(hiddenHit);
  assert.deepEqual(hiddenHit.hiddenBy, ["category"]);
  assertTruncationIsWholeGraphemes(
    hiddenHit.line,
    `${entries.at(-2).name} [skill; documents-and-files] - ${entries.at(-2).description}`,
  );
  assert.ok(hiddenHit.line.includes("Hidden plain ASCII result"));
  assert.equal(
    entryDetails(entries, "description:hidden").description,
    entries.at(-2).description,
  );
});
