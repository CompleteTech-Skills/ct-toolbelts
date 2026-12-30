import { spawnSync } from "node:child_process";
import { childEngine } from "./child.mjs";

function linuxOnly() {
  if (process.platform !== "linux") return "needs Linux";
  const args = [
    "--user",
    "--scope",
    "--quiet",
    "bwrap",
    "--unshare-all",
    "--ro-bind",
    "/",
    "/",
    "true",
  ];
  const probe = spawnSync("systemd-run", args, {
    stdio: "ignore",
    timeout: 5000,
  });
  return probe.status === 0 ? null : "needs bwrap and a systemd user session";
}

export const engines = {
  "node-vm": { load: async () => (await import("./node-vm.mjs")).run },
  quickjs: { load: async () => (await import("./quickjs.mjs")).run },
  "isolated-vm": {
    load: async () => (await import("./isolated-vm.mjs")).run,
    hostFlags: ["--no-node-snapshot"],
    skip: async () =>
      import("isolated-vm").then(
        () => null,
        () => "isolated-vm is not installed",
      ),
  },
  "node-permission": { load: async () => childEngine({ worker: "raw" }) },
  "node-bwrap": {
    load: async () => childEngine({ worker: "raw", bwrap: true }),
    skip: linuxOnly,
  },
  "quickjs-process": { load: async () => childEngine({ worker: "quickjs" }) },
  "quickjs-bwrap": {
    load: async () => childEngine({ worker: "quickjs", bwrap: true }),
    skip: linuxOnly,
  },
};
