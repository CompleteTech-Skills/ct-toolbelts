import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  pickerAccessibleNameReferenceAudit,
  pickerAccessibleNameReferenceProblems,
} from "../packages/picker/src/picker-accessible-name-references.ts";
import { pickerTableHeaderProblems } from "../packages/picker/src/picker-accessible-table-headers.ts";
import { checkKeyboardReadingOrder } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import { createServerOfferUnansweredNavigation } from "../packages/picker/src/server-offer-unanswered-navigation.ts";
import { serverOfferVersionFamilies } from "../packages/picker/src/server-offer-version-families.ts";

const east =
  "@example-regional-transport-east/route-planning-and-timetable-tools";
const west =
  "@example-regional-transport-west/route-planning-and-timetable-tools";
const packageColumns = [
  "Offer and server",
  "Exact version",
  "Proposed command",
  "Affected tools",
];

function program(server, spec, ...tools) {
  return { server, package: spec, tools: tools.map((name) => ({ name })) };
}

const scopedServers = [
  program("preview", `npm:${east}@2.0.0-rc.1`, "find_route", "find_routes"),
  program("regional", `npm:${west}@1.2.0`, "find_route_by_id"),
  program("current", `npm:${east}@1.2.0`, "find_routes"),
  program("archive", `npm:${east}@1.1.0`, "find_route"),
];

