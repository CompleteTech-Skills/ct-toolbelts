import { findKeyPatterns, urlKeyProblems } from "./key-patterns.ts";

export type ExportWarning = { id: string; item: string; message: string };
export type ExportResult =
  | { status: "blocked"; problems: { field: string; message: string }[] }
  | { status: "needs-confirmation"; warnings: ExportWarning[] }
  | {
      status: "ready";
      text: string;
      portable: boolean;
      warnings: ExportWarning[];
    };

type ExportOptions = {
  repoVisibility: (repo: string) => "public" | "private" | "unknown";
  acceptedWarnings: readonly string[];
  read: (text: string, mode: "local" | "portable") => { ok: boolean };
};

function record(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return undefined;
  return value as Record<string, unknown>;
}

function hasOwn(source: Record<string, unknown>, key: string): boolean {
  return Object.hasOwn(source, key);
}

function copyString(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
): void {
  if (hasOwn(source, key) && typeof source[key] === "string")
    target[key] = source[key];
}

function copyStringArray(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  key: string,
): void {
  if (
    hasOwn(source, key) &&
    Array.isArray(source[key]) &&
    source[key].every((value) => typeof value === "string")
  ) {
    target[key] = [...source[key]];
  }
}

function copyTool(value: unknown): Record<string, unknown> {
  const source = record(value) ?? {};
  const target: Record<string, unknown> = {};
  copyString(source, target, "name");
  copyString(source, target, "fingerprint");
  return target;
}

function copyItem(value: unknown): Record<string, unknown> {
  const source = record(value) ?? {};
  const target: Record<string, unknown> = {};
  copyString(source, target, "kind");
  if (source.kind === "skill") {
    for (const key of ["name", "repo", "path", "commit"])
      copyString(source, target, key);
    copyStringArray(source, target, "found_on");
  } else if (source.kind === "tool") {
    for (const key of ["server", "package", "url"])
      copyString(source, target, key);
    if (hasOwn(source, "tools") && Array.isArray(source.tools))
      target.tools = source.tools.map(copyTool);
  }
  return target;
}

function copyBelt(value: unknown): Record<string, unknown> {
  const source = record(value) ?? {};
  const target: Record<string, unknown> = {};
  if (
    hasOwn(source, "format_version") &&
    typeof source.format_version === "number"
  )
    target.format_version = source.format_version;
  for (const key of ["name", "version", "description", "license"])
    copyString(source, target, key);
  copyStringArray(source, target, "tasks");
  copyString(source, target, "category");
  if (hasOwn(source, "items") && Array.isArray(source.items))
    target.items = source.items.map(copyItem);
  return target;
}

export function exportBelt(
  belt: unknown,
  options: ExportOptions,
): ExportResult {
  const copied = copyBelt(belt);
  const problems: { field: string; message: string }[] = [];
  const warnings: ExportWarning[] = [];
  let portable = true;

  const checkString = (value: unknown, field: string, url = false) => {
    if (typeof value !== "string") return;
    const labels = url ? urlKeyProblems(value) : findKeyPatterns(value);
    if (labels.length > 0)
      problems.push({
        field,
        message: `Possible credential detected (${labels.join(", ")}).`,
      });
  };

  for (const key of ["name", "version", "description", "license", "category"])
    checkString(copied[key], key);
  if (Array.isArray(copied.tasks))
    copied.tasks.forEach((task, index) => checkString(task, `tasks[${index}]`));
  if (Array.isArray(copied.items)) {
    copied.items.forEach((item, index) => {
      const entry = record(item)!;
      const prefix = `items[${index}]`;
      for (const key of Object.keys(entry)) {
        const value = entry[key];
        if (typeof value === "string")
          checkString(value, `${prefix}.${key}`, key === "url");
        if (key === "found_on" && Array.isArray(value)) {
          value.forEach((source, sourceIndex) =>
            checkString(source, `${prefix}.found_on[${sourceIndex}]`),
          );
        }
      }
      if (
        entry.kind === "skill" &&
        typeof entry.repo === "string" &&
        typeof entry.path === "string"
      ) {
        const visibility = options.repoVisibility(entry.repo);
        if (visibility === "private" || visibility === "unknown") {
          const id = `${visibility}:${entry.repo}/${entry.path}`;
          warnings.push({
            id,
            item: `${entry.repo}/${entry.path}`,
            message:
              visibility === "private"
                ? "This skill comes from a private repository."
                : "Repository visibility could not be confirmed.",
          });
        }
      } else if (entry.kind === "tool") {
        if (entry.package === undefined && entry.url === undefined) {
          portable = false;
          const server =
            typeof entry.server === "string"
              ? entry.server
              : `item-${index + 1}`;
          warnings.push({
            id: `server:${server}`,
            item: server,
            message: "This server has no portable package or URL.",
          });
        }
        if (Array.isArray(entry.tools)) {
          entry.tools.forEach((tool, toolIndex) => {
            const toolRecord = record(tool)!;
            for (const key of Object.keys(toolRecord))
              checkString(
                toolRecord[key],
                `${prefix}.tools[${toolIndex}].${key}`,
              );
          });
        }
      }
    });
  }

  if (problems.length > 0) return { status: "blocked", problems };
  warnings.sort(
    (a, b) =>
      Number(b.id.startsWith("private:")) - Number(a.id.startsWith("private:")),
  );
  const accepted = new Set(options.acceptedWarnings);
  if (warnings.some((warning) => !accepted.has(warning.id)))
    return { status: "needs-confirmation", warnings };

  const text = `${JSON.stringify(copied, null, 2)}\n`;
  if (!options.read(text, "local").ok) {
    return {
      status: "blocked",
      problems: [
        {
          field: "belt",
          message: "The exported belt failed local validation.",
        },
      ],
    };
  }
  portable = portable && options.read(text, "portable").ok;
  return { status: "ready", text, portable, warnings };
}
