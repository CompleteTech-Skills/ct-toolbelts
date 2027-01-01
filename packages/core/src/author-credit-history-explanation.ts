import {
  buildAuthorLoadedSkills,
  chooseAuthorFromHistory,
  type AuthorHistoryCommand,
  type AuthorSkillMetadata,
} from "./author-load-history.ts";
import type { OwnOrganization } from "./own-organization.ts";

/**
 * Explain the selected next author using the same history and selector as the
 * author prompt. An empty string means that the selector found no candidate.
 */
export function explainAuthorFromHistory(o: {
  history: readonly AuthorHistoryCommand[];
  metadata: readonly AuthorSkillMetadata[];
  starred: readonly string[];
  notNow: readonly string[];
  ownOrganizations: readonly OwnOrganization[];
}): string {
  const choice = chooseAuthorFromHistory(o);
  if (choice === null) {
    return "";
  }

  const skills = buildAuthorLoadedSkills(o).filter(
    (skill) =>
      skill.repo === choice.repo &&
      skill.visibility === "public" &&
      !skill.openFlag &&
      !skill.overridden,
  );
  const countedLoads = skills.reduce((total, skill) => total + skill.loads, 0);
  if (countedLoads !== choice.loads) {
    throw new Error(
      "Author history explanation does not match selected loads.",
    );
  }

  const folders = skills
    .map((skill) => `${skill.path} (${skill.loads})`)
    .join(", ");
  return `Next author: ${choice.repo} — ${choice.loads} load${choice.loads === 1 ? "" : "s"} across ${skills.length} skill folder${skills.length === 1 ? "" : "s"}: ${folders}.`;
}
