# Runtime capability surfaces

Tracker: [pm-xwah](../.agents/pm/chores/pm-xwah.toon), [pm-kxci8x](../.agents/pm/tasks/pm-kxci8x.toon), [pm-mu8m](../.agents/pm/tasks/pm-mu8m.toon), [pm-9k90](../.agents/pm/features/pm-9k90.toon), [pm-m4ikkz](../.agents/pm/features/pm-m4ikkz.toon), [pm-yf07b7](../.agents/pm/features/pm-yf07b7.toon), and [pm-3g3f8z](../.agents/pm/features/pm-3g3f8z.toon).

The SDK exports one agent capability contract for command visibility, MCP tool profiles, resources, and workflow prompts. CLI-facing generators and MCP hosts should project from these contracts instead of maintaining independent allowlists.

## MCP profiles

Set `PM_MCP_PROFILE` for the `pm-mcp` process:

- `core` is the default, token-bounded surface for orientation and the common item lifecycle.
- `standard` adds project configuration, relationships, evidence, and health workflows.
- `full` exposes every built-in narrow tool plus the generic package action tool.
- `custom` exposes exactly the comma-separated tool names in `PM_MCP_TOOLS`. Unknown or empty allowlists fail with exit code 64.

An activated extension command makes `pm_run` discoverable outside a custom profile. Its action is added to the live `pm_run` action enumeration. Custom profiles remain exact allowlists.

## Operands of package commands

`pm contracts --command "<command>" --full` publishes the inputs of a package
action. Each operand the command declares in `arguments` has a property of its
name, and `pm_run`, `PmClient.run()` and `runAction()` take it by that name
([pm-gh1940](../.agents/pm/issues/pm-gh1940.toon)):

```json
{ "action": "http-missing", "item": "demo-task" }
```

- The handler gets the operands in the order they are declared, as on the command
  line, and not as options as well. Only a command without any option, whose
  handler gets every name as an option, keeps them there too.
- `args` holds all operands in order instead: `{ "action": "http-missing", "args": ["demo-task"] }`.
  When it is given, no operand is read by name.
- Some names already mean something: `path`, `author`, `args`, `force` or
  `outputLimit` to pm itself, and the name of an option to the command. A command
  with an operand of such a name takes its operands as `args`; its contract lists
  `args` instead of the names and says `operands_in_order` (`required`, or `optional`
  where the command can do without them).
- An operand that a call names is refused with `missing_required_argument` and its
  name when it is needed and missing, or left out before a later one, which would
  move into its place. With `args`, and for a command that takes only `args`, the
  command itself says what is missing.

Package authors get this for every operand they declare; a handler that is called
over MCP needs no way of its own to read them.

## Progressive discovery

Modern clients may negotiate `dev.unbrained.pm/progressive-tool-discovery`. Their initial `tools/list` response is the stable five-tool entry catalog, and `pm_discover` expands authorized tools by intent, family, and tier under explicit row and token ceilings. Unnegotiated and initialize-era clients retain the full selected profile.

The SDK ranks with visible lexical, semantic, graph, permission, freshness, and usage signals, binds cursors to all ranking inputs, and emits omission recovery plus cache invalidation metadata. Negotiated tool calls make `structuredContent.result` canonical and replace duplicated JSON text with a pointer; compatibility clients retain the old representation. See [Progressive Tool Discovery](PROGRESSIVE_TOOL_DISCOVERY.md).

Package authors can declare `tier: "core" | "standard" | "full" | "internal"` on `registerCommand()` definitions. The default is `standard`; `internal` commands remain callable by native dispatch but are not advertised by normal MCP profiles.

## Workspace schema projection

`getWorkspaceContracts()` reports configured types, statuses, runtime fields, and activated extension commands. MCP `tools/list` uses those live contracts to:

- constrain type and status enums;
- advertise declared custom fields on the create and update tools;
- move provided custom-field values into the runtime option bag before dispatch; and
- advertise activated extension actions through `pm_run`.

Unexpected inputs are warnings, but the warning explicitly says an undeclared value may be ignored. It never claims an input was honored without runtime evidence.

## Resources and prompts

The MCP server advertises bounded resources for project context, active focus, active claims, and repository-local agent guidance. It also provides canonical prompts for orientation, claim/start, and evidence/close workflows. Tool-only clients continue to work unchanged.

The generated command-tier table lives at [generated/AGENT_COMMAND_SURFACE.md](generated/AGENT_COMMAND_SURFACE.md). Run `pnpm contracts:agent-surfaces:check` to reject drift.
