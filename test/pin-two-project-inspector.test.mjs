import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { comparePinnedBeltScopesView } from "../packages/picker/src/pin-two-project-inspector.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const alpha = resolve("/synthetic/alpha");
const alphaAlias = resolve("/synthetic/./alpha");
const beta = resolve("/synthetic/beta");

function view(
  pins,
  inventory,
  left = alpha,
  right = beta,
  selectedBelt = "shared",
) {
  return comparePinnedBeltScopesView({
    pins,
    agent: "codex",
    leftProject: { name: "Alpha", path: left },
    rightProject: { name: "Beta", path: right },
    inventory,
    selectedBelt,
  }).body;
}

test("shows common and exclusive belts with exact reasons for each project", () => {
  const output = renderNodes(
    view(
      [
        { belt: "shared", agent: "codex", project: null },
        { belt: "shared", agent: "codex", project: alpha },
        { belt: "shared", agent: "codex", project: beta },
        { belt: "alpha-only", agent: "codex", project: alpha },
        { belt: "beta-only", agent: "codex", project: beta },
        { belt: "namesake", agent: "pi", project: alpha },
      ],
      ["shared", "alpha-only", "beta-only", "namesake"],
    ),
  );
  assert.match(output, /Common belts/);
  assert.match(output, /Left only/);
  assert.match(output, /Right only/);
  assert.match(output, /Every-session pin and project pin/);
  assert.match(output, /project pin/);
  assert.doesNotMatch(output, /namesake/);
});

test("treats equivalent paths as one project and distinguishes source scopes", () => {
  const output = renderNodes(
    view(
      [{ belt: "shared", agent: "codex", project: alpha }],
      ["shared"],
      alpha,
      alphaAlias,
    ),
  );
  assert.match(output, /Common belts/);
  assert.match(output, /Project pin/);
  assert.match(output, /Alpha \(\/synthetic\/alpha\)/);
  assert.match(output, /Beta \(\/synthetic\/alpha\)/);
});

test("swap reverses sides and preserves selected belt after inventory refresh", () => {
  const pins = [
    { belt: "shared", agent: "codex", project: null },
    { belt: "left-only", agent: "codex", project: alpha },
  ];
  const swapped = renderNodes(view(pins, ["shared", "left-only"], beta, alpha));
  assert.match(swapped, /Right only/);
  assert.match(swapped, /left-only/);
  const refreshed = renderNodes(
    view(pins, ["new", "shared"], beta, alpha, "shared"),
  );
  assert.match(refreshed, /Inspecting belt: shared/);
  assert.match(refreshed, /Every-session pin/);
});

test("shows loss of a project scope after supplied inventory refresh", () => {
  const output = renderNodes(
    view(
      [
        { belt: "shared", agent: "codex", project: null },
        { belt: "shared", agent: "codex", project: alpha },
        { belt: "shared", agent: "codex", project: beta },
      ],
      ["shared"],
      alpha,
      beta,
      "shared",
    ),
  );
  const noProjectPin = renderNodes(
    view(
      [
        { belt: "shared", agent: "codex", project: null },
        { belt: "shared", agent: "codex", project: beta },
      ],
      ["shared"],
      alpha,
      beta,
      "shared",
    ),
  );
  assert.match(output, /project pin/);
  assert.match(noProjectPin, /Alpha \(\/synthetic\/alpha\): Every-session pin/);
  assert.match(
    noProjectPin,
    /Beta \(\/synthetic\/beta\): Every-session pin and project pin/,
  );
});
