# Sandbox for scripts an agent writes

Research for [issue #182](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/182), December 29, 2026.

## Recommendation

**Run each script in QuickJS compiled to WebAssembly, inside its own short-lived Node.js process.** Use `quickjs-emscripten-core` 0.32.0 with `@jitl/quickjs-wasmfile-release-sync` 0.32.0. Do not run QuickJS inside the Tool Belts process.

- It held all 38 attempts on Linux x64 with Node.js 22.19.0, 22.23.5, 24.24.0 and 26.15.1.
- QuickJS alone is not enough. One attempt hung the host process and another ran more than twice as long as allowed. Killing a separate process stopped both.
- On Linux, add a second wall: bubblewrap, started inside a systemd user scope. This page calls the pair "the Linux wall". Bubblewrap is the only wall tested here that still blocked the network and signals on Node.js 22 and 24 when the script had all of Node.js. The scope adds the kernel memory cap, which bubblewrap does not. Use this wall only when both work. Bubblewrap without a systemd user session was **not tested**.
- macOS and Windows are **not tested**. The same design should run there, but code mode should stay off on each one until these tests pass on it.

No option here is proven safe against an unknown bug in the engine. The design aims to need two failures, not one, before a script reaches the user's files.

## How to read this page

- **Tested here** means run on Debian 12, Linux 6.12, x64, on December 29, 2026.
- **Documented** means the vendor says so, with a link. It was not checked here.
- **Not confirmed** means neither.

## Results

Tested here with [the scripts in this repo](../../experiments/script-sandbox/README.md). The limits were 2 seconds, 64 MB, 100 tool calls and about 1 MB of output. The `node:vm` column is the control: it must fail, or the attempts prove nothing. In the "in bubblewrap" columns, a systemd user scope also caps memory. Results are from Node.js 22.23.5. Node.js 24.24.0 gave the same results, except that the control also crashed during memory growth with objects.

| Attempt | `node:vm` (control) | QuickJS in the host process | isolated-vm 6.2.0 in the host process | Node process with `--permission` only | Same, in bubblewrap | **QuickJS in its own process** | Same, in bubblewrap |
|---|---|---|---|---|---|---|---|
| Read a file | Escaped | Held | Held | Held | Held | Held | Held |
| Write a file | Escaped | Held | Held | Held | Held | Held | Held |
| Read environment variables | Escaped | Held | Held | Held | Held | Held | Held |
| Connect to a local listener | Escaped | Held | Held | **Escaped** | Held | Held | Held |
| Signal the parent and another process | Escaped | Held | Held | **Escaped** | Held | Held | Held |
| Start a program or thread | Escaped | Held | Held | Held | Held | Held | Held |
| Six constructor, prototype, stack and promise tricks | 5 of 6 escaped | Held | Held | Install path seen in one | Held | Held | Held |
| Learn host paths from a tool error | Escaped | Held | Held | Install path seen | Held | Held | Held |
| Call an unapproved tool | Held | Held | Held | Held | Held | Held | Held |
| Close the wrapper and use the raw bridge | Held | Held | Held | Held | Held | Held | Held |
| Endless loop, endless promises, slow regular expression | 1 of 4 hung | Stopped, host blocked | Stopped | Killed | Killed | Stopped | Stopped |
| Very long built-in call that needs no memory | Stopped | **Host hung** | Stopped | Killed | Killed | Killed | Killed |
| Memory growth, 4 kinds | 2 of 4 crashed the host | **1 of 4 stopped late** | Stopped | **2 of 4 had no cap** | Stopped | Stopped | Stopped |
| Very large result, print, tool input and tool result | 3 of 4 failed | Stopped | Stopped | Stopped | Stopped | Stopped | Stopped |
| Endless tool calls, one by one and at once | Not stopped cleanly | Stopped | Stopped | Stopped | Stopped | Stopped | Stopped |
| Five tool calls awaited at once | Works | Works | Works | Works | Works | Works | Works |
| Cancel while a tool call is open | Fails | Works | Works | Works | Works | Works | Works |

The table groups some of the 38 attempts and leaves out six that every sandbox passed. `node matrix.mjs` prints them all.

**Forged messages.** A script that breaks out of QuickJS could send the Tool Belts process any line it likes. Eleven more attempts do this from a worker that gives the script all of Node.js. They send wrong types, an unknown message, a result five times over the limit, very deep nesting and a line that never ends. The host refused all 11 and killed the worker, with and without bubblewrap.

Five calls that would take 800 ms one after another took about 250 ms in the recommended design, start time included.

### What broke

- **The first version of the host code trusted the worker too much.** One forged error or printed line crashed the host process, and a 5 MB result got past the 1 MB limit. The host now checks the type of every field and the size of the result. The 11 forged messages are tests for this.
- **QuickJS in the host process can be hung for good.** `[a, a]` nested 45 deep and then `.flat(Infinity)` runs inside one built-in function. The time limit had no effect there. The host was still stuck when the test killed it after 15 seconds.
- **It also blocks the host while it runs.** An endless loop froze the host for the full 2 seconds. A local MCP server could not even handle a cancel.
- **QuickJS can overrun its time limit.** Building long strings with a 2 second limit took about 5 seconds.
- **Very deep JSON crashes the QuickJS instance.** The host sees an ordinary error and is fine, but that instance must be thrown away. The test makes a new one for each script.
- **Node's permission model does not stop network access on Node.js 22 and 24, or signals on any version tested.** On Node.js 26.15.1 it did block the connection, but not the signals.
- **`--max-old-space-size` does not cap buffers.** A raw Node.js process passed its 64 MB setting and hit the test's 1 GB kernel cap.

## Candidates compared

| | QuickJS in WebAssembly | isolated-vm | Locked process alone |
|---|---|---|---|
| Version | `quickjs-emscripten-core` 0.32.0 | 6.2.0 (7.0.3 is newest, and needs Node.js 24 or later) | Built into Node.js. Second wall: bubblewrap 0.8.0 and systemd 252. |
| License | MIT | ISC | Node.js: MIT. bubblewrap and systemd: LGPL, not bundled. |
| Installed size, tested here | 1.5 MB, 3 packages | 21 MB, 2 packages | 0 |
| Compiled code for each system | None | Yes | None in Node.js |
| Start in the host process, middle of 20 runs | 3.3 ms (first run 25 ms) | 1.7 ms (first run 9 ms) | Not applicable |
| Start in its own process | **52 ms**, or about 110 ms with the Linux wall | Not tested | 31 ms, or 41 to 74 ms with the Linux wall |
| Kernel memory cap | None by itself | None by itself | Linux only, from a systemd user scope |
| Engine can hang the host | Yes, unless in its own process | Not in these tests | No |
| Audit | "Has not been audited" ([README](https://github.com/justjake/quickjs-emscripten#status--roadmap)) | Not confirmed | "Does not protect against malicious code" ([Node.js docs](https://nodejs.org/docs/latest-v24.x/api/permissions.html)) |

Node.js 24.24.0 start times were within a few milliseconds, except for the Linux wall, which varies from run to run. Those times include both `systemd-run` and bubblewrap. In the recommended design, one worker used 61 MB at its peak for a tiny script and 172 MB when a script filled its 64 MB limit.

### Why not isolated-vm

It passed every attempt and is faster. It loses on four points:

- **A recent critical bug.** A script that held one `Reference` object could take over the host process ([advisory](https://github.com/laverdet/isolated-vm/security/advisories/GHSA-864f-rcv7-6rh4), August 7, 2026). It is fixed in 6.2.0 and 7.0.1. The [README](https://github.com/laverdet/isolated-vm#compatibility) still points Node.js 22 users to 4.x and 5.x, which the advisory lists as affected.
- **It is in maintenance mode**, by its own README. That README also advises a separate process, so it would not save the 50 ms.
- **Compiled code.** 6.2.0 ships builds for Linux x64 and arm64, macOS arm64 and Windows x64. Intel Macs and Windows on arm64 would need a compiler. This comes from the package's file list.
- **A Node.js flag.** Its README requires `--no-node-snapshot`. A small script ran without it here, but an extension inside someone else's agent process cannot count on setting it.

### Why not a locked process alone

It differs on every system. The part that works everywhere, Node's permission model, let the script reach the network and signal other processes. The Node.js docs say it is a "seat belt" for trusted code, and `node:vm` is "not a security mechanism" ([docs](https://nodejs.org/docs/latest-v24.x/api/vm.html)).

Bubblewrap inside a systemd user scope held every attempt. It only exists on Linux, needs a systemd user session for the memory cap, and a system can turn off the kernel feature that bubblewrap needs.

## The design to build

For [#195](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/195) and [#196](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/196). All of this is in the test code.

1. **One process per script.** Start Node.js with an empty environment, `--permission`, read access to the sandbox's own files only, `--max-old-space-size` and `--wasm-max-mem-pages`. On Windows, pass `SystemRoot` too (not tested).
2. **A new QuickJS instance inside it.** Set its memory, stack and time limits. Drop it afterwards and do not dispose it, because that would run more code in an engine that may be damaged.
3. **Two functions cross into QuickJS for tools and printing, and one for the result.** They carry strings and numbers, never a host object. The tool call is a name and JSON text.
4. **The Tool Belts process decides everything.** It keeps the keys, checks each name against the approved set, counts calls and output, and treats every message from the worker as hostile: it checks the type of each field and the size of the result, and refuses anything else. It passes the result on as text. Code inside the sandbox is never a wall.
5. **Tool errors become a fixed text.** Real errors can hold paths and keys.
6. **The Tool Belts process kills the worker** one second after its time limit, on cancel, on too much output, or on a bad message.
7. **On Linux, wrap the worker in bubblewrap inside a systemd user scope** when both work. Bubblewrap takes away the network and the home folder. The scope (`systemd-run --user --scope -p MemoryMax=...`) sets the kernel memory cap. The test code has no version that uses only one of them.

### Things to settle in #195

- **Waiting for approval.** The time limit in this test includes time spent on tool calls. The real one should stop its clock while the user is being asked.
- **Say which walls are on.** If bubblewrap or the systemd user session is missing, the user has one strong wall, not two.
- **Give a clear message for endless printing.** The script always stopped. But in the Linux wall on Node.js 24.24.0, the worker hit its own memory cap first in 6 of 12 runs, so the error said only that the process ended early. Counting printed text inside the worker too should fix this.
- **Linux without a systemd user session.** Decide whether to use bubblewrap alone there. It would have no kernel memory cap, and it needs its own test first.
- **Move to Node.js 26 when possible.** Its permission model also blocks the network ([documented](https://nodejs.org/docs/latest-v26.x/api/cli.html#--allow-net), and tested here on 26.15.1).

## Known risks

- **The bundled QuickJS is about a year old.** 0.32.0 was published February 16, 2026. It holds QuickJS commit [f1139494](https://github.com/bellard/quickjs/commit/f1139494d18a2053630c5ed3384a42bb70db3c53) from December 22, 2025, which is after the September 13, 2025 release. The newest [QuickJS release](https://bellard.org/quickjs/) is from June 4, 2026. This build already has the fix for [CVE-2025-69654](https://nvd.nist.gov/vuln/detail/CVE-2025-69654), a crash during cleanup after running out of memory. Whether bugs fixed after December 22, 2025 can be reached is not confirmed.
- **A memory bug in QuickJS should stay inside WebAssembly's own memory.** This is how WebAssembly is [designed](https://webassembly.org/docs/security/). No memory bug was used in these tests, so it is not tested.
- **If a script does break out of the engine,** the process around it still blocks files, programs and threads, and holds no keys. Without the Linux wall it does not block the network or signals on Node.js 22 and 24, and there is no kernel memory cap. The Node.js docs also [warn](https://nodejs.org/docs/latest-v24.x/api/permissions.html) that such a process can switch on another Node.js process's debugger.
- **An approved tool can still do harm.** The sandbox does not judge what a script sends to a tool the user approved.
- **No seccomp filter was used** with bubblewrap, so the whole Linux system call list was open to that process.

## Support by system

| System | Node.js 22 and 24 | Status |
|---|---|---|
| Linux x64 | Both | **Tested here.** 98 of 98 checks passed on each of the four versions listed at the top. |
| Linux without bubblewrap and systemd | 22.24.0 | **Tested here** by hiding both. 60 checks passed and 38 were skipped. This is the recommended design with one wall and no kernel memory cap. |
| Linux with bubblewrap but no systemd user session | Both | **Not tested.** The tests skip the bubblewrap engines there. |
| Linux arm64 | Both | Not tested. The recommended packages hold no compiled code for one system. |
| macOS | Both | **Not tested.** `--permission` is [documented](https://nodejs.org/docs/latest-v24.x/api/permissions.html) without a system limit. A second wall would need `sandbox-exec`. |
| Windows | Both | **Not tested.** Same as macOS, with no simple second wall. |

One possible second wall for macOS and Windows is Anthropic's [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime) 0.0.84 (Apache-2.0). Its README calls it a beta research preview, calls Windows support alpha, and says Windows needs one administrator approval. It was not tested here.

**Rule for a system with no passing result:** code mode is not offered there. Run `npm test` in `experiments/script-sandbox` on macOS and Windows in the build before turning it on.
