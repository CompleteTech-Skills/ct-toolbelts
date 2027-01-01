import assert from "node:assert/strict";
import test from "node:test";
import { inferFields } from "../packages/core/src/infer-fields.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import { diffIndexEntryProvenance } from "../packages/core/src/index-entry-provenance-diff.ts";

const task = { verb: "convert", object: "a PDF to text" };
const category = "documents-and-files";

function revision(overrides = {}, statedTasks) {
  const entry = entryFromListing(
    {
      name: "PDF text converter",
      listingUrl: "https://catalog.test/pdf-text-converter",
      sources: ["catalog"],
      description: "Converts a PDF to text.",
      ...overrides,
    },
    { mayBeSaved: true },
  );
  if (statedTasks) entry.tasks = { value: [task], origin: "stated" };
  return inferFields(entry);
}

test("listing revisions separate provenance-only changes from value changes", () => {
  const inferred = revision();
  assert.deepEqual(inferred.tasks, {
    value: [task],
    origin: "worked-out",
  });
  assert.deepEqual(inferred.category, {
    value: category,
    origin: "worked-out",
  });

  const taskStated = revision({}, true);
  assert.deepEqual(diffIndexEntryProvenance(inferred, taskStated), {
    id: inferred.id,
    values: {},
    origins: { tasks: { from: "worked-out", to: "stated" } },
  });

  const categoryStated = revision({ categories: [category] }, true);
  assert.deepEqual(diffIndexEntryProvenance(taskStated, categoryStated), {
    id: taskStated.id,
    values: {},
    origins: { category: { from: "worked-out", to: "stated" } },
  });

  const clueRemoved = revision({
    description: undefined,
    categories: [category],
  });
  assert.equal(clueRemoved.tasks, undefined);
  assert.deepEqual(clueRemoved.category, { value: category, origin: "stated" });
  assert.deepEqual(diffIndexEntryProvenance(categoryStated, clueRemoved), {
    id: categoryStated.id,
    values: { tasks: { removed: [task] } },
    origins: {},
  });
});
