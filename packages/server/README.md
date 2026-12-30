# Skill delivery

Skill delivery parses skill front matter with `yaml`, the project's only runtime
dependency.

# Skill backend

`src/skill-backend.ts` is the part behind the six tools. It handles skills from
search to status. Belts, and tools from other servers, are not connected yet.
`ct-toolbelts serve` starts it, from `packages/adapters/src/program.ts`.

Questions go to the person through the agent's own MCP question form. When an
agent has no such form, nothing is searched or loaded.
