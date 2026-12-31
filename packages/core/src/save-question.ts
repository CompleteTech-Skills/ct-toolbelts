import type { PutResult } from "./belt-library.ts";
import type { BeltItem } from "./belt-reader.ts";
import { saveCandidateKey } from "./individual-save-candidates.ts";
import { mergeBeltItems } from "./merge-belt-items.ts";
import type { ItemRef, SessionEvent } from "./session-events.ts";

export type SaveCandidate = { ref: ItemRef; item: BeltItem };

export type SaveQuestionItem = {
  ref: ItemRef;
  label: string;
  checked: boolean;
  item: BeltItem;
};

export type SaveQuestion = {
  suggestedName: string;
  items: SaveQuestionItem[];
  choices: ["save", "not-now", "never-in-project"];
};

export type SaveAnswerResult =
  | { status: "saved"; id: string }
  | { status: "not-saved" }
  | { status: "opt-out" }
  | { status: "name-taken" }
  | { status: "invalid"; problems: readonly unknown[] };

const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const MAX_SUGGESTED_LENGTH = 40;

function selectionKey(ref: ItemRef): string {
  return `${ref.kind}\0${ref.id}`;
}

function itemLabel(item: BeltItem, skillLabel?: string): string {
  if (item.kind === "skill") return skillLabel ?? item.name;
  const tool = item.tools[0];
  return tool ? `${item.server}/${tool.name}` : item.server;
}

function skillLabels(
  candidates: readonly SaveCandidate[],
): Map<number, string> {
  const skills = candidates.flatMap((candidate, index) =>
    candidate.item.kind === "skill" ? [{ index, item: candidate.item }] : [],
  );
  const nameCounts = new Map<string, number>();
  const nameRepoCounts = new Map<string, number>();
  for (const { item } of skills) {
    nameCounts.set(item.name, (nameCounts.get(item.name) ?? 0) + 1);
    const key = `${item.name}\0${item.repo}`;
    nameRepoCounts.set(key, (nameRepoCounts.get(key) ?? 0) + 1);
  }

  const labels = new Map<number, string>();
  for (const { index, item } of skills) {
    if ((nameCounts.get(item.name) ?? 0) < 2) continue;
    const repoLabel = `${item.name} — ${item.repo}`;
    const label =
      (nameRepoCounts.get(`${item.name}\0${item.repo}`) ?? 0) > 1
        ? `${repoLabel}/${item.path}`
        : repoLabel;
    labels.set(index, label);
  }
  return labels;
}

function cloneItem(item: BeltItem): BeltItem {
  if (item.kind === "skill") {
    return item.found_on !== undefined
      ? { ...item, found_on: [...item.found_on] }
      : { ...item };
  }
  return {
    ...item,
    tools: item.tools.map((t) => ({
      name: t.name,
      fingerprint: t.fingerprint,
    })),
  };
}

function conflictingRows(rows: readonly SaveQuestionItem[]): boolean {
  const first = rows[0]?.item;
  if (!first || rows.length < 2) return false;

  if (first.kind === "skill") {
    return rows.some(
      ({ item }) =>
        item.kind !== "skill" ||
        item.name !== first.name ||
        item.repo !== first.repo ||
        item.path !== first.path ||
        item.commit !== first.commit,
    );
  }

  if (
    rows.some(
      ({ item }) =>
        item.kind !== "tool" ||
        item.server !== first.server ||
        item.package !== first.package ||
        item.url !== first.url,
    )
  ) {
    return true;
  }
  return (
    mergeBeltItems(
      [],
      rows.map(({ item }) => item),
    ).conflicts.length > 0
  );
}

