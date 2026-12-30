// Writes the generated public belt list via a staged temp file in the same
// directory, closing the handle before replacement and removing its temp file
// if writing, syncing, closing, or renaming fails.

import { randomUUID } from "node:crypto";
import { open, rename, unlink } from "node:fs/promises";
import path from "node:path";

export type BeltListFileHandle = {
  writeFile(data: string, encoding: "utf8"): Promise<void>;
  sync(): Promise<void>;
  close(): Promise<void>;
};

export type BeltListFileSystem = {
  open(
    filePath: string,
    flags: string,
    mode?: number,
  ): Promise<BeltListFileHandle>;
  rename(oldPath: string, newPath: string): Promise<void>;
  unlink(filePath: string): Promise<void>;
};

const DEFAULT_FS: BeltListFileSystem = {
  open: (filePath, flags, mode) => open(filePath, flags, mode),
  rename,
  unlink,
};

export async function writeBeltList(
  destinationPath: string,
  text: string,
  fileSystem: BeltListFileSystem = DEFAULT_FS,
): Promise<void> {
  const dir = path.dirname(destinationPath);
  const name = path.basename(destinationPath);
  const tempPath = path.join(
    dir,
    `.${name}.${process.pid}.${randomUUID()}.tmp`,
  );

  let handle: BeltListFileHandle | undefined;
  let created = false;
  let replaced = false;

  try {
    handle = await fileSystem.open(tempPath, "wx", 0o644);
    created = true;
    await handle.writeFile(text, "utf8");
    await handle.sync();
    const toClose = handle;
    handle = undefined;
    await toClose.close();
    await fileSystem.rename(tempPath, destinationPath);
    replaced = true;
  } finally {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
    if (created && !replaced) {
      await fileSystem.unlink(tempPath).catch(() => undefined);
    }
  }
}
