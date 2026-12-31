import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { nodePinFile, openPinStore } from "../packages/core/src/pin-store.ts";
import { createPinManagementScreen } from "../packages/picker/src/pin-management-screen.ts";

const BELT = "team/review";
const PRIMARY_AGENT = "claude-code";
const SECOND_AGENT = "codex";

function lexicallyEquivalentPath(dir) {
  const name = basename(dir);
  return `${dir}${sep}${sep}.${sep}..${sep}${name}${sep}${sep}.${sep}`;
}

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pinKey(belt, agent, project) {
  return JSON.stringify([belt, agent, project]);
}

function extractHiddenPinValues(html) {
  const values = [];
  const pattern = /name="pin" value="([^"]*)"/g;
  let match;
  while ((match = pattern.exec(html)) !== null) {
    values.push(match[1].replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
  }
  return values;
}

function reopenStore(settingsDir, project) {
  return openPinStore(nodePinFile(settingsDir, project));
}

async function readPersistedPins(settingsDir) {
  const raw = await readFile(join(settingsDir, "pins.json"), "utf8");
  const parsed = JSON.parse(raw);
  assert.equal(parsed.format, 1);
  return parsed.pins;
}

async function assertNoProjectWrites(projectDir) {
  assert.deepEqual(await readdir(projectDir), []);
}

async function readSessionLists(settingsDir, projectA, aliasA, projectB) {
  const storeA = reopenStore(settingsDir, projectA);
  const storeAlias = reopenStore(settingsDir, aliasA);
  const storeB = reopenStore(settingsDir, projectB);
  return {
    primaryA: await storeA.forSession(PRIMARY_AGENT, projectA),
    primaryAlias: await storeAlias.forSession(PRIMARY_AGENT, aliasA),
    secondA: await storeA.forSession(SECOND_AGENT, projectA),
    secondAlias: await storeAlias.forSession(SECOND_AGENT, aliasA),
    primaryB: await storeB.forSession(PRIMARY_AGENT, projectB),
    secondB: await storeB.forSession(SECOND_AGENT, projectB),
  };
}

