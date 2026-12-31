import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";
import {
  handleFilteredNavigation,
  startFilteredNavigation,
} from "../packages/picker/src/filtered-result-navigation.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function findElements(nodes, predicate, found = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) found.push(node);
    findElements(node.children, predicate, found);
  }
  return found;
}

function formValues(form) {
  const values = {};
  for (const input of findElements(
    form.children,
    (node) => node.tag === "input" && node.attrs.type === "hidden",
  )) {
    const { name, value } = input.attrs;
    if (typeof name === "string" && typeof value === "string") {
      values[name] = [...(values[name] ?? []), value];
    }
  }
  return values;
}

function findForm(view, buttonId) {
  return findElements(view.body, (node) => node.tag === "form").find(
    (form) =>
      findElements(
        form.children,
        (node) => node.tag === "button" && node.attrs.id === buttonId,
      ).length > 0,
  );
}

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

test("filter recovery after the last page opens a valid selectable result window", async () => {
  const index = await openLocalIndex(memoryFile());
  const entries = Array.from({ length: 13 }, (_, position) => {
    const id = `entry:${String(position + 1).padStart(2, "0")}`;
    return {
      id,
      name: `Catalog entry ${position + 1}`,
      description:
        position === 0
          ? "Scan for security vulnerabilities shared"
          : "shared catalog reference",
      kind: marked(position === 0 ? "skill" : "tool"),
      ...(position === 0 ? {} : { category: marked("infrastructure") }),
      tasks: marked([
        position === 0
          ? { verb: "audit", object: "systems" }
          : { verb: "deploy", object: "systems" },
      ]),
      sources: marked(["https://example.test"]),
      private: false,
      mayBeSaved: true,
    };
  });
  await index.add("saved", entries);

  const initial = startFilteredNavigation(index, { text: "shared", limit: 3 });
  assert.equal(initial.result?.total, 13);
  let lastPage = initial;
  let pageCount = 1;
  while (true) {
    const nextForm = findForm(lastPage.view, "page-next");
    if (nextForm === undefined) break;
    const next = handleFilteredNavigation(index, formValues(nextForm), {
      previous: lastPage,
    });
    assert.equal(next.ok, true);
    if (!next.ok) break;
    lastPage = next.state;
    pageCount += 1;
  }
  assert.equal(pageCount, 5);
  assert.equal(lastPage.offset, 12);
  assert.equal(lastPage.result?.hits.length, 1);

  const narrowed = handleFilteredNavigation(
    index,
    { action: ["filter-index"], category: ["security"] },
    { previous: lastPage },
  );
  assert.equal(narrowed.ok, true);
  assert.equal(narrowed.state.offset, 0);
  assert.equal(narrowed.state.result?.total, 1);
  assert.equal(narrowed.state.result?.hits[0]?.id, "entry:01");
  assert.equal(
    narrowed.state.result?.hits[0]?.line.includes("security (worked out)"),
    true,
  );

  const empty = handleFilteredNavigation(
    index,
    {
      action: ["filter-index"],
      text: ["shared"],
      task: ["audit systems"],
      kind: ["tool"],
      offset: ["12"],
    },
    { previous: lastPage },
  );
  assert.equal(empty.ok, true);
  assert.equal(empty.state.result?.total, 0);
  assert.equal(empty.state.offset, 0);
  assert.doesNotMatch(renderNodes(empty.view.body), /page-next|page-prev/);

  const recoveryForm = findForm(empty.view, "clear-hidden-kind");
  assert.ok(recoveryForm);
  assert.match(renderNodes(recoveryForm.children), /Clear the type filter/);
  const recovered = handleFilteredNavigation(index, formValues(recoveryForm), {
    previous: empty.state,
  });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.state.offset, 0);
  assert.equal(recovered.state.text, "shared");
  assert.deepEqual(recovered.state.filters, { task: "audit systems" });
  assert.equal(recovered.state.result?.total, 1);
  assert.equal(recovered.state.result?.hits[0]?.id, "entry:01");
  assert.equal(
    recovered.state.result?.hits[0]?.line.includes("security (worked out)"),
    true,
  );
  assert.doesNotMatch(renderNodes(recovered.view.body), /page-next|page-prev/);
  assert.match(
    renderNodes(recovered.view.body),
    /security \(worked out by Tool Belts\)/,
  );

  const selectForm = findForm(recovered.view, "select-result-0");
  assert.ok(selectForm);
  const selected = handleFilteredNavigation(index, formValues(selectForm), {
    previous: recovered.state,
  });
  assert.equal(selected.ok, true);
  assert.equal(selected.kind, "selected");
  assert.equal(selected.selectedEntry?.id, "entry:01");
  assert.equal(selected.selectedEntry?.category.origin, "worked-out");
  assert.match(
    renderNodes(selected.view.body),
    /security \(worked out by Tool Belts\)/,
  );
});
