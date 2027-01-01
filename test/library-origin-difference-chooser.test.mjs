import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  createLibraryOriginDifferenceChooser,
  LIBRARY_ORIGIN_BACK_ACTION,
  LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
  LIBRARY_ORIGIN_CANCEL_ACTION,
  LIBRARY_ORIGIN_SELECT_ACTION,
} from "../packages/picker/src/library-origin-difference-chooser.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function makeBeltYaml({
  name = "sample-belt",
  version = "1.0.0",
  description,
  license,
  category,
  tasks,
  items,
} = {}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (description !== undefined) lines.push(`description: ${description}`);
  if (license !== undefined) lines.push(`license: ${license}`);
  if (category !== undefined) lines.push(`category: ${category}`);
  if (tasks !== undefined) {
    if (tasks.length === 0) {
      lines.push("tasks: []");
    } else {
      lines.push("tasks:");
      for (const task of tasks) lines.push(`  - ${task}`);
    }
  }
  const skillItems = items ?? [
    {
      name: "alpha",
      repo: "github.com/example/skills",
      path: "skills/alpha",
      commit: COMMIT_A,
    },
  ];
  lines.push("items:");
  for (const item of skillItems) {
    lines.push("  - kind: skill");
    lines.push(`    name: ${item.name}`);
    lines.push(`    repo: ${item.repo}`);
    lines.push(`    path: ${item.path}`);
    lines.push(`    commit: ${item.commit}`);
    if (item.found_on !== undefined) {
      lines.push("    found_on:");
      for (const src of item.found_on) lines.push(`      - ${src}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function formValues(html, action, matchText) {
  const forms = [...html.matchAll(/<form[^>]*>([\s\S]*?)<\/form>/g)];
  for (const match of forms) {
    const inner = match[1];
    if (!inner.includes(`name="action" value="${action}"`)) continue;
    if (matchText !== undefined && !inner.includes(matchText)) continue;
    const values = {};
    for (const input of inner.matchAll(
      /<input\b[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g,
    )) {
      (values[input[1]] ??= []).push(input[2]);
    }
    return values;
  }
  assert.fail(
    `form for action "${action}"${matchText ? ` matching "${matchText}"` : ""} not found`,
  );
}

async function withTempLibrary(run) {
  const rawDir = await mkdtemp(join(tmpdir(), "ct-origin-diff-"));
  const dir = await realpath(rawDir);
  let tick = Date.parse("2026-12-30T10:00:00.000Z");
  const nextNow = () => {
    const current = new Date(tick);
    tick += 1000;
    return current;
  };
  const writer = openBeltLibrary({ root: dir, read: readBelt, now: nextNow });
  const reader = openBeltLibrary({ root: dir, read: readBelt, now: nextNow });
  try {
    await run({ dir, writer, reader });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function rawRecordBytes(dir, id) {
  return readFile(join(dir, `${id}.json`), "utf8");
}

test("inspects reordered tasks and missing optional fields via two independent handles without rewriting", async () => {
  await withTempLibrary(async ({ dir, writer, reader }) => {
    const savedYaml = makeBeltYaml({
      tasks: ["build a site", "check links"],
    });
    const importedYaml = makeBeltYaml({
      description: "Imported description",
      license: "MIT",
      category: "testing-and-quality",
      tasks: ["check links", "build a site"],
    });

    const putSaved = await writer.put(savedYaml, "saved");
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const savedBytesBefore = await rawRecordBytes(dir, putSaved.entry.id);
    const importedBytesBefore = await rawRecordBytes(dir, putImported.entry.id);

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    assert.match(initialHtml, /Saved copy:.*sample-belt/);
    assert.match(initialHtml, /Imported copy:.*sample-belt/);
    assert.match(initialHtml, /Inspect metadata differences/);

    const inspectValues = formValues(
      initialHtml,
      LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
    );
    const inspected = await chooser.submit(inspectValues);
    assert.equal(inspected.status, "inspecting");
    assert.equal(inspected.delta.status, "different");

    const byField = new Map(
      inspected.delta.differences.map((d) => [d.field, d]),
    );
    assert.equal(byField.get("description")?.kind, "added");
    assert.equal(byField.get("license")?.kind, "added");
    assert.equal(byField.get("category")?.kind, "added");
    assert.equal(byField.get("tasks")?.kind, "reordered");

    const diffHtml = renderPage(inspected.view);
    assert.match(diffHtml, /description/i);
    assert.match(diffHtml, /license/i);
    assert.match(diffHtml, /category/i);
    assert.match(diffHtml, /reordered/i);
    assert.match(diffHtml, /Imported description/);

    // Verify neither file was rewritten or had provenance written to YAML.
    assert.equal(
      await rawRecordBytes(dir, putSaved.entry.id),
      savedBytesBefore,
    );
    assert.equal(
      await rawRecordBytes(dir, putImported.entry.id),
      importedBytesBefore,
    );
    assert.doesNotMatch(putSaved.entry.text, /\borigin:/i);
    assert.doesNotMatch(putImported.entry.text, /\borigin:/i);

    // Choose imported copy and verify exact origin and bytes.
    const chooseImported = formValues(
      diffHtml,
      LIBRARY_ORIGIN_SELECT_ACTION,
      "Use Imported copy",
    );
    const selected = await chooser.submit(chooseImported);
    assert.equal(selected.status, "selected");
    assert.equal(selected.origin, "imported");
    assert.equal(selected.entry.origin, "imported");
    assert.equal(selected.entry.text, importedYaml);
    assert.equal(selected.textSha256, sha256(importedYaml));

    // Also verify files remain unchanged after selection.
    assert.equal(
      await rawRecordBytes(dir, putSaved.entry.id),
      savedBytesBefore,
    );
    assert.equal(
      await rawRecordBytes(dir, putImported.entry.id),
      importedBytesBefore,
    );
  });
});

test("Back rereads both revisions and keeps comparison valid when unchanged", async () => {
  await withTempLibrary(async ({ writer, reader }) => {
    const savedYaml = makeBeltYaml({ description: "Saved desc" });
    const importedYaml = makeBeltYaml({ description: "Imported desc" });

    const putSaved = await writer.put(savedYaml, "saved");
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    const inspected = await chooser.submit(
      formValues(initialHtml, LIBRARY_ORIGIN_INSPECT_DIFF_ACTION),
    );
    assert.equal(inspected.status, "inspecting");

    const diffHtml = renderPage(inspected.view);
    const backValues = formValues(diffHtml, LIBRARY_ORIGIN_BACK_ACTION);
    const returned = await chooser.submit(backValues);
    assert.equal(returned.status, "review");
    assert.equal(returned.invalidated, false);
    assert.equal(returned.reason, null);
    assert.ok(returned.pair);
  });
});

test("Back invalidates the comparison when description changes with the same version label", async () => {
  await withTempLibrary(async ({ writer, reader }) => {
    const savedYaml = makeBeltYaml({
      version: "1.0.0",
      description: "Initial saved description",
    });
    const importedYaml = makeBeltYaml({
      version: "1.0.0",
      description: "Imported description",
    });

    const putSaved = await writer.put(savedYaml, "saved");
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    const inspected = await chooser.submit(
      formValues(initialHtml, LIBRARY_ORIGIN_INSPECT_DIFF_ACTION),
    );
    assert.equal(inspected.status, "inspecting");
    const diffHtml = renderPage(inspected.view);
    const backValues = formValues(diffHtml, LIBRARY_ORIGIN_BACK_ACTION);
    const staleSelectValues = formValues(
      diffHtml,
      LIBRARY_ORIGIN_SELECT_ACTION,
      "Use Saved copy",
    );

    // Mutate saved description via independent writer handle, keeping version 1.0.0.
    const updatedSavedYaml = makeBeltYaml({
      version: "1.0.0",
      description: "Updated saved description",
    });
    const replaced = await writer.replaceIfUnchanged(
      putSaved.entry.id,
      savedYaml,
      updatedSavedYaml,
      "saved",
    );
    assert.equal(replaced.status, "stored");

    // Stale selection must be rejected.
    const rejectedSelect = await chooser.submit(staleSelectValues);
    assert.equal(rejectedSelect.status, "review");
    assert.equal(rejectedSelect.invalidated, true);

    // Back must reread both revisions and invalidate the open comparison.
    const backResult = await chooser.submit(backValues);
    assert.equal(backResult.status, "review");
    assert.equal(backResult.invalidated, true);
    const backHtml = renderPage(backResult.view);
    assert.match(backHtml, /changed/i);

    // Reinspecting sees the new description and allows selecting the new bytes.
    const reinspected = await chooser.submit(
      formValues(backHtml, LIBRARY_ORIGIN_INSPECT_DIFF_ACTION),
    );
    assert.equal(reinspected.status, "inspecting");
    const reinspectedHtml = renderPage(reinspected.view);
    assert.match(reinspectedHtml, /Updated saved description/);

    const finalSelect = await chooser.submit(
      formValues(
        reinspectedHtml,
        LIBRARY_ORIGIN_SELECT_ACTION,
        "Use Saved copy",
      ),
    );
    assert.equal(finalSelect.status, "selected");
    assert.equal(finalSelect.origin, "saved");
    assert.equal(finalSelect.entry.text, updatedSavedYaml);
    assert.equal(finalSelect.textSha256, sha256(updatedSavedYaml));
  });
});

test("unreadable library record blocks inspection and selection", async () => {
  await withTempLibrary(async ({ dir, writer, reader }) => {
    const putSaved = await writer.put(makeBeltYaml(), "saved");
    const putImported = await writer.put(
      makeBeltYaml({ description: "Imported" }),
      "imported",
    );
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    const inspectValues = formValues(
      initialHtml,
      LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
    );

    // Corrupt a library record file on disk so list() reports unreadable.
    await writeFile(
      join(dir, `${"0".repeat(64)}.json`),
      "{not valid json",
      "utf8",
    );

    const blockedPage = await chooser.page();
    assert.match(blockedPage, /could not be read/i);
    assert.doesNotMatch(
      blockedPage,
      new RegExp(`value="${LIBRARY_ORIGIN_INSPECT_DIFF_ACTION}"`),
    );

    const blockedInspect = await chooser.submit(inspectValues);
    assert.equal(blockedInspect.status, "review");
    assert.equal(blockedInspect.invalidated, true);
    assert.match(renderPage(blockedInspect.view), /could not be read/i);
  });
});

test("unreadable YAML content returned by reader prevents selection", async () => {
  const saved = {
    id: "saved-id",
    origin: "saved",
    storedAt: "2026-12-30T10:00:00.000Z",
    name: "sample-belt",
    version: "1.0.0",
    text: makeBeltYaml({ description: "Valid saved" }),
  };
  const imported = {
    id: "imported-id",
    origin: "imported",
    storedAt: "2026-12-30T10:01:00.000Z",
    name: "sample-belt",
    version: "1.0.0",
    text: "not: [valid yaml",
  };
  const reader = {
    async list() {
      return { entries: [saved, imported], unreadable: [] };
    },
  };

  const chooser = createLibraryOriginDifferenceChooser(saved, reader);
  const initialHtml = await chooser.page();
  const inspectValues = formValues(
    initialHtml,
    LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
  );
  const inspected = await chooser.submit(inspectValues);
  assert.equal(inspected.status, "inspecting");
  assert.equal(inspected.delta.status, "unreadable");

  const diffHtml = renderPage(inspected.view);
  assert.match(diffHtml, /unreadable/i);
  assert.doesNotMatch(
    diffHtml,
    new RegExp(`value="${LIBRARY_ORIGIN_SELECT_ACTION}"`),
  );

  // Forged select submission must also be denied.
  const forged = await chooser.submit({
    ...inspectValues,
    action: [LIBRARY_ORIGIN_SELECT_ACTION],
    candidateId: [imported.id],
    candidateOrigin: [imported.origin],
    candidateStoredAt: [imported.storedAt],
    candidateName: [imported.name],
    candidateVersion: [imported.version],
    candidateTextSha256: [sha256(imported.text)],
  });
  assert.equal(forged.status, "review");
  assert.equal(forged.invalidated, true);
});

test("reports ambiguous skill commit difference clearly during inspection", async () => {
  await withTempLibrary(async ({ writer, reader }) => {
    const savedYaml = makeBeltYaml({
      items: [
        {
          name: "alpha",
          repo: "github.com/example/skills",
          path: "skills/alpha",
          commit: COMMIT_A,
        },
      ],
    });
    const importedYaml = makeBeltYaml({
      items: [
        {
          name: "alpha",
          repo: "github.com/example/skills",
          path: "skills/alpha",
          commit: COMMIT_B,
        },
      ],
    });

    const putSaved = await writer.put(savedYaml, "saved");
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    const inspected = await chooser.submit(
      formValues(initialHtml, LIBRARY_ORIGIN_INSPECT_DIFF_ACTION),
    );
    assert.equal(inspected.status, "inspecting");
    assert.equal(inspected.delta.status, "ambiguous");
    assert.match(renderPage(inspected.view), /ambiguous/i);
  });
});

test("cancellation succeeds even when the library is unreadable", async () => {
  const failingReader = {
    async list() {
      throw new Error("disk error");
    },
  };
  const selected = {
    id: "saved-id",
    origin: "saved",
    storedAt: "2026-12-30T10:00:00.000Z",
    name: "sample-belt",
    version: "1.0.0",
    text: makeBeltYaml(),
  };

  const chooser = createLibraryOriginDifferenceChooser(selected, failingReader);
  const html = await chooser.page();
  assert.match(html, /could not be read/i);

  const cancelled = await chooser.submit(
    formValues(html, LIBRARY_ORIGIN_CANCEL_ACTION),
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(renderPage(cancelled.view), /No copy selected/);
});

test("handles CRLF YAML line endings and large copies under picker body limit", async () => {
  await withTempLibrary(async ({ writer, reader }) => {
    const savedYaml = makeBeltYaml({
      description: `Line ${"x".repeat(400)}`,
    }).replaceAll("\n", "\r\n");
    const importedYaml = makeBeltYaml({
      description: `Line ${"y".repeat(400)}`,
    }).replaceAll("\n", "\r\n");

    const putSaved = await writer.put(savedYaml, "saved");
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putSaved.status, "stored");
    assert.equal(putImported.status, "stored");

    const chooser = createLibraryOriginDifferenceChooser(
      putSaved.entry,
      reader,
    );
    const initialHtml = await chooser.page();
    const inspectValues = formValues(
      initialHtml,
      LIBRARY_ORIGIN_INSPECT_DIFF_ACTION,
    );
    const body = new URLSearchParams(
      Object.entries(inspectValues).flatMap(([k, vals]) =>
        vals.map((v) => [k, v]),
      ),
    ).toString();
    assert.ok(Buffer.byteLength(body) < 65_536);

    const inspected = await chooser.submit(inspectValues);
    assert.equal(inspected.status, "inspecting");
    assert.equal(inspected.delta.status, "different");
  });
});

test("falls back to selection screen when only the alternative copy remains", async () => {
  await withTempLibrary(async ({ writer, reader }) => {
    const savedYaml = makeBeltYaml({ description: "Saved" });
    const importedYaml = makeBeltYaml({ description: "Imported" });
    const putImported = await writer.put(importedYaml, "imported");
    assert.equal(putImported.status, "stored");

    const missingSaved = {
      id: "0".repeat(64),
      origin: "saved",
      storedAt: "2026-12-30T09:00:00.000Z",
      name: "sample-belt",
      version: "1.0.0",
      text: savedYaml,
    };

    const chooser = createLibraryOriginDifferenceChooser(missingSaved, reader);
    const html = await chooser.page();
    assert.match(html, /no longer available/i);
    const selectValues = formValues(html, LIBRARY_ORIGIN_SELECT_ACTION);
    const result = await chooser.submit(selectValues);
    assert.equal(result.status, "selected");
    assert.equal(result.origin, "imported");
    assert.equal(result.entry.text, importedYaml);
    assert.equal(result.textSha256, sha256(importedYaml));
  });
});
