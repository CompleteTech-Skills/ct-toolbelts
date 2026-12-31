import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  el,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import { disclosePickerNewWindowLinks } from "../packages/picker/src/picker-external-link-context.ts";

const view = (body) => ({ title: "Picker", body, announcement: null });
const description = "Opens in a new window";

test("discloses nested links while preserving names, references, and destinations", () => {
  const input = view([
    el("span", { id: "first", hidden: true }, "First note"),
    el("span", { id: "second", hidden: true }, "Second note"),
    el(
      "p",
      {},
      "Read ",
      el(
        "a",
        {
          href: "https://example.test/shared",
          "aria-label": "Project home",
          "aria-describedby": "first second",
        },
        el("strong", {}, "project"),
        " home",
      ),
      " or ",
      el("a", { href: "https://example.test/shared" }, "project details"),
      ".",
    ),
  ]);

  const transformed = disclosePickerNewWindowLinks(input);
  const paragraph = transformed.body[2];
  assert.equal(paragraph.tag, "p");
  const links = paragraph.children.filter(
    (node) => typeof node !== "string" && node.tag === "a",
  );
  assert.equal(links.length, 2);
  assert.equal(links[0].attrs.href, "https://example.test/shared");
  assert.equal(links[0].attrs["aria-label"], "Project home");
  assert.equal(
    links[0].attrs["aria-describedby"],
    "first second picker-new-window-1",
  );
  assert.deepEqual(links[0].children.slice(0, 2), [
    el("strong", {}, "project"),
    " home",
  ]);
  assert.equal(links[1].attrs.href, links[0].attrs.href);
  assert.equal(links[1].attrs["aria-describedby"], "picker-new-window-2");

  for (const link of links) {
    assert.equal(link.children.at(-2).tag, "span");
    assert.equal(link.children.at(-2).attrs["aria-hidden"], "true");
    assert.equal(link.children.at(-2).children.join(""), " ↗");
    const detail = link.children.at(-1);
    assert.equal(detail.tag, "span");
    assert.equal(detail.attrs.hidden, true);
    assert.equal(detail.children.join(""), description);
  }

  assert.deepEqual(accessibilityProblems(transformed), []);
  const page = renderPage(transformed);
  const update = renderUpdate(transformed);
  assert.match(page, /aria-describedby="first second picker-new-window-1"/);
  assert.match(update.main, /aria-describedby="picker-new-window-2"/);
  assert.equal((page.match(/Opens in a new window/g) ?? []).length, 2);
  assert.equal((update.main.match(/Opens in a new window/g) ?? []).length, 2);
});

test("avoids existing IDs and is idempotent", () => {
  const original = view([
    el("span", { id: "picker-new-window-1" }, "Existing"),
    el("span", { id: "hint", hidden: true }, "Helpful detail"),
    el(
      "a",
      { href: "https://example.test/", "aria-describedby": "hint" },
      "Visit",
    ),
  ]);
  const once = disclosePickerNewWindowLinks(original);
  const twice = disclosePickerNewWindowLinks(once);
  assert.deepEqual(twice, once);
  const link = once.body[2];
  assert.equal(link.attrs["aria-describedby"], "hint picker-new-window-2");
  assert.deepEqual(accessibilityProblems(once), []);
});

test("leaves button-only views unchanged", () => {
  const original = view([el("button", { type: "button" }, "Continue")]);
  assert.deepEqual(disclosePickerNewWindowLinks(original), original);
});
