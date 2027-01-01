import test from "node:test";
import assert from "node:assert/strict";
import {
  decisionModelView,
  isTurnOffRequest,
  readModelConsent,
} from "../packages/picker/src/decision-model-view.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const receiver = {
  id: "fixture-receiver",
  name: "Fixture model",
  host: "model.invalid",
};
const shortlist = [
  {
    kind: "skill",
    name: "shared-helper",
    description: "Public helper description",
    visibility: "public",
  },
  {
    kind: "skill",
    name: "shared-helper",
    description: "Private helper description",
    visibility: "private",
  },
  {
    kind: "belt",
    name: "private-belt",
    description: "Private belt description",
    visibility: "private",
  },
];

function example(allowPrivate, candidates = shortlist) {
  return {
    job: "Find a helper for this fixture",
    options: candidates
      .filter((candidate) => allowPrivate || candidate.visibility === "public")
      .map(({ visibility: _visibility, ...option }) => option),
  };
}

function formFor(view) {
  return view.body.find(
    (node) => typeof node !== "string" && node.tag === "form",
  );
}

function valuesFromForm(form, checked = []) {
  const values = {};
  function collect(nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "input") {
        const { name, value, type } = node.attrs;
        if (typeof name === "string" && typeof value === "string") {
          if (type !== "checkbox" || checked.includes(name)) {
            (values[name] ??= []).push(value);
          }
        }
      }
      collect(node.children);
    }
  }
  collect(form.children);
  return values;
}

function disclosure({ on = false, allowPrivate = false, candidates } = {}) {
  return decisionModelView({
    receiver,
    on,
    allowPrivate,
    hosted: true,
    example: example(allowPrivate, candidates),
    usage: null,
  });
}

test("decision model disclosure keeps example scope current and requires fresh private consent after off", () => {
  const publicDisclosure = disclosure();
  const publicHtml = renderNodes(publicDisclosure.body);
  assert.match(publicHtml, /shared-helper — Public helper description/);
  assert.doesNotMatch(publicHtml, /Private helper description|private-belt/);
  assert.match(publicHtml, /Not used yet/);

  const publicForm = formFor(publicDisclosure);
  const publicConsent = readModelConsent(
    valuesFromForm(publicForm, ["agree"]),
    receiver,
  );
  assert.deepEqual(publicConsent, { ok: true, allowPrivate: false });

  const privateConsent = readModelConsent(
    valuesFromForm(publicForm, ["agree", "private"]),
    receiver,
  );
  assert.deepEqual(privateConsent, { ok: true, allowPrivate: true });

  const privateDisclosure = disclosure({
    on: true,
    allowPrivate: privateConsent.allowPrivate,
  });
  const privateHtml = renderNodes(privateDisclosure.body);
  assert.match(privateHtml, /Also sending private skills and belts/);
  assert.match(privateHtml, /shared-helper — Public helper description/);
  assert.match(privateHtml, /shared-helper — Private helper description/);
  assert.match(privateHtml, /private-belt — Private belt description/);
  assert.match(privateHtml, /Not used yet/);
  assert.ok(isTurnOffRequest(valuesFromForm(formFor(privateDisclosure))));

  const allPrivate = [
    {
      kind: "skill",
      name: "private-only-helper",
      description: "Private only description",
      visibility: "private",
    },
  ];
  const emptyPublicDisclosure = disclosure({ candidates: allPrivate });
  const emptyPublicHtml = renderNodes(emptyPublicDisclosure.body);
  assert.doesNotMatch(
    emptyPublicHtml,
    /private-only-helper|Private only description/,
  );
  assert.match(emptyPublicHtml, /Not used yet/);
  const allPrivateIncluded = disclosure({
    on: true,
    allowPrivate: true,
    candidates: allPrivate,
  });
  assert.match(
    renderNodes(allPrivateIncluded.body),
    /private-only-helper — Private only description/,
  );

  // The view layer has no turn-off handler. Model the returned off view with
  // the old private choice still present and public-only example data; the
  // private checkbox must still start unchecked.
  const returnedDisclosure = decisionModelView({
    receiver,
    on: false,
    allowPrivate: true,
    hosted: true,
    example: example(false),
    usage: null,
  });
  const returnedHtml = renderNodes(returnedDisclosure.body);
  assert.match(returnedHtml, /Also send private skills and belts/);
  assert.match(returnedHtml, /shared-helper — Public helper description/);
  assert.doesNotMatch(returnedHtml, /Private helper description|private-belt/);
  assert.doesNotMatch(returnedHtml, /\bchecked\b/);

  const returnedConsent = readModelConsent(
    valuesFromForm(formFor(returnedDisclosure), ["agree"]),
    receiver,
  );
  assert.deepEqual(returnedConsent, { ok: true, allowPrivate: false });

  const freshlySelected = readModelConsent(
    valuesFromForm(formFor(returnedDisclosure), ["agree", "private"]),
    receiver,
  );
  assert.deepEqual(freshlySelected, { ok: true, allowPrivate: true });
});
