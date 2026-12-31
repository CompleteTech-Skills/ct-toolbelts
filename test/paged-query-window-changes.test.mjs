import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function memoryFile(initial = "") {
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

function makeEntry({ id, kind, category, name = "Orbit Match", description }) {
  return {
    id,
    name,
    kind: marked(kind),
    category: marked(category),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    ...(description === undefined ? {} : { description }),
  };
}

test("changing page lengths preserves one ranked result set and visible offsets", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    makeEntry({ id: "tool:orbit-b", kind: "tool", category: "security" }),
    makeEntry({ id: "skill:orbit-b", kind: "skill", category: "security" }),
    makeEntry({ id: "belt:orbit-b", kind: "belt", category: "security" }),
    makeEntry({ id: "tool:orbit-a", kind: "tool", category: "security" }),
    makeEntry({ id: "skill:orbit-a", kind: "skill", category: "security" }),
    makeEntry({ id: "belt:orbit-a", kind: "belt", category: "security" }),
    makeEntry({ id: "skill:orbit-c", kind: "skill", category: "security" }),
    makeEntry({
      id: "belt:hidden-a",
      kind: "belt",
      category: "documents-and-files",
      name: "Orbit Hidden A",
    }),
    makeEntry({
      id: "tool:hidden-b",
      kind: "tool",
      category: "documents-and-files",
      name: "Orbit Hidden B",
    }),
  ]);

  // Every visible item matches the same name word and has the same score.
  // The expected code-unit order is fixed here independently of the page calls.
  const expected = [
    "belt:orbit-a",
    "belt:orbit-b",
    "skill:orbit-a",
    "skill:orbit-b",
    "skill:orbit-c",
    "tool:orbit-a",
    "tool:orbit-b",
  ];
  const session = startAgentQuery(index, {
    text: "orbit",
    filters: { category: "security" },
    offset: 1,
    limit: 2,
  });

  const first = session.firstPage;
  assert.equal(first.offset, 1);
  assert.equal(first.total, expected.length);
  assert.equal(first.hiddenTotal, 2);
  assert.deepEqual(first.refs, expected.slice(1, 3));
  assert.equal(first.nextOffset, 3);

  const middle = session.page({ offset: first.nextOffset, limit: 3 });
  assert.equal(middle.offset, 3);
  assert.equal(middle.count, 3);
  assert.equal(middle.hiddenTotal, 2);
  assert.deepEqual(middle.refs, expected.slice(3, 6));
  assert.equal(middle.nextOffset, 6);

  const final = session.page({ offset: middle.nextOffset, limit: 2 });
  assert.equal(final.offset, 6);
  assert.equal(final.count, 1);
  assert.equal(final.hasMore, false);
  assert.equal(final.nextOffset, undefined);
  assert.equal(final.hiddenTotal, 2);
  assert.deepEqual(final.refs, expected.slice(6));

  assert.deepEqual(
    [...first.refs, ...middle.refs, ...final.refs],
    expected.slice(1),
  );

  // An earlier window can be requested directly; its boundary neighbors remain
  // available through the same query snapshot's detail lookup.
  const earlier = session.page({ offset: 2, limit: 2 });
  assert.deepEqual(earlier.refs, expected.slice(2, 4));
  assert.equal(earlier.hiddenTotal, 2);
  assert.match(session.details(expected[2]), /^Ref: /);
  assert.match(session.details(expected[4]), /^Ref: /);
});
