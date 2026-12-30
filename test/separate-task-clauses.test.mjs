import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { checkIndexEntry } from "../packages/core/src/index-entry.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (overrides = {}) => ({
  id: "skill:separate-clauses-example",
  name: "item",
  kind: marked("skill"),
  sources: marked(["catalog"]),
  private: false,
  mayBeSaved: true,
  ...overrides,
});

test("stops the first task object at 'and flags' without adding an unsupported verb", () => {
  const result = inferFields(
    entry({
      name: "Invoice checker",
      description:
        "Checks invoice totals and flags arithmetic errors. Use this skill when reviewing expense reports.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("separates coordinated clauses when the next word is a recognized verb", () => {
  const result = inferFields(
    entry({
      description:
        "Checks invoice totals and summarizes spending. Scans dependencies and audits permissions.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "check", object: "invoice totals" },
        { verb: "summarize", object: "spending" },
        { verb: "scan", object: "dependencies" },
        { verb: "audit", object: "permissions" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("keeps compound objects together when the word after 'and' is not a verb", () => {
  const cases = [
    [
      "Checks invoices and receipts.",
      { verb: "check", object: "invoices and receipts" },
    ],
    [
      "Organizes folders and files.",
      { verb: "organize", object: "folders and files" },
    ],
    [
      "Compares prices and discounts.",
      { verb: "compare", object: "prices and discounts" },
    ],
  ];
  for (const [description, expectedTask] of cases) {
    const result = inferFields(entry({ description }));
    assert.deepEqual(result.tasks, marked([expectedTask], "worked-out"));
    assert.doesNotThrow(() => checkIndexEntry(result));
  }
});

test("infers a later recognized verb after a 'flags' boundary clause", () => {
  const result = inferFields(
    entry({
      description:
        "Checks invoice totals and flags arithmetic errors and drafts a summary.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "check", object: "invoice totals" },
        { verb: "draft", object: "a summary" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("does not split on unrecognized verbs other than the recorded flag boundary", () => {
  const result = inferFields(
    entry({
      description: "Checks invoices and logs results.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [{ verb: "check", object: "invoices and logs results" }],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("requires each coordinated clause verb and object to independently meet rules", () => {
  const bareSecondVerb = inferFields(
    entry({ description: "Checks invoice totals and writes." }),
  );
  assert.deepEqual(
    bareSecondVerb.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );

  const overlongSecondObject = inferFields(
    entry({
      description:
        "Checks invoice totals and scans one two three four five six seven eight nine.",
    }),
  );
  assert.deepEqual(
    overlongSecondObject.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );

  const overCharLimitSecondObject = inferFields(
    entry({
      description: `Checks invoice totals and writes ${"x".repeat(121)}.`,
    }),
  );
  assert.deepEqual(
    overCharLimitSecondObject.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );

  const overlongFirstValidSecond = inferFields(
    entry({
      description:
        "Checks one two three four five six seven eight nine and drafts a summary.",
    }),
  );
  assert.deepEqual(
    overlongFirstValidSecond.tasks,
    marked([{ verb: "draft", object: "a summary" }], "worked-out"),
  );
});

test("deduplicates repeated tasks across coordinated clauses", () => {
  const result = inferFields(
    entry({
      description:
        "Checks invoice totals and checks invoice totals and CHECKS INVOICE TOTALS.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("handles short descriptions and sentences without a leading recognized verb", () => {
  assert.equal(inferFields(entry({ description: "Checks." })).tasks, undefined);
  assert.deepEqual(
    inferFields(entry({ description: "Checks totals." })).tasks,
    marked([{ verb: "check", object: "totals" }], "worked-out"),
  );
  assert.equal(
    inferFields(entry({ description: "Helps with tasks and checks totals." }))
      .tasks,
    undefined,
  );
});

test("keeps the five-task limit across coordinated clauses", () => {
  const result = inferFields(
    entry({
      description:
        "Checks alpha and drafts beta and builds gamma and writes delta and scans epsilon and finds zeta.",
    }),
  );
  assert.deepEqual(
    result.tasks,
    marked(
      [
        { verb: "check", object: "alpha" },
        { verb: "draft", object: "beta" },
        { verb: "build", object: "gamma" },
        { verb: "write", object: "delta" },
        { verb: "scan", object: "epsilon" },
      ],
      "worked-out",
    ),
  );
  assert.doesNotThrow(() => checkIndexEntry(result));
});

test("preserves stated tasks, marks inferred tasks as worked-out, and is idempotent", () => {
  const stated = entry({
    description: "Checks invoice totals and summarizes spending.",
    tasks: marked([{ verb: "write", object: "a custom note" }], "stated"),
  });
  const statedBefore = structuredClone(stated);
  assert.deepEqual(inferFields(stated).tasks, stated.tasks);
  assert.deepEqual(stated, statedBefore);

  const workedOut = entry({
    description: "Checks invoice totals and flags arithmetic errors.",
    tasks: marked([{ verb: "write", object: "old value" }], "worked-out"),
  });
  const once = inferFields(workedOut);
  const twice = inferFields(once);
  assert.deepEqual(
    once.tasks,
    marked([{ verb: "check", object: "invoice totals" }], "worked-out"),
  );
  assert.deepEqual(twice, once);
  assert.doesNotThrow(() => checkIndexEntry(twice));
});
