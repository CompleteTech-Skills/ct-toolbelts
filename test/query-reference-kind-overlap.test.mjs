import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function memoryFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function entry(id, kind, description) {
  return {
    id,
    name: "Overlap Compass",
    description,
    kind: marked(kind),
    sources: marked(["synthetic"]),
    private: false,
    mayBeSaved: true,
  };
}

async function buildIndex(entries) {
  const index = await openLocalIndex(memoryFile());
  for (const item of entries) await index.add(item.kind.value, [item]);
  return index;
}

function walk(session) {
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) {
    pages.push(session.nextPage(pages.at(-1)));
  }
  return pages;
}

const skillId = "skill:overlap-target";
const beltId = JSON.stringify(skillId);
const skill = entry(
  skillId,
  "skill",
  "Skill description identifies the northern route.",
);
const belt = entry(
  beltId,
  "belt",
  "Belt description identifies the southern route.",
);
const query = { text: "overlap compass", limit: 1 };

function assertEntryReferences(session, page, item) {
  const printedRef = JSON.stringify(item.id);
  assert.ok(page.text.includes(`- ${printedRef} | ${item.name} `));
  assert.deepEqual(page.refs, [item.id]);

  const rawDetails = session.details(item.id, "raw");
  assert.ok(rawDetails.startsWith(`Ref: ${printedRef}\n`));
  assert.ok(rawDetails.includes(item.description));

  const printedDetails = session.details(printedRef, "printed");
  assert.ok(printedDetails.startsWith(`Ref: ${printedRef}\n`));
  assert.ok(printedDetails.includes(item.description));
}

test("printed and raw references stay distinct across pages and snapshots", async () => {
  assert.equal(JSON.stringify(skill.id), belt.id);

  const index = await buildIndex([skill, belt]);
  const session = startAgentQuery(index, query);
  const pages = walk(session);

  assert.equal(session.firstPage.total, 2);
  assert.equal(pages.length, 2);
  assert.deepEqual(
    pages.map((page) => page.refs),
    [[belt.id], [skill.id]],
  );
  assert.equal(new Set(pages.flatMap((page) => page.refs)).size, 2);
  assert.deepEqual(
    pages.flatMap((page) => page.refs).sort(),
    [skill.id, belt.id].sort(),
  );
  const entriesById = new Map([
    [skill.id, skill],
    [belt.id, belt],
  ]);
  for (const page of pages) {
    assertEntryReferences(session, page, entriesById.get(page.refs[0]));
  }
  assert.match(
    session.details(belt.id),
    /^Ambiguous reference: .*matches both a raw ID and a printed reference/m,
  );

  const filteredIndex = await buildIndex([skill]);
  const filtered = startAgentQuery(filteredIndex, query);
  const filteredPages = walk(filtered);
  assert.equal(filtered.firstPage.total, 1);
  assert.equal(filteredPages.length, 1);
  assertEntryReferences(filtered, filteredPages[0], skill);
  assert.match(filtered.details(belt.id, "raw"), /^Unavailable reference:/);
  assert.ok(filtered.details(belt.id, "printed").includes(skill.description));

  const reversedIndex = await buildIndex([belt, skill]);
  const reversed = startAgentQuery(reversedIndex, query);
  const reversedPages = walk(reversed);
  assert.equal(reversed.firstPage.total, 2);
  assert.equal(reversedPages.length, 2);
  assert.deepEqual(
    reversedPages.flatMap((page) => page.refs),
    pages.flatMap((page) => page.refs),
  );
  for (const page of reversedPages) {
    assertEntryReferences(reversed, page, entriesById.get(page.refs[0]));
  }
});
