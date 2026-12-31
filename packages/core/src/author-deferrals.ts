import { sayNotNow, type LoadedSkill } from "./star-author.ts";
import { openSettingsFile, type SettingsFiles } from "./settings-file.ts";

function checkDeferrals(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== "string")
  ) {
    throw new TypeError("Saved author deferrals are malformed");
  }

  let result: string[] = [];
  for (const repo of value) {
    result = sayNotNow(result, repo);
  }
  return result;
}

/** Persist the author queue's Not now order across reopened sessions. */
export function createAuthorDeferrals(options: {
  path: string;
  files: SettingsFiles;
}): {
  list(): Promise<readonly string[]>;
  defer(repo: string): Promise<readonly string[]>;
} {
  const settings = openSettingsFile({
    path: options.path,
    files: options.files,
    check: checkDeferrals,
    empty: [],
  });

  return {
    async list() {
      return Object.freeze(await settings.read());
    },
    async defer(repo) {
      return Object.freeze(
        await settings.update((current) => sayNotNow(current, repo)),
      );
    },
  };
}
