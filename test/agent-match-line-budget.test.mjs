import assert from "node:assert/strict";
import test from "node:test";
import { startAgentQuery } from "../packages/core/src/agent-query-pages.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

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

function entry(id, name, description, options = {}) {
  return {
    id,
    name,
    kind: marked("skill"),
    sources: marked(["https://example.test"]),
    private: false,
    mayBeSaved: true,
    description,
    ...(options.tasks === undefined
      ? {}
      : {
          tasks: marked(
            options.tasks.map((object) => ({ verb: "handle", object })),
          ),
        }),
    ...(options.tags === undefined ? {} : { sourceTags: options.tags }),
  };
}

test("bounds long match evidence while preserving references and details", async () => {
  const index = await openLocalIndex(memoryFile());
  const words = Array.from({ length: 48 }, (_, i) => `term${i}`);
  const description = `Long description ${words.join(" ")}`;
  await index.add("saved", [entry("skill:large", "Large Match", description)]);

  const result = startAgentQuery(index, { text: words.join(" ") });
  const line = result.firstPage.text.split("\n")[1];

  assert.ok(
    line.length < 190,
    `expected compact line, got ${line.length} chars`,
  );
  assert.match(line, /matched: description\(term0, term1\)/);
  assert.match(line, /\+46 more/);
  assert.deepEqual(result.firstPage.refs, ["skill:large"]);
  assert.match(
    result.details('"skill:large"', "printed"),
    /Long description term0 term1/,
  );
  assert.match(result.details('"skill:large"', "printed"), /term47/);
});

test("samples fields and words once and counts omitted repeated field evidence", async () => {
  const index = await openLocalIndex(memoryFile());
  const words = ["alpha", "beta", "gamma", "delta", "epsilon"];
  await index.add("saved", [
    entry("skill:fields", "alpha beta", words.join(" "), {
      tasks: [words.join(" ")],
      tags: words,
    }),
  ]);

  const line = startAgentQuery(index, {
    text: words.join(" "),
  }).firstPage.text.split("\n")[1];
  assert.match(line, /name\(alpha, beta\)/);
  assert.match(line, /task\(alpha, beta\)/);
  assert.match(line, /tag\(alpha, beta\)/);
  assert.match(line, /\+11 more/);
});

test("keeps short match explanations complete and budgets later pages", async () => {
  const index = await openLocalIndex(memoryFile());
  await index.add("saved", [
    entry("skill:first", "PDF helper", "Convert PDF files."),
    entry("skill:second", "PDF reader", "Read PDF documents."),
  ]);

  const session = startAgentQuery(index, { text: "pdf helper", limit: 1 });
  assert.match(session.firstPage.text, /matched: name\(pdf, helper\)/);
  const later = session.nextPage();
  assert.deepEqual(later?.refs, ["skill:second"]);
  assert.match(later?.text ?? "", /matched: name\(pdf\), description\(pdf\)/);
  assert.ok(!later?.text.includes("more"));
});

test("line growth stays bounded as matching evidence grows", async () => {
  const index = await openLocalIndex(memoryFile());
  const sizes = [8, 32, 96].map((count) => {
    const words = Array.from({ length: count }, (_, i) => `word${i}`);
    const line = startAgentQuery(
      {
        all: () => [entry("skill:size", "Size sample", words.join(" "))],
      },
      { text: words.join(" ") },
    ).firstPage.text.split("\n")[1];
    return line.length;
  });

  assert.ok(sizes[1] - sizes[0] < 8, `unexpected growth: ${sizes.join(", ")}`);
  assert.ok(sizes[2] - sizes[1] < 8, `unexpected growth: ${sizes.join(", ")}`);
});
