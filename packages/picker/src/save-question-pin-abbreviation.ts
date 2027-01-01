/** Stable, compact labels and complete plain-text details for save-question skills. */

import type { SaveQuestion } from "../../core/src/save-question.ts";

export type SaveQuestionPinLabel = {
  readonly ref: SaveQuestion["items"][number]["ref"];
  readonly label: string;
  readonly detail: string;
};

type SkillRow = {
  readonly index: number;
  readonly name: string;
  readonly repo: string;
  readonly path: string;
  readonly commit: string;
};

const DEFAULT_PREFIX_LENGTH = 7;

function distinguishingPrefix(
  commit: string,
  commits: readonly string[],
): string {
  let length = Math.min(DEFAULT_PREFIX_LENGTH, commit.length);
  while (
    length < commit.length &&
    commits.some(
      (other) =>
        other !== commit && other.slice(0, length) === commit.slice(0, length),
    )
  ) {
    length++;
  }
  return commit.slice(0, length);
}

/**
 * Label every skill in the complete question, including unchecked rows.
 * The result is positional and keeps each row's original reference for submit.
 */
export function saveQuestionPinAbbreviation(
  question: SaveQuestion,
): readonly SaveQuestionPinLabel[] {
  const skills: SkillRow[] = [];
  question.items.forEach(({ item }, index) => {
    if (item.kind === "skill") {
      skills.push({
        index,
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
    }
  });

  const byName = new Map<string, SkillRow[]>();
  for (const skill of skills) {
    const group = byName.get(skill.name) ?? [];
    group.push(skill);
    byName.set(skill.name, group);
  }

  const labels = new Map<number, string>();
  for (const [name, group] of byName) {
    if (group.length < 2) continue;
    const commits = group.map(({ commit }) => commit);
    for (const skill of group) {
      const sameCommit = group.filter(({ commit }) => commit === skill.commit);
      const differentLocation = sameCommit.some(
        (other) => other.repo !== skill.repo || other.path !== skill.path,
      );
      labels.set(
        skill.index,
        differentLocation
          ? `${name} · ${skill.repo}/${skill.path}`
          : `${name} · ${distinguishingPrefix(skill.commit, commits)}`,
      );
    }
  }

  return question.items.flatMap((row, index) => {
    const item = row.item;
    if (item.kind !== "skill") return [];
    return [
      {
        ref: row.ref,
        label: labels.get(index) ?? item.name,
        detail: `${item.repo}/${item.path} · commit ${item.commit}`,
      },
    ];
  });
}
