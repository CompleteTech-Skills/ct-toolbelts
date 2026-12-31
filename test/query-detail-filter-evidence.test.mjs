import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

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

function entry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? "Quartz release guide",
    kind: marked("skill"),
    sources: marked(["synthetic-catalog"]),
    private: false,
    mayBeSaved: true,
    ...(overrides.category === undefined
      ? {}
      : { category: overrides.category }),
    ...(overrides.tasks === undefined ? {} : { tasks: overrides.tasks }),
    ...(overrides.useCases === undefined
      ? {}
      : { useCases: overrides.useCases }),
  };
}

test("details compare hidden filters from the query snapshot and preserve reference forms", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", [
    ...Array.from({ length: 4 }, (_, i) =>
      entry(`skill:hidden-decoy-${i}`, {
        name: `Quartz release guide ${i}`,
        category: marked("writing-and-content"),
        tasks: marked([{ verb: "write", object: "release guide" }]),
      }),
    ),
    entry("skill:visible", {
      name: "Quartz release checklist",
      category: marked("security"),
      tasks: marked([{ verb: "publish", object: "package" }]),
      useCases: marked(["audit package releases"]),
    }),
    entry("skill:hidden-target", {
      name: "Quartz release procedure",
      category: marked("testing-and-quality", "worked-out"),
      tasks: marked([
        { verb: "review", object: "release notes" },
        { verb: "check", object: "package metadata" },
      ]),
    }),
  ]);

  const query = {
    text: "quartz",
    filters: {
      kind: "skill",
      category: "security",
      task: "publish package",
      useCase: "audit package releases",
    },
  };
  const session = startAgentQuery(index, query);
  assert.deepEqual(session.firstPage.refs, ["skill:visible"]);
  assert.equal(session.firstPage.hiddenTotal, 5);
  assert.ok(!session.firstPage.text.includes("Filter comparison:"));
  assert.ok(!session.firstPage.text.includes("requested"));

  const hiddenLineIds = session.firstPage.text
    .split("\n")
    .filter((line) => line.startsWith("- "))
    .map((line) => JSON.parse(line.slice(2, line.indexOf(" |"))));
  assert.ok(!hiddenLineIds.includes("skill:hidden-target"));

  const raw = session.details("skill:hidden-target", "raw");
  const printed = session.details(
    JSON.stringify("skill:hidden-target"),
    "printed",
  );
  assert.equal(printed, raw);
  assert.match(raw, /^Category: other \(worked out\)$/m);
  assert.match(raw, /^Filter comparison:$/m);
  assert.match(raw, /- kind: matches "skill"; actual "skill" \(stated\)/);
  assert.match(
    raw,
    /- category: requested "security"; actual "other" \(worked out\)/,
  );
  assert.match(
    raw,
    /- task: requested "publish package"; actual "review release notes; check package metadata" \(stated\)/,
  );
  assert.match(
    raw,
    /- useCase: requested "audit package releases"; actual absent/,
  );

  const before = raw;
  query.filters.category = "writing-and-content";
  await index.refresh("synthetic", [
    entry("skill:hidden-target", {
      name: "Quartz replacement",
      category: marked("writing-and-content"),
    }),
  ]);
  assert.equal(session.details("skill:hidden-target", "raw"), before);
});

test("details work when the query has no searchable text", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", [entry("skill:target")]);

  for (const query of [
    { filters: { kind: "belt" } },
    { text: "", filters: { kind: "belt" } },
    { text: "   ", filters: { kind: "belt" } },
    { text: "!?", filters: { kind: "belt" } },
  ]) {
    const session = startAgentQuery(index, query);
    const detail = session.details("skill:target", "raw");
    assert.match(detail, /^Name: Quartz release guide$/m);
    assert.doesNotMatch(detail, /Filter comparison:/);
  }
});

test("details omit task and useCase filters that searchIndex ignores", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("synthetic", [
    entry("skill:target", {
      tasks: marked([{ verb: "write", object: "release guide" }]),
    }),
  ]);

  const session = startAgentQuery(index, {
    text: "quartz",
    filters: { kind: "belt", task: "!!!", useCase: "" },
  });
  const detail = session.details("skill:target", "raw");

  assert.match(detail, /- kind: requested "belt"; actual "skill" \(stated\)/);
  assert.doesNotMatch(detail, /- task:/);
  assert.doesNotMatch(detail, /- useCase:/);
});
