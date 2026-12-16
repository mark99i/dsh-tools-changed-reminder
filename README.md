# dsh-tools-changed-reminder

A DeepSeek Harness bundle that injects a model-facing reminder naming the
tools added to and removed from a chat's tool set — for **any** tool change,
not only MCP ones:

```
<system-reminder>
The following tools were removed: mcp__w11x64__Snapshot, mcp__w11x64__Shell
The following tools were added: office_convert, office_render
</system-reminder>
```

The model-facing text is fixed English. The reminder rides the very model step
whose tool declarations changed: it is committed as a durable `user/message`
before the request is built, so the model sees the note and the new declaration
list together. In the chat it renders as a collapsed context row, not as a
user bubble.

## What counts as a change

Everything that changes what the model may call between two steps of one chat:

- MCP servers connecting, disconnecting, or being re-synced;
- plugin, skill, and bundle installs/unloads that add or remove tools;
- per-chat restriction changes — the MCP toggle, Agent Teams mode, and any
  other `ctx.tools.restrict()` user;
- conditional registrations appearing and disappearing (`when`), which are
  invisible to a registry-level scan but visible in the request's tool list.

The plugin compares the step's **admitted** tool set with the Session's last
committed request header, so it mirrors the harness's own
`tool-addition`/`tool-removal` developer notice one-to-one.

## Install

**Plugins → Add plugin** and paste
`https://github.com/mark99i/dsh-tools-changed-reminder` — or point it at this
directory. In the Discover tab (requires the plugin-market bundle) add the
index source
`https://raw.githubusercontent.com/mark99i/dsh-tools-changed-reminder/main/market/index.json`
and install from there.

The bundle inserts one Host row; there is no Client half. The package declares
its runtime dependency (`@deepseek-ai/schemastery`), so a plugin install pulls
it automatically; for a local folder (link) install, run `pnpm install` once
inside the checkout — Node resolves a symlinked package's dependencies from
its real path.

```yaml
- insert:
    - id: tools-changed-reminder
      name: 'dsh-tools-changed-reminder'
      config:
        frame: true    # false injects the bare lines
```

## Limits

- Only names are compared: a tool whose schema/description changed while its
  name stayed the same produces no reminder (the harness logs no
  addition/removal for that case either).
- Nothing is announced on a session's first request — there is no previous
  header to compare against.
- The reminder is delivered at a step boundary: a change applied while the
  agent is idle is announced at its next step, together with the input that
  wakes it.

Mechanism, guarantees, and the reason `agent.inject()` is not used (it would
land one step late) are documented in [docs/DETAIL.md](docs/DETAIL.md); краткий
обзор по-русски — [README.ru.md](README.ru.md).

**Tested with:** DSH **0.2.2-rc.5** and **0.3.0-rc.2**. No DSH version is
required (`engines.dsh: "*"`): DSH 0.3.0 replaced the step's
`ResolvedToolSet` in prompt assembly with a captured `ToolStep`, and the
plugin feature-detects which step input is present (`context.toolSet` on
0.2.x, `context.toolStep.declarations` on 0.3.x), so the same build runs on
both. Runtime dependencies are declared as caret ranges and resolved from the
plugin's own `node_modules`. Note for in-place upgrades of a **local link**
install on a running host: Node caches resolved dependency paths per importing
module, so if `pnpm install` replaces old `.pnpm/…@old` directories while DSH
is running, reloading the row fails with `ERR_MODULE_NOT_FOUND` until DSH is
restarted (or the old paths are aliased to the new ones). Installing via the
Plugins page or the market pins immutable versions and does not hit this.

## Tests

```sh
npm install   # installs the declared @deepseek-ai/schemastery dependency
npm test      # node --test, no running DSH afterwards
```

The suite fakes the two harness surfaces the plugin touches —
`system-prompt/assemble` (carrying the step input as either a `ResolvedToolSet`
or a `ToolStep`) and the `agent/pre-step` waterfall — plus a Session that
reports its last committed request header. To run the same tests against
another DSH installation's packages (for example a newer release unpacked in
`tmp`):

```sh
DSH_MODULES=/path/to/other/dsh/node_modules npm test
```
