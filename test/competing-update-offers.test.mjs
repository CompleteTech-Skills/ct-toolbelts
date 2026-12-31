import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
} from "../packages/picker/src/update-belt-screen.ts";

const COMMIT = "a".repeat(40);

function skill(name) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function parse(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function options(root) {
  return {
    root,
    read: (text, origin) => {
      const result = parse(text, origin);
      return result.ok
        ? {
            ok: true,
            belt: { name: result.belt.name, version: result.belt.version },
          }
        : result;
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
}

async function setup(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "competing-update-offers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function answer(choice, name) {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    ...(name === undefined ? {} : { name: [name] }),
  };
}

for (const winner of ["first", "second"]) {
  test(`competing update offers let the ${winner} offer win and save the loser separately`, async (t) => {
    const root = await setup(t);
    const firstLibrary = openBeltLibrary(options(root));
    const secondLibrary = openBeltLibrary(options(root));
    const original = {
      format_version: 1,
      name: "shared-belt",
      version: "1.2.3",
      description: "A shared starting belt.",
      license: "CC-BY-4.0",
      tasks: ["check a website"],
      category: "testing-and-quality",
      items: [skill("site-check")],
    };
    const initial = await firstLibrary.put(
      JSON.stringify(original, null, 2),
      "imported",
    );
    assert.equal(initial.status, "stored");
    if (initial.status !== "stored") return;

    const storedBelt = parse(initial.entry.text, initial.entry.origin);
    assert.equal(storedBelt.ok, true);
    if (!storedBelt.ok) return;
    const firstAddition = skill("link-audit");
    const secondAddition = skill("accessibility-check");
    const firstOffer = offerBeltUpdate(initial.entry, storedBelt.belt, [
      firstAddition,
    ]);
    const secondOffer = offerBeltUpdate(initial.entry, storedBelt.belt, [
      secondAddition,
    ]);
    assert.ok(firstOffer);
    assert.ok(secondOffer);
    if (!firstOffer || !secondOffer) return;

    const winningOffer = winner === "first" ? firstOffer : secondOffer;
    const losingOffer = winner === "first" ? secondOffer : firstOffer;
    const winningAddition = winner === "first" ? firstAddition : secondAddition;
    const losingAddition = winner === "first" ? secondAddition : firstAddition;
    const winningLibrary = winner === "first" ? firstLibrary : secondLibrary;
    const losingLibrary = winner === "first" ? secondLibrary : firstLibrary;

    const won = await submitUpdateBelt(
      winningOffer,
      storedBelt.belt,
      answer("update"),
      winningLibrary,
    );
    const stale = await submitUpdateBelt(
      losingOffer,
      storedBelt.belt,
      answer("update"),
      losingLibrary,
    );
    assert.equal(won.result.status, "updated");
    assert.equal(won.requiresFreshOffer, false);
    assert.equal(stale.result.status, "changed");
    assert.equal(stale.requiresFreshOffer, true);
    assert.match(renderPage(stale.view), /fresh .*offer/i);

    const current = await losingLibrary.get(initial.entry.id);
    assert.ok(current);
    assert.equal(current.version, "1.3.0");
    const currentBelt = parse(current.text, current.origin);
    assert.equal(currentBelt.ok, true);
    if (!currentBelt.ok) return;
    assert.deepEqual(
      currentBelt.belt.items.map((item) => item.name).sort(),
      ["site-check", winningAddition.name].sort(),
    );

    const freshOffer = offerBeltUpdate(current, currentBelt.belt, [
      losingAddition,
    ]);
    assert.ok(freshOffer);
    if (!freshOffer) return;
    const saved = await submitUpdateBelt(
      freshOffer,
      currentBelt.belt,
      answer("save-as-new", "shared-belt-plus"),
      losingLibrary,
    );
    assert.equal(saved.result.status, "saved");
    if (saved.result.status !== "saved") return;

    const winnerAfterSave = await winningLibrary.get(initial.entry.id);
    assert.ok(winnerAfterSave);
    assert.equal(winnerAfterSave.version, "1.3.0");
    assert.equal(winnerAfterSave.text, current.text);
    const separateCopy = await winningLibrary.get(saved.result.entry.id);
    assert.ok(separateCopy);
    assert.notEqual(separateCopy.id, initial.entry.id);
    assert.equal(separateCopy.name, "shared-belt-plus");
    assert.equal(separateCopy.version, "1.0.0");
    const copyBelt = parse(separateCopy.text, separateCopy.origin);
    assert.equal(copyBelt.ok, true);
    if (!copyBelt.ok) return;
    assert.deepEqual(
      copyBelt.belt.items.map((item) => item.name).sort(),
      ["site-check", winningAddition.name, losingAddition.name].sort(),
    );
  });
}
