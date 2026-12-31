import test from "node:test";
import assert from "node:assert/strict";
import { auditPickerFieldsetLegends } from "../packages/picker/src/picker-fieldset-legend-audit.ts";
import { approvalScopeFormView } from "../packages/picker/src/approval-scope-form.ts";
import { serverOfferDetailsView } from "../packages/picker/src/server-offer-details.ts";
import { el, renderPage } from "../packages/picker/src/picker-view.ts";

const view = (...body) => ({
  title: "Audit fixture",
  body,
  announcement: null,
});
const radio = (name, label) =>
  el("label", {}, label, el("input", { type: "radio", name }));
const fieldset = (name, ...children) =>
  el("fieldset", {}, el("legend", {}, name), ...children);

test("audits approval and server offer forms and preserves rendered associations", () => {
  const approval = approvalScopeFormView({
    reviewId: "review-1",
    scope: "belt",
    subjectId: "belt:one",
    subjectName: "Example belt",
    current: null,
  });
  const offers = serverOfferDetailsView(
    {
      present: [],
      blocked: [],
      offers: [
        {
          server: "docs",
          tools: ["read"],
          kind: "runs-program",
          package: "docs",
          version: "1.0.0",
          command: ["npx", "docs"],
        },
        {
          server: "search",
          tools: ["find"],
          kind: "runs-program",
          package: "search",
          version: "1.0.0",
          command: ["npx", "search"],
        },
      ],
    },
    { choices: [] },
  );

  assert.deepEqual(
    auditPickerFieldsetLegends([
      { name: "approval form", view: approval },
      { name: "server offer form", view: offers },
    ]),
    [],
  );

  const approvalHtml = renderPage(approval);
  assert.match(
    approvalHtml,
    /<fieldset><legend>Approval for this belt<\/legend>/,
  );
  assert.match(
    approvalHtml,
    /<label for="approval-belt-one-time">One time<\/label>/,
  );
  const offersHtml = renderPage(offers);
  assert.match(offersHtml, /<fieldset><legend>Offer 1: docs<\/legend>/);
  assert.match(offersHtml, /<fieldset><legend>Offer 2: search<\/legend>/);
  assert.match(offersHtml, /name="offer-0"/);
  assert.match(offersHtml, /name="offer-1"/);
});

test("keeps nested repeated choices in their own named groups despite duplicate option labels", () => {
  const candidate = view(
    fieldset(
      "Outer question",
      fieldset("First item", radio("first", "Yes"), radio("first", "No")),
      fieldset("Second item", radio("second", "Yes"), radio("second", "No")),
    ),
  );
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "nested", view: candidate }]),
    [],
  );
});

test("reports the view and each repeated control group with no meaningful group name", () => {
  const candidate = view(
    el(
      "form",
      {},
      el(
        "fieldset",
        {},
        el("legend", {}, "  "),
        radio("choice", "Same"),
        radio("choice", "Same"),
      ),
      el(
        "fieldset",
        { "aria-labelledby": "empty-name" },
        radio("other", "A"),
        radio("other", "B"),
      ),
      el("fieldset", {}, radio("third", "A"), radio("third", "B")),
      el("span", { id: "empty-name" }, " \n "),
    ),
  );
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "fixture view", view: candidate }]),
    [
      {
        view: "fixture view",
        controlGroup: "choice",
        reason: "empty-group-name",
      },
      {
        view: "fixture view",
        controlGroup: "other",
        reason: "empty-group-name",
      },
      {
        view: "fixture view",
        controlGroup: "third",
        reason: "missing-group-name",
      },
    ],
  );
});

test("accepts a fieldset ARIA name and ignores independently named standalone controls", () => {
  const candidate = view(
    el(
      "fieldset",
      { "aria-label": "Delivery method" },
      radio("delivery", "Home"),
      radio("delivery", "Pickup"),
    ),
    el("input", {
      type: "radio",
      name: "standalone-a",
      "aria-label": "Accept terms",
    }),
    el("input", {
      type: "radio",
      name: "standalone-b",
      "aria-labelledby": "standalone-name",
    }),
    el("span", { id: "standalone-name" }, "Decline terms"),
  );
  assert.deepEqual(
    auditPickerFieldsetLegends([{ name: "named", view: candidate }]),
    [],
  );
});
