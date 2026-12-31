import { parseDocument } from "yaml";
import {
  checkPublicBeltWithSkillNameEvidence,
  type PublicBeltSkillNameCheckResult,
  type SkillNameFact,
} from "./public-skill-name-evidence.ts";

/** Exact pinned SKILL.md bytes and the key of the skill folder they came from. */
export type SkillHeaderBytes = {
  repo: string;
  path: string;
  commit: string;
  bytes: Uint8Array;
};

function openingYaml(text: string): string | null {
  const firstLineEnd = text.indexOf("\n");
  const firstLine = firstLineEnd === -1 ? text : text.slice(0, firstLineEnd);
  if (!/^\uFEFF?---[ \t]*\r?$/.test(firstLine)) return null;

  const bodyStart = firstLineEnd === -1 ? text.length : firstLineEnd + 1;
  const lines = text.slice(bodyStart).split(/(?<=\n)/);
  let offset = bodyStart;
  for (const line of lines) {
    const withoutEnding = line.replace(/\r?\n$/, "").replace(/\r$/, "");
    if (/^(?:---|\.\.\.)[ \t]*$/.test(withoutEnding)) {
      return text.slice(bodyStart, offset);
    }
    offset += line.length;
  }
  return null;
}

/** Return a front matter name only when its YAML is unambiguous and a string. */
export function extractSkillHeaderName(bytes: Uint8Array): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }

  const header = openingYaml(text);
  if (header === null) return null;

  try {
    const document = parseDocument(header, {
      schema: "core",
      uniqueKeys: true,
    });
    if (document.errors.length > 0) return null;
    const name: unknown = document.get("name");
    return typeof name === "string" && name.trim().length > 0 ? name : null;
  } catch {
    return null;
  }
}

/**
 * Extract name facts from caller-supplied pinned file bytes and compare them
 * with the skill items in a public belt. No files are fetched or executed.
 * Missing, malformed, and ambiguous headers become missing evidence, which
 * remains distinct from a readable header whose name differs from the belt.
 */
export function checkPublicBeltWithSkillHeaderBytes(
  fileName: string,
  beltText: string,
  files: Iterable<SkillHeaderBytes>,
): PublicBeltSkillNameCheckResult {
  const facts: SkillNameFact[] = [];
  for (const file of files) {
    if (
      typeof file !== "object" ||
      file === null ||
      typeof file.repo !== "string" ||
      typeof file.path !== "string" ||
      typeof file.commit !== "string"
    ) {
      continue;
    }
    facts.push({
      repo: file.repo,
      path: file.path,
      commit: file.commit,
      name:
        file.bytes instanceof Uint8Array
          ? extractSkillHeaderName(file.bytes)
          : null,
    });
  }
  return checkPublicBeltWithSkillNameEvidence(fileName, beltText, facts);
}
