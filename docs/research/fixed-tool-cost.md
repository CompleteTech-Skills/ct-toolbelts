# Default Fixed Tool Context Cost

These are reproducible character based estimates for the six default fixed tool definitions and the server instruction line. They are not agent measurements. The figures use the definitions exported by `fixedTools(false)`, the exported `serverInstructions` string, and the shared `estimateItemSize` function.

Each definition is measured as its own `JSON.stringify` serialization. The instruction line is measured as plain text. Character counts are Unicode code points, and each estimate is `ceil(characters / 4)`.

| Advertised definition             | Characters | Estimated tokens |
| --------------------------------- | ---------: | ---------------: |
| `search`                          |        782 |              196 |
| `load`                            |        328 |               82 |
| `unload`                          |        298 |               75 |
| `run_tool`                        |        393 |               99 |
| `read_skill`                      |        366 |               92 |
| `status`                          |        181 |               46 |
| Instructions                      |        140 |               35 |
| **Separate item estimates total** |   **2488** |          **625** |

The separately serialized envelope used by `ownToolTokens(false)` is `JSON.stringify({ tools: fixedTools(false), instructions: serverInstructions })`:

| Serialized value             | Characters | Estimated tokens |
| ---------------------------- | ---------: | ---------------: |
| Combined serialized envelope |       2523 |              631 |

The envelope has 35 framing characters beyond the separately serialized definitions and plain instruction line. Its combined estimate rounds once (`ceil(2523 / 4) = 631`), while the separate rows round up individually and total 625. That six token difference comes from envelope framing and the different rounding boundaries; `ownToolTokens(false)` returns the envelope estimate, 631.

The accompanying test checks each character and token figure against the actual exported default definitions and instruction line, and checks the envelope against `ownToolTokens(false)`.
