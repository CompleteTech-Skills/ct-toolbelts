import test from "node:test";
import assert from "node:assert/strict";
import { createProviderRegroupQuestionContinuity } from "../packages/picker/src/provider-regroup-question-continuity.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const decision = {
  outcome: "approval-required",
  reason: "Review supplied facts",
  requiresHumanApproval: true,
};
const item = (id, provider, overrides = {}) => ({
  id,
  kind: overrides.kind ?? "skill",
  name: overrides.name ?? id,
  version: overrides.version ?? "1.0.0",
  provider,
  trust: overrides.trust ?? "Community",
  flags: overrides.flags ?? [],
  decision,
  ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
});
const request = (items, requestId = "request-1") => ({
  requestId,
  belt: "sample",
  items,
});
const select = (id, requestId = "request-1") => ({
  action: ["provider-regroup-question-select"],
  request: [requestId],
  item: [id],
});

test("provider regrouping keeps the exact selected question and reports supplied metadata changes", () => {
  const navigation = createProviderRegroupQuestionContinuity(
    request([
      item("skill-a", "Alpha", {
        name: "check",
        version: "1.0",
        trust: "Known",
        flags: ["review"],
      }),
      item("skill-b", "Beta", { name: "other" }),
    ]),
  );
  navigation.handle(select("skill-a"));
  navigation.refresh(
    request(
      [
        item("skill-a", "Provider not known", {
          name: "check",
          version: "2.0",
          trust: "Unverified",
          flags: ["network"],
        }),
        item("skill-b", "Beta", { name: "other" }),
      ],
      "request-2",
    ),
  );
  const state = navigation.state();
  assert.equal(state.selectedId, "skill-a");
  assert.match(state.message, /moved from Alpha to Provider not known/);
  assert.match(state.message, /version changed from 1.0 to 2.0/);
  assert.match(state.message, /trust changed from Known to Unverified/);
  assert.match(state.message, /flags changed to network/);
  assert.match(renderPage(state.view), /skill: check/);
});

test("a named provider matching the fallback label remains a distinct group and question", () => {
  const navigation = createProviderRegroupQuestionContinuity(
    request([
      item("unknown", null, { name: "same" }),
      item("named", "Provider not known", { name: "same" }),
    ]),
  );
  assert.deepEqual(
    navigation.state().questions.map((question) => question.id),
    ["named", "unknown"],
  );
  navigation.handle(select("unknown"));
  navigation.refresh(
    request([
      item("unknown", "Provider not known", { name: "same" }),
      item("named", "Provider not known", { name: "same" }),
    ]),
  );
  assert.equal(navigation.state().selectedId, "unknown");
  assert.match(
    navigation.state().message,
    /moved from Provider not known \(unknown publisher\) to Provider not known \(named provider\)/,
  );
});

test("when the selected question leaves, choose the next surviving prior question then the previous one", () => {
  const navigation = createProviderRegroupQuestionContinuity(
    request([item("a", "Alpha"), item("b", "Beta"), item("c", "Gamma")]),
  );
  navigation.handle(select("b"));
  navigation.refresh(request([item("a", "Alpha"), item("c", "Gamma")]));
  assert.equal(navigation.state().selectedId, "c");
  assert.match(
    navigation.state().message,
    /left the outstanding questions; moved to skill c/,
  );
  navigation.handle(select("c", "request-2"));
  navigation.refresh(request([item("a", "Alpha")], "request-3"));
  assert.equal(navigation.state().selectedId, "a");
  assert.match(navigation.state().message, /moved to skill a/);
});

test("namesake tools use stable identities and an empty refresh clears selection", () => {
  const navigation = createProviderRegroupQuestionContinuity(
    request([
      item("tool-one", "Alpha", { kind: "tool", name: "lookup" }),
      item("tool-two", "Beta", { kind: "tool", name: "lookup" }),
    ]),
  );
  navigation.handle(select("tool-two"));
  navigation.refresh(
    request(
      [item("tool-two", "Gamma", { kind: "tool", name: "lookup" })],
      "request-2",
    ),
  );
  assert.equal(navigation.state().selectedId, "tool-two");
  assert.match(navigation.state().message, /moved from Beta to Gamma/);
  navigation.refresh(request([], "request-3"));
  assert.equal(navigation.state().selectedId, null);
  assert.match(
    navigation.state().message,
    /left the outstanding questions; no questions remain/,
  );
  assert.match(
    renderPage(navigation.view()),
    /No open approval questions remain/,
  );
});

test("renders version, trust and flags, and selection actions do not submit decisions", () => {
  const navigation = createProviderRegroupQuestionContinuity(
    request([
      item("tool", "Alpha", {
        kind: "tool",
        name: "read_data",
        version: "sha256:abc",
        trust: "Verified",
        flags: ["network"],
      }),
    ]),
  );
  const html = renderPage(navigation.view());
  assert.match(html, /sha256:abc/);
  assert.match(html, /Verified/);
  assert.match(html, /network/);
  assert.match(html, /provider-regroup-question-select/);
  assert.doesNotMatch(html, /approve|refuse|decision/i);
});
