import { createHash } from "node:crypto";

/** Fields reported by a scanner that contribute to a finding identity. */
export interface IdentifiableFinding {
  scanner: string;
  rule: string;
  file: string | null;
  matched: string | null;
  [key: string]: unknown;
}

/** Stable fields used to compare scanner findings across skill versions. */
export interface FindingIdentity {
  repository: string;
  path: string;
  scanner: string;
  rule: string;
  file: string | null;
  contentSource: "skill" | "match";
  contentSha256: string;
}

function canonicalRepository(value: unknown): string {
  if (typeof value !== "string") {
    throw new TypeError("Repository must be an owner/name string");
  }
  const match = /^(?:github\.com\/)?([a-z0-9][a-z0-9-]*\/[a-z0-9_.-]+)$/i.exec(
    value,
  );
  if (!match || /\/\.{1,2}$/.test(value)) {
    throw new TypeError("Invalid repository identity");
  }
  return match[1].toLowerCase();
}

function validRelativePath(value: unknown, label: string): string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.includes("\\") ||
    value.startsWith("/") ||
    /^[a-zA-Z]:\//.test(value) ||
    value.split("/").includes("..")
  ) {
    throw new TypeError(`Invalid ${label}`);
  }
  return value;
}

function hasLoneSurrogate(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function nonblank(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`${label} must not be blank`);
  }
  return value;
}

/**
 * Build an identity from the exact matched text, or the skill hash when the
 * scanner did not provide content that can be tied to a named file.
 * Rule names must stay stable; a rule whose meaning changes needs a new name.
 */
export function identifyFinding(
  skill: { repository: string; path: string; skillSha256: string },
  finding: IdentifiableFinding,
): FindingIdentity {
  if (skill === null || typeof skill !== "object") {
    throw new TypeError("Skill identity must be an object");
  }
  if (finding === null || typeof finding !== "object") {
    throw new TypeError("Finding must be an object");
  }

  const repository = canonicalRepository(skill.repository);
  const path = validRelativePath(skill.path, "skill path");
  if (
    typeof skill.skillSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(skill.skillSha256)
  ) {
    throw new TypeError("Invalid skill SHA-256");
  }

  const scanner = nonblank(finding.scanner, "Scanner");
  const rule = nonblank(finding.rule, "Rule");
  const file =
    finding.file === null
      ? null
      : validRelativePath(finding.file, "finding file");
  if (finding.matched !== null && typeof finding.matched !== "string") {
    throw new TypeError("Matched content must be a string or null");
  }
  if (
    typeof finding.matched === "string" &&
    hasLoneSurrogate(finding.matched)
  ) {
    throw new TypeError("Matched content must not contain lone surrogates");
  }

  let contentSource: FindingIdentity["contentSource"] = "skill";
  let contentSha256 = skill.skillSha256;
  if (file !== null && finding.matched !== null && finding.matched.length > 0) {
    contentSource = "match";
    contentSha256 = createHash("sha256")
      .update(finding.matched, "utf8")
      .digest("hex");
  }

  return {
    repository,
    path,
    scanner,
    rule,
    file,
    contentSource,
    contentSha256,
  };
}

/** Serialize the seven identity parts as a collision-safe JSON array. */
export function findingKey(identity: FindingIdentity): string {
  return JSON.stringify([
    identity.repository,
    identity.path,
    identity.scanner,
    identity.rule,
    identity.file,
    identity.contentSource,
    identity.contentSha256,
  ]);
}

/** Return whether two findings have the same stable identity. */
export function sameFinding(a: FindingIdentity, b: FindingIdentity): boolean {
  return findingKey(a) === findingKey(b);
}
