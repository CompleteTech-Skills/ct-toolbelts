import { nodeSettingsFiles, type SettingsFiles } from "./settings-file.ts";
import type { StarStateFile } from "./star-command-state.ts";

export function openLocalStarStateFile(
  path: string,
  files: SettingsFiles = nodeSettingsFiles(),
): StarStateFile {
  return {
    read(): Promise<string | null> {
      return files.read(path);
    },
    replace(text: string): Promise<void> {
      return files.replace(path, text);
    },
    withLock<T>(action: () => Promise<T>): Promise<T> {
      return files.withLock(path, action);
    },
  };
}
