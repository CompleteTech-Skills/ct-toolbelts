# Script sandbox tests

Hostile scripts for the code mode sandbox, and seven ways to hold them. The results and the recommendation are in [docs/research/script-sandbox.md](../../docs/research/script-sandbox.md).

The scripts are harmless. They only look for a marker file, a marker variable, a local listener and a process that the test itself made.

## Run

```bash
cd experiments/script-sandbox
npm ci --ignore-scripts
npm test
```

You need Node.js 22.19 or later. The test takes about one minute.

| Command | What it does |
|---|---|
| `npm test` | Checks the control, the forged messages, then every attempt against `quickjs-process` and `quickjs-bwrap` |
| `SANDBOX_ENGINES=isolated-vm npm test` | Checks another engine. Separate several with commas. |
| `node matrix.mjs` | Prints a table of every attempt against every engine, in about five minutes |
| `node --no-node-snapshot measure.mjs` | Prints start times |

## Engines

| Name | What holds the script |
|---|---|
| `node-vm` | `node:vm`. This is the control, and the script must escape. |
| `quickjs` | QuickJS in WebAssembly, in the host process |
| `isolated-vm` | A second V8 isolate, in the host process |
| `node-permission` | A separate Node.js process with `--permission`, and nothing inside it |
| `node-bwrap` | The same, inside bubblewrap and a systemd user scope. Linux only. |
| `quickjs-process` | QuickJS inside a separate `--permission` process. This is the recommended one. |
| `quickjs-bwrap` | The same, inside bubblewrap and a systemd user scope. Linux only. |

`node-permission` and `node-bwrap` give the script all of Node.js. They show what is left if a script breaks out of QuickJS. The forged messages run there too, because only such a script can send them.

An engine that cannot run on your system is skipped. The `bwrap` engines need bubblewrap and a systemd user session. The memory cap comes from systemd, not bubblewrap.

## Safety limits

Each attempt runs alone in a child process that is killed after 15 seconds. On Linux with a systemd user session, the kernel also caps it at 1 GB of memory with no swap. Other systems do not have that cap in this test, so run `node matrix.mjs` there only in a throwaway machine: it lets some engines use up memory. `npm test` does not run the memory attempts on the engines that failed them.

## Add an attempt

Add an entry to `probes.mjs`. Say what the script must not reach, or which limit must stop it. If it is a way out, add its name to `mustEscapeControl` too, so the test proves that the attempt works against `node:vm`. If it is a line sent by a worker that was taken over, add it to `forged`.