function suggestName(job: string | undefined, takenNames: readonly string[]) {
  const words = job ? (job.toLowerCase().match(/[a-z0-9]+/g) ?? []) : [];
  const raw = words.join("-");
  const base =
    raw.slice(0, MAX_SUGGESTED_LENGTH).replace(/-+$/, "") || "my-belt";
  const taken = new Set(takenNames.map((n) => n.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const trimmed =
      base.slice(0, MAX_SUGGESTED_LENGTH - suffix.length).replace(/-+$/, "") ||
      "my-belt";
    const candidate = `${trimmed}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

export function buildSaveQuestion(o: {
  candidates: readonly SaveCandidate[];
  events: readonly SessionEvent[];
  job?: string;
  takenNames: readonly string[];
}): SaveQuestion {
  const used = new Set<string>();
  for (const event of o.events) {
    if (event.type === "use") used.add(saveCandidateKey(event.item));
  }
  const labels = skillLabels(o.candidates);
  return {
    suggestedName: suggestName(o.job, o.takenNames),
    items: o.candidates.map((candidate, index) => ({
      ref: { kind: candidate.ref.kind, id: candidate.ref.id },
      label: itemLabel(candidate.item, labels.get(index)),
      checked: used.has(saveCandidateKey(candidate.ref)),
      item: cloneItem(candidate.item),
    })),
    choices: ["save", "not-now", "never-in-project"],
  };
}

export async function answerSaveQuestion(
  q: SaveQuestion,
  answer: unknown,
  put: (text: string, origin: "saved") => Promise<PutResult>,
): Promise<SaveAnswerResult> {
  if (!answer || typeof answer !== "object" || Array.isArray(answer)) {
    return { status: "not-saved" };
  }
  const record = answer as Record<string, unknown>;
  if (record.choice === "not-now") return { status: "not-saved" };
  if (record.choice === "never-in-project") return { status: "opt-out" };
  if (record.choice !== "save") return { status: "not-saved" };

  const problems: string[] = [];
  const name = record.name;
  if (typeof name !== "string" || !VALID_NAME.test(name)) {
    problems.push("Invalid belt name.");
  }

  const selected = record.selected;
  const known = new Map<string, SaveQuestionItem[]>();
  for (const item of q.items) {
    const key = selectionKey(item.ref);
    const rows = known.get(key);
    if (rows) rows.push(item);
    else known.set(key, [item]);
  }

  const chosenItems: BeltItem[] = [];
  const seenRefs = new Set<string>();
  if (!Array.isArray(selected) || selected.length === 0) {
    problems.push("Select at least one item to save.");
  } else {
    for (const entry of selected) {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        typeof (entry as Record<string, unknown>).kind !== "string" ||
        typeof (entry as Record<string, unknown>).id !== "string"
      ) {
        problems.push("Invalid selected item reference.");
        continue;
      }
      const ref = entry as ItemRef;
      const key = selectionKey(ref);
      const matches = known.get(key);
      if (!matches) {
        problems.push(`Unknown selected item: ${ref.kind}:${ref.id}`);
        continue;
      }
      if (!seenRefs.has(key)) {
        seenRefs.add(key);
        if (conflictingRows(matches)) {
          problems.push(
            `Selected item ${ref.kind}:${ref.id} matches conflicting candidates. Refresh the list and select an unambiguous item.`,
          );
        } else {
          chosenItems.push(...matches.map((match) => match.item));
        }
      }
    }
  }

  if (problems.length > 0) return { status: "invalid", problems };

  const merged = mergeBeltItems([], chosenItems);
  if (merged.conflicts.length > 0) {
    return {
      status: "invalid",
      problems: merged.conflicts.map((label) => `Conflict: ${label}`),
    };
  }

  const text = JSON.stringify(
    {
      format_version: 1,
      name,
      version: "1.0.0",
      items: merged.items,
    },
    null,
    2,
  );

  const result = await put(text, "saved");
  if (result.status === "stored") {
    return { status: "saved", id: result.entry.id };
  }
  if (result.status === "exists") {
    return { status: "name-taken" };
  }
  return { status: "invalid", problems: result.problems };
}
