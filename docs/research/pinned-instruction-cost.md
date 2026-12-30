# Pinned Startup Instruction Context Cost

These are reproducible character-based offline estimates captured from actual `initialize` and `tools/list` responses returned by `createServer` with fake backends and isolated temporary session directories. They are **not** measured agent token usage.

All measurements run with `codeMode` off (default normal mode), Unicode code-point character counts, and the shared `estimateItemSize` formula (`ceil(characters / 4)`). The default baseline comes from [fixed-tool-cost.md](fixed-tool-cost.md): six unchanged tool definitions (`2348` characters individually serialized, `590` individually rounded tokens), the plain instruction line (`140` characters, `35` tokens), separate item total (`2488` characters, `625` tokens), and combined serialized envelope `JSON.stringify({ tools, instructions })` (`2523` characters, `631` tokens, `35` framing characters).

## Synthetic Fixture Inputs

Every scenario passes a fake backend whose `load` handler receives `{ cause: "automatic", signal }` for each pinned belt in order, and uses an isolated temporary session directory removed after capture.

| Scenario                        | `pinned.belts`                                         | Synthetic `load` results                                                                                                                                                                                                                                  |
| ------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No pins                         | omitted                                                | none                                                                                                                                                                                                                                                      |
| Restored pins                   | `["style-belt", "lint-belt"]`                          | `style-belt`: loaded skill `style-guide`; `lint-belt`: loaded tool `lint/check`                                                                                                                                                                           |
| Mixed skipped and restored pins | `["alpha-belt", "beta-belt", "gamma-belt", "delta-belt"]` | `alpha-belt`: `waiting` (`"approval needed"`); `beta-belt`: `refused` (`"not trusted"`); `gamma-belt`: loaded skill `release-notes`; `delta-belt`: loaded tool `docs/check` |

## Plain Instruction Line vs Default

Each `initialize` response instruction string is a single line (no `\r` or `\n`) and within the 250-character bound in Pi's default mode.

| Scenario                        | Characters | Estimated tokens | Delta chars vs default | Delta tokens vs default |
| ------------------------------- | ---------: | ---------------: | ---------------------: | ----------------------: |
| No pins                         |        140 |               35 |                      0 |                       0 |
| Restored pins                   |        235 |               59 |                    +95 |                     +24 |
| Mixed skipped and restored pins |        207 |               52 |                    +67 |                     +17 |

Captured plain instruction lines:

- **No pins** (`140` characters):
  `Find and load skills, tools and belts. Search when a tool is missing or the user may have a local way of working, not for everyday requests.`
- **Restored pins** (`235` characters):
  `Find and load skills, tools and belts. Search when a tool is missing or the user may have a local way of working, not for everyday requests. Already loaded: style-guide. Pinned tools; definitions unavailable in normal mode: lint/check.`
- **Mixed skipped and restored pins** (`207` characters):
  `Find and load skills, tools and belts. Search when a tool is missing or the user may have a local way of working, not for everyday requests. Not loaded: alpha-belt (waiting), beta-belt (refused). and 2 more.`

In the mixed scenario, skipped belts are prioritized before restored items, and adding the next item (`docs/check` notice) would exceed 250 characters, so `pinnedInstructions` stops and appends `and 2 more.`.

## Serialized Definitions and Combined Envelope vs Default

Across all three scenarios, `tools/list` returns the exact same six default tool definitions (`search`: 782/196, `load`: 328/82, `unload`: 298/75, `run_tool`: 393/99, `read_skill`: 366/92, `status`: 181/46; sum `2348` characters, `590` individually rounded tokens).

| Scenario                        | Tools chars | Tools tokens | Separate chars | Separate tokens | Envelope chars | Envelope tokens | Delta env chars | Delta env tokens |
| ------------------------------- | ----------: | -----------: | -------------: | --------------: | -------------: | --------------: | --------------: | ---------------: |
| No pins                         |        2348 |          590 |           2488 |             625 |           2523 |             631 |               0 |                0 |
| Restored pins                   |        2348 |          590 |           2583 |             649 |           2618 |             655 |             +95 |              +24 |
| Mixed skipped and restored pins |        2348 |          590 |           2555 |             642 |           2590 |             648 |             +67 |              +17 |

### Arithmetic

- **Framing characters**: Each combined envelope `JSON.stringify({ tools, instructions })` adds `35` framing characters beyond `toolsChars + instructionsChars`.
- **No pins**: `2348 + 140 = 2488` separate chars (`590 + 35 = 625` separately rounded tokens); `2488 + 35 = 2523` envelope chars; `ceil(2523 / 4) = 631` envelope tokens (matches `ownToolTokens(false)`).
- **Restored pins**: `2348 + 235 = 2583` separate chars (`590 + 59 = 649` separately rounded tokens); `2583 + 35 = 2618` envelope chars; `ceil(2618 / 4) = 655` envelope tokens (`+95` chars, `+24` tokens vs default).
- **Mixed skipped and restored pins**: `2348 + 207 = 2555` separate chars (`590 + 52 = 642` separately rounded tokens); `2555 + 35 = 2590` envelope chars; `ceil(2590 / 4) = 648` envelope tokens (`+67` chars, `+17` tokens vs default).
- In every scenario, the combined envelope estimate is `6` tokens higher than the sum of individually rounded rows because of the `35` framing characters and single vs per-row rounding boundaries.

## Verification

Run offline with Node 22.19 or later:

```sh
node --experimental-strip-types --test --test-concurrency=1 test/pinned-instruction-cost.test.mjs
```
