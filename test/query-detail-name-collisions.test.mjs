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

function entry({ id, kind, category, provider, version, task, description }) {
  return {
    id,
    name: `${"Shared long catalog entry ".repeat(5)} ${id}`,
    description,
    version,
    kind: marked(kind),
    category: marked(category),
    provider: marked(provider),
    tasks: marked([task]),
    task,
    sources: marked([`https://${provider}.example.test`]),
    private: false,
    mayBeSaved: true,
  };
}

test("long colliding names keep paged and hidden details tied to identity", async () => {
  const index = await openLocalIndex(memoryFile());
  const sharedDescription = `${"Shared detailed description. ".repeat(8)}`;
  const records = [
    entry({
      id: "skill:invoice-index",
      kind: "skill",
      category: "documents-and-files",
      provider: "skill-publisher",
      version: "1.2.3",
      task: { verb: "index", object: "invoices" },
      description: `${sharedDescription} Skill detail marker.`,
    }),
    entry({
      id: "tool:invoice-scan",
      kind: "tool",
      category: "security",
      provider: "tool-publisher",
      version: "2.3.4",
      task: { verb: "scan", object: "invoices" },
      description: `${sharedDescription} Tool detail marker.`,
    }),
    entry({
      id: "belt:invoice-archive",
      kind: "belt",
      category: "documents-and-files",
      provider: "belt-publisher",
      version: "3.4.5",
      task: { verb: "archive", object: "invoices" },
      description: `${sharedDescription} Belt detail marker.`,
    }),
  ];
  await index.add(
    "saved",
    records.map(({ task: _task, ...record }) => record),
  );

  const session = startAgentQuery(index, { text: "invoices", limit: 1 });
  assert.equal(session.firstPage.total, 3);
  const pages = [session.firstPage];
  while (pages.at(-1).hasMore) pages.push(session.nextPage());
  assert.deepEqual(
    pages.flatMap((page) => page.refs).sort(),
    records.map(({ id }) => id).sort(),
  );

  const visibleNames = pages.flatMap((page) =>
    page.text
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) =>
        line.slice(line.indexOf(" | ") + 3, line.lastIndexOf(" [")),
      ),
  );
  assert.equal(new Set(visibleNames).size, 1);

  for (const record of records) {
    const details = session.details(record.id, "raw");
    assert.match(
      details,
      new RegExp(`^Ref: ${JSON.stringify(record.id)}$`, "m"),
    );
    assert.match(details, new RegExp(`^Kind: ${record.kind.value}$`, "m"));
    assert.match(details, new RegExp(`^Version: ${record.version}$`, "m"));
    assert.match(
      details,
      new RegExp(`^Provider: ${record.provider.value}$`, "m"),
    );
    assert.ok(details.includes(`${record.description}`));
    assert.match(
      details,
      new RegExp(`^Tasks: ${record.task.verb} ${record.task.object}$`, "m"),
    );
  }

  const filtered = startAgentQuery(index, {
    text: "invoices",
    filters: { category: "security" },
    limit: 1,
  });
  assert.deepEqual(filtered.firstPage.refs, ["tool:invoice-scan"]);
  assert.equal(filtered.firstPage.hiddenTotal, 2);
  for (const record of records.filter(({ id }) => id !== "tool:invoice-scan")) {
    const printedId = JSON.stringify(record.id);
    assert.ok(
      filtered.firstPage.text.includes(
        `- ${printedId} | ${record.name.slice(0, 79).trimEnd()}…`,
      ),
    );
    const hiddenLine = filtered.firstPage.text
      .split("\n")
      .find((line) => line.startsWith(`- ${printedId} |`));
    assert.match(hiddenLine ?? "", /\| hidden by: category$/);
    const details = filtered.details(printedId, "printed");
    assert.ok(details.includes(`${record.description}`));
    assert.match(
      details,
      new RegExp(`^Provider: ${record.provider.value}$`, "m"),
    );
    assert.match(details, new RegExp(`^Version: ${record.version}$`, "m"));
  }

  assert.match(
    filtered.details("skill:unknown-invoice", "raw"),
    /^Unavailable reference: skill:unknown-invoice is not in this query snapshot\.$/,
  );
  assert.ok(
    !filtered
      .details("skill:unknown-invoice", "raw")
      .includes("Skill detail marker"),
  );
});
