import assert from "node:assert/strict";
import test from "node:test";
import { planServerOffers } from "../packages/core/src/missing-server-offer.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { serverOfferVersionFamilies } from "../packages/picker/src/server-offer-version-families.ts";

function program(server, spec, ...tools) {
  return { server, package: spec, tools: tools.map((name) => ({ name })) };
}

function text(node) {
  return typeof node === "string" ? node : node.children.map(text).join("");
}

function tables(view) {
  return view.children
    .filter((node) => node.tag === "section")
    .flatMap((section) => {
      const table = section.children.find((node) => node.tag === "table");
      if (!table) return [];
      const body = table.children.find((node) => node.tag === "tbody");
      return [
        {
          heading: text(section.children[0]),
          rows: body.children.map((row) => row.children.map(text)),
        },
      ];
    });
}

test("full package names group interleaved versions without ranking or merging offers", () => {
  const plan = planServerOffers(
    [
      program(
        "preview",
        "npm:@north/maps@2.0.0-rc.3+build.7",
        "route",
        "lookup",
      ),
      program("south", "npm:@south/maps@1.0.0", "lookup"),
      program("reader", "npm:@north/maps@1.0.0", "read"),
      program("plain", "npm:maps@1.0.0", "draw"),
      program("writer", "npm:@north/maps@1.0.0", "write"),
      program("image", "oci:maps@1.0.0", "render"),
      program("current", "npm:@north/maps@3.0.0", "route"),
    ],
    [],
  );
  const before = structuredClone(plan);
  const view = serverOfferVersionFamilies(plan);
  assert.deepEqual(plan, before);
  assert.deepEqual(tables(view), [
    {
      heading: "npm:@north/maps",
      rows: [
        [
          "1. preview",
          "2.0.0-rc.3+build.7",
          "npx --yes @north/maps@2.0.0-rc.3+build.7",
          "route, lookup",
        ],
        ["3. reader", "1.0.0", "npx --yes @north/maps@1.0.0", "read"],
        ["5. writer", "1.0.0", "npx --yes @north/maps@1.0.0", "write"],
        ["7. current", "3.0.0", "npx --yes @north/maps@3.0.0", "route"],
      ],
    },
    {
      heading: "npm:@south/maps",
      rows: [["2. south", "1.0.0", "npx --yes @south/maps@1.0.0", "lookup"]],
    },
    {
      heading: "npm:maps",
      rows: [["4. plain", "1.0.0", "npx --yes maps@1.0.0", "draw"]],
    },
    {
      heading: "oci:maps",
      rows: [["6. image", "1.0.0", "docker run --rm -i maps:1.0.0", "render"]],
    },
  ]);
  const html = renderNodes([view]);
  assert.match(html, /each server needs separate approval/i);
  assert.doesNotMatch(
    html,
    /recommended|preferred|latest|<form|<input|<button|<select/i,
  );
});

test("address offers stay inert and blocked servers show only their own reasons", () => {
  const plan = planServerOffers(
    [
      {
        server: "remote",
        url: "https://maps.example.org/tools",
        tools: [{ name: "read" }],
      },
      program("local", "npm:maps@1.2.3", "draw"),
      { server: "unknown", tools: [] },
      program("invalid", "npm:maps@latest", "invalid_tool"),
      program("taken", "npm:maps@2.0.0", "conflicted_tool"),
    ],
    [{ server: "taken", package: "npm:maps@1.0.0" }],
  );
  const view = serverOfferVersionFamilies(plan);
  assert.deepEqual(tables(view), [
    {
      heading: "npm:maps",
      rows: [["2. local", "1.2.3", "npx --yes maps@1.2.3", "draw"]],
    },
    {
      heading: "HTTPS addresses",
      rows: [["1. remote", "https://maps.example.org/tools", "read"]],
    },
  ]);
  const blocked = view.children.find(
    (node) =>
      node.tag === "section" && text(node.children[0]) === "Blocked servers",
  );
  assert.match(text(blocked), /unknown.*no address/i);
  assert.match(text(blocked), /invalid.*invalid address/i);
  assert.match(text(blocked), /taken.*name already in use/i);
  assert.doesNotMatch(text(blocked), /npx|https:/);
  assert.doesNotMatch(
    renderNodes([view]),
    /<a\b|<form|<input|<button|latest|conflicted_tool|invalid_tool/,
  );
});

test("replanning after an inventory refresh drops only the matching offer", () => {
  const first = program("first", "npm:@north/maps@1.0.0", "read");
  const second = program("second", "npm:@north/maps@2.0.0", "write");
  const review = (known) =>
    serverOfferVersionFamilies(planServerOffers([first, second], known));
  const initial = review([]);
  const updated = review([first]);
  assert.deepEqual(tables(updated), [
    {
      heading: "npm:@north/maps",
      rows: [["1. second", "2.0.0", "npx --yes @north/maps@2.0.0", "write"]],
    },
  ]);
  assert.doesNotMatch(renderNodes([updated]), /first|1\.0\.0/);
  assert.match(text(review([first, second])), /no missing servers/i);
  assert.equal(tables(initial)[0].rows.length, 2);
});

test("renders the supplied command as escaped text without rebuilding it from the version", () => {
  const plan = planServerOffers(
    [program("preview", "npm:maps@1.0.0", "draw")],
    [],
  );
  plan.offers[0].command.splice(1, 0, "--label=a&b");
  const html = renderNodes([serverOfferVersionFamilies(plan)]);
  assert.match(html, /npx --label=a&amp;b --yes maps@1\.0\.0/);
});