function elements(nodes) {
  return nodes.flatMap((node) =>
    typeof node === "string" ? [] : [node, ...elements(node.children)],
  );
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function familyTable(section) {
  const [heading, table] = section.children;
  assert.equal(heading.tag, "h3");
  assert.equal(table.tag, "table");
  assert.equal(table.attrs["aria-label"], text(heading));
  const [head, body] = table.children;
  assert.deepEqual(
    table.children.map((node) => node.tag),
    ["thead", "tbody"],
  );
  assert.deepEqual(
    head.children.map((row) => row.tag),
    ["tr"],
  );
  return { heading, headers: head.children[0].children, rows: body.children };
}

function review(servers = scopedServers) {
  const plan = planServerOffers(servers, []);
  assert.deepEqual(plan.blocked, []);
  const { view } = createServerOfferUnansweredNavigation(plan).current();
  const before = checkKeyboardReadingOrder(view);

  // Place the standalone comparison between real controls in a fresh review.
  const form = elements(view.body).find((node) => node.tag === "form");
  const next = form.children.findIndex(
    (node) => node.attrs?.id === "server-review-next",
  );
  assert.equal(form.children[next - 1]?.attrs.id, "server-review-previous");
  const comparison = serverOfferVersionFamilies(plan);
  form.children.splice(next, 0, comparison);
  const families = comparison.children
    .filter((node) => node.tag === "section")
    .map(familyTable);
  assert.equal(families.length, 2);
  return { view, comparison, families, before };
}

function checkReview(servers) {
  const { view, comparison, families, before } = review(servers);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
  assert.deepEqual(pickerAccessibleNameReferenceProblems(view.body), []);

  const order = checkKeyboardReadingOrder(view);
  assert.equal(order.matchesDocumentOrder, true);
  assert.equal(order.hasPositiveTabindex, false);
  assert.deepEqual(order.keyboardOrder, before.keyboardOrder);
  assert.deepEqual(
    order.keyboardOrder.map(({ id, label }) => [id, label]),
    [
      ["offer-0-add", "Propose adding this server"],
      ["offer-0-refuse", "Do not add this server"],
      [null, "Save proposed choices"],
      ["server-review-previous", "Previous unanswered offer"],
      ["server-review-next", "Next unanswered offer"],
      ["server-review-cancel", "Cancel review"],
      ...servers
        .slice(1)
        .map(({ server }, index) => [
          `server-review-offer-${index + 1}`,
          `Revisit offer ${index + 2}, ${server} (Unanswered)`,
        ]),
    ],
  );

  // The audit skips hidden subtrees. Pairing cells by position also requires
  // each cell to occupy just one row and one column.
  const nodes = elements([comparison]);
  assert.equal(
    nodes.filter((node) => node.tag === "table").length,
    families.length,
  );
  for (const { tag, attrs } of nodes) {
    for (const [key, value] of Object.entries(attrs)) {
      assert.doesNotMatch(key, /^(hidden|inert|style)$/i, tag);
      if (key.toLowerCase() === "aria-hidden")
        assert.doesNotMatch(String(value), /^\s*true\s*$/i, tag);
      if (/^(rowspan|colspan)$/i.test(key)) assert.equal(value, "1", tag);
    }
  }
  return families;
}

function checkFamily({ heading, headers, rows }, name, columns, expectedRows) {
  assert.equal(text(heading), name);
  assert.deepEqual(
    headers.map((cell) => [cell.tag, cell.attrs.scope, text(cell)]),
    columns.map((label) => ["th", "col", label]),
    name,
  );

  assert.equal(rows.length, expectedRows.length, name);
  for (const [index, row] of rows.entries()) {
    assert.equal(row.tag, "tr");
    assert.equal(row.children.length, columns.length, name);
    const [server, ...data] = row.children;
    assert.equal(server.tag, "th");
    assert.equal(server.attrs.scope, "row");
    assert.equal(text(server), expectedRows[index][0]);
    for (const [offset, cell] of data.entries()) {
      const column = offset + 1;
      const context = `${name}, ${text(server)}, ${columns[column]}`;
      assert.equal(cell.tag, "td", context);
      assert.equal(cell.attrs.headers, undefined, context);
      assert.equal(text(cell), expectedRows[index][column], context);
    }
  }
}

test("interleaved versions keep each command and tool under the local column heading", () => {
  const [first, second] = checkReview(scopedServers);
  checkFamily(first, `npm:${east}`, packageColumns, [
    [
      "1. preview",
      "2.0.0-rc.1",
      `npx --yes ${east}@2.0.0-rc.1`,
      "find_route, find_routes",
    ],
    ["3. current", "1.2.0", `npx --yes ${east}@1.2.0`, "find_routes"],
    ["4. archive", "1.1.0", `npx --yes ${east}@1.1.0`, "find_route"],
  ]);
  checkFamily(second, `npm:${west}`, packageColumns, [
    ["2. regional", "1.2.0", `npx --yes ${west}@1.2.0`, "find_route_by_id"],
  ]);
});

test("the tools column moves in the address table without changing review navigation", () => {
  const url = "https://routes.example.test/lookup";
  const [images, addresses] = checkReview([
    { server: "remote", url, tools: [{ name: "find_routes" }] },
    program("image", "oci:routes@2.0.0", "find_route"),
    program("previous", "oci:routes@1.0.0", "find_route_by_id"),
  ]);
  checkFamily(images, "oci:routes", packageColumns, [
    ["2. image", "2.0.0", "docker run --rm -i routes:2.0.0", "find_route"],
    [
      "3. previous",
      "1.0.0",
      "docker run --rm -i routes:1.0.0",
      "find_route_by_id",
    ],
  ]);
  checkFamily(
    addresses,
    "HTTPS addresses",
    ["Offer and server", "Address", "Affected tools"],
    [["1. remote", url, "find_routes"]],
  );
});

test("a repeated heading in the first table cannot replace a missing heading in the second", () => {
  const { view, families } = review();
  const [first, second] = families;
  const tools = second.rows[0].children.at(-1);
  // An explicit reference prevents the row heading from masking the missing column.
  second.headers.at(-1).attrs.id = "tools-column";
  tools.attrs.headers = "tools-column";
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);

  second.headers.pop();
  const problems = pickerTableHeaderProblems(view.body);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].rule, "table-header");
  assert.match(
    problems[0].message,
    /table 2, row 2, cell 4 references tools-column/,
  );
  first.headers.at(-1).attrs.id = "tools-column";
  assert.deepEqual(pickerTableHeaderProblems(view.body), problems);
});

test("the name audit reports a hidden review label even with a visible family heading", () => {
  const { view, families } = review();
  const nodes = elements(view.body);
  const radio = nodes.find((node) => node.attrs.id === "offer-0-add");
  const label = nodes.find((node) => node.attrs.for === radio.attrs.id);
  // Exercise ID references using the existing native label and family heading.
  label.attrs.id = "add-label";
  families[0].heading.attrs.id = "package-heading";
  radio.attrs["aria-labelledby"] = "add-label package-heading";
  assert.deepEqual(pickerAccessibleNameReferenceAudit(view.body), {
    names: [
      {
        control: "input#offer-0-add",
        name: `Propose adding this server npm:${east}`,
      },
    ],
    problems: [],
  });

  label.attrs.hidden = true;
  const { names, problems } = pickerAccessibleNameReferenceAudit(view.body);
  assert.deepEqual(names, []);
  assert.equal(problems.length, 1);
  assert.equal(problems[0].rule, "unsupported");
  assert.match(
    problems[0].message,
    /input#offer-0-add aria-labelledby references hidden id "add-label"/,
  );
  assert.deepEqual(pickerTableHeaderProblems(view.body), []);
});