async function withFixture(run) {
  const raw = await mkdtemp(join(tmpdir(), "ct-pin-alias-"));
  const root = await realpath(raw);
  const settingsDir = join(root, "settings");
  const projectA = join(root, "project-a");
  const projectB = join(root, "project-b");
  const aliasA = lexicallyEquivalentPath(projectA);

  await mkdir(projectA, { recursive: true });
  await mkdir(projectB, { recursive: true });

  assert.notEqual(aliasA, projectA);
  assert.equal(resolve(aliasA), projectA);

  try {
    return await run({ root, settingsDir, projectA, aliasA, projectB });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("pin via alias spelling, reopen and remove via normalized spelling, then reverse, preserving sibling and second-agent pins", async () => {
  await withFixture(async ({ settingsDir, projectA, aliasA, projectB }) => {
    const siblingPin = {
      belt: BELT,
      agent: PRIMARY_AGENT,
      project: projectB,
    };
    const secondAgentPin = {
      belt: BELT,
      agent: SECOND_AGENT,
      project: projectA,
    };
    const primaryPin = {
      belt: BELT,
      agent: PRIMARY_AGENT,
      project: projectA,
    };

    // Seed sibling project's same-named belt and second agent's independent pin.
    const siblingScreen = createPinManagementScreen(
      reopenStore(settingsDir, projectB),
      { belt: BELT, madeIn: PRIMARY_AGENT, project: projectB },
    );
    const savedSibling = await siblingScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(savedSibling.main, /Pin saved\./);

    const secondScreen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: BELT, madeIn: SECOND_AGENT, project: projectA },
    );
    const savedSecond = await secondScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(savedSecond.main, /Pin saved\./);

    assert.deepEqual(await readPersistedPins(settingsDir), [
      siblingPin,
      secondAgentPin,
    ]);
    assert.deepEqual(
      await readSessionLists(settingsDir, projectA, aliasA, projectB),
      {
        primaryA: [],
        primaryAlias: [],
        secondA: [BELT],
        secondAlias: [BELT],
        primaryB: [BELT],
        secondB: [],
      },
    );

    // 1. Pin through the management screen using the lexically equivalent alias path.
    const aliasScreen = createPinManagementScreen(
      reopenStore(settingsDir, aliasA),
      { belt: BELT, madeIn: PRIMARY_AGENT, project: aliasA },
    );
    const aliasPage = await aliasScreen.page();
    assert.ok(aliasPage.includes(`This project (${escapeHtml(projectA)})`));
    assert.ok(!aliasPage.includes(escapeHtml(aliasA)));

    const savedViaAlias = await aliasScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(savedViaAlias.main, /Pin saved\./);

    const expectedAll = [siblingPin, secondAgentPin, primaryPin];
    assert.deepEqual(await readPersistedPins(settingsDir), expectedAll);
    assert.deepEqual(
      await reopenStore(settingsDir, projectA).list(),
      expectedAll,
    );
    assert.deepEqual(
      await readSessionLists(settingsDir, projectA, aliasA, projectB),
      {
        primaryA: [BELT],
        primaryAlias: [BELT],
        secondA: [BELT],
        secondAlias: [BELT],
        primaryB: [BELT],
        secondB: [],
      },
    );

    // 2. Reopen under the normalized spelling and verify visible removal targets.
    const normalizedScreen = createPinManagementScreen(
      reopenStore(settingsDir, projectA),
      { belt: BELT, madeIn: PRIMARY_AGENT, project: projectA },
    );
    const normalizedHtml = await normalizedScreen.page();
    assert.ok(
      normalizedHtml.includes(
        `${BELT} — ${PRIMARY_AGENT} — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.ok(
      normalizedHtml.includes(
        `Unpin ${BELT} for ${PRIMARY_AGENT} (this project)`,
      ),
    );
    assert.ok(
      normalizedHtml.includes(
        `${BELT} — ${PRIMARY_AGENT} — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      normalizedHtml.includes(
        `Unpin ${BELT} for ${PRIMARY_AGENT} (other project: ${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      normalizedHtml.includes(
        `${BELT} — ${SECOND_AGENT} — this project (${escapeHtml(projectA)})`,
      ),
    );

    const normalizedHidden = extractHiddenPinValues(normalizedHtml);
    assert.deepEqual(normalizedHidden, [
      pinKey(BELT, PRIMARY_AGENT, projectB),
      pinKey(BELT, SECOND_AGENT, projectA),
      pinKey(BELT, PRIMARY_AGENT, projectA),
    ]);

    // Remove using the normalized spelling screen.
    const removedNormalized = await normalizedScreen.actions["pin-remove"]({
      pin: [normalizedHidden[2]],
    });
    assert.ok(
      removedNormalized.main.includes(
        `Unpinned ${BELT} — ${PRIMARY_AGENT} — this project (${escapeHtml(projectA)}).`,
      ),
    );

    assert.deepEqual(await readPersistedPins(settingsDir), [
      siblingPin,
      secondAgentPin,
    ]);
    assert.deepEqual(
      await readSessionLists(settingsDir, projectA, aliasA, projectB),
      {
        primaryA: [],
        primaryAlias: [],
        secondA: [BELT],
        secondAlias: [BELT],
        primaryB: [BELT],
        secondB: [],
      },
    );

    // 3. Pin again using the normalized spelling; saving again via alias stays idempotent.
    const resavedNormalized = await normalizedScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(resavedNormalized.main, /Pin saved\./);
    assert.deepEqual(await readPersistedPins(settingsDir), expectedAll);

    const resavedAlias = await aliasScreen.actions["pin-save"]({
      scope: ["project"],
    });
    assert.match(resavedAlias.main, /Pin saved\./);
    assert.deepEqual(await readPersistedPins(settingsDir), expectedAll);
    assert.deepEqual(
      await readSessionLists(settingsDir, projectA, aliasA, projectB),
      {
        primaryA: [BELT],
        primaryAlias: [BELT],
        secondA: [BELT],
        secondAlias: [BELT],
        primaryB: [BELT],
        secondB: [],
      },
    );

    // 4. Reopen under the alias spelling, inspect visible removal target, and remove.
    const reopenedAliasScreen = createPinManagementScreen(
      reopenStore(settingsDir, aliasA),
      { belt: BELT, madeIn: PRIMARY_AGENT, project: aliasA },
    );
    const reopenedAliasHtml = await reopenedAliasScreen.page();
    assert.ok(
      reopenedAliasHtml.includes(
        `${BELT} — ${PRIMARY_AGENT} — this project (${escapeHtml(projectA)})`,
      ),
    );
    assert.ok(
      reopenedAliasHtml.includes(
        `Unpin ${BELT} for ${PRIMARY_AGENT} (this project)`,
      ),
    );
    assert.ok(
      reopenedAliasHtml.includes(
        `${BELT} — ${PRIMARY_AGENT} — other project (${escapeHtml(projectB)})`,
      ),
    );
    assert.ok(
      reopenedAliasHtml.includes(
        `${BELT} — ${SECOND_AGENT} — this project (${escapeHtml(projectA)})`,
      ),
    );

    const aliasHidden = extractHiddenPinValues(reopenedAliasHtml);
    assert.deepEqual(aliasHidden, [
      pinKey(BELT, PRIMARY_AGENT, projectB),
      pinKey(BELT, SECOND_AGENT, projectA),
      pinKey(BELT, PRIMARY_AGENT, projectA),
    ]);

    const removedAlias = await reopenedAliasScreen.actions["pin-remove"]({
      pin: [aliasHidden[2]],
    });
    assert.ok(
      removedAlias.main.includes(
        `Unpinned ${BELT} — ${PRIMARY_AGENT} — this project (${escapeHtml(projectA)}).`,
      ),
    );

    assert.deepEqual(await readPersistedPins(settingsDir), [
      siblingPin,
      secondAgentPin,
    ]);
    assert.deepEqual(
      await readSessionLists(settingsDir, projectA, aliasA, projectB),
      {
        primaryA: [],
        primaryAlias: [],
        secondA: [BELT],
        secondAlias: [BELT],
        primaryB: [BELT],
        secondB: [],
      },
    );

    // Only pins.json exists in the temp settings folder, and project folders stay untouched.
    assert.deepEqual(await readdir(settingsDir), ["pins.json"]);
    await assertNoProjectWrites(projectA);
    await assertNoProjectWrites(projectB);
  });
});
