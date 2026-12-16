# Tools-changed reminder

A chat's tool set is not constant. MCP servers connect and disconnect, plugins
and skills install or unload, the MCP and Agent Teams switches restrict tools
per chat, and providers become ready mid-session. Every such change alters what
the model may call, and the model only learns it from the harness's own
structured tool-update notice — a developer message carrying
`tool-addition` / `tool-removal` blocks.

This bundle adds an explicit, readable reminder to that same model step:

```
<system-reminder>
The following tools were removed: mcp__w11x64__Snapshot, mcp__w11x64__Shell
The following tools were added: office_convert, office_render
</system-reminder>
```

The reminder lists **every** tool change, not only MCP ones, and it is
delivered inside the request whose tool declarations changed — not one step
later.

## What the user sees

The injected message is a durable session event, so it survives a Host
restart and a page reload, and renders in the chat as a collapsed context row
(not as a user bubble). Its one-line summary reads `Tool set changed (+2 / −2)`.

## How it works

1. **Capture the declared set.** The `system-prompt/assemble` waterfall
   receives the requesting Agent and the step's tool input. On DSH 0.2.x that
   input is the step's `ResolvedToolSet` (`context.toolSet`): the plugin
   records `toolSet.view(agent)`. On DSH 0.3.x it is a captured `ToolStep`
   (`context.toolStep`): the plugin records its `declarations`. Both are
   exactly the tool set the step's request will declare, after scoping,
   restrictions, and conditional (`when`) activation, and the plugin
   feature-detects which one is present rather than reading a DSH version.
2. **Diff against what the model last saw.** At the `agent/pre-step`
   waterfall the plugin reads the Session's last committed request header
   (`session.requestHeader()`) and compares tool names.
3. **Inject.** When the names differ, the step's decision is returned with one
   extra message appended (the documented "replace the messages that enter it"
   extension point). The agent loop commits it as a durable `user/message` and
   builds the request with it, so the reminder and the changed declarations
   travel together.

Because the diff is taken over the request set rather than the global registry,
conditional and restricted cases are handled correctly: a tool that is
registered all along but only activates while Agent Teams is on is reported as
added/removed exactly when it enters or leaves the request, and a tool
restricted away for one chat (MCP toggle) is reported only in that chat.

No plugin state is kept between steps: the baseline is the session log itself.
A rejected or aborted step simply reminds again on the next one, and a resumed
session compares against the header it actually sent before the restart.
Forks start from the forked-in history, so nothing is replayed for messages
that were already there.

## Configuration

```yaml
- insert:
    - id: tools-changed-reminder
      name: 'dsh-tools-changed-reminder'
      config:
        frame: true    # false injects the bare lines without <system-reminder>
```

## Compatibility

Tested with **DSH 0.2.2-rc.5** and **DSH 0.3.0-rc.2**; no DSH version is
required or pinned (`engines.dsh: "*"` in the manifest and in the
plugin-market entry). The plugin uses only APIs both branches share — the
`system-prompt/assemble` and `agent/pre-step` waterfalls, the Session's
`requestHeader()`, and an ordinary `user/message` event — with one
feature-detected difference: the step's tool input (`context.toolSet` on
0.2.x, `context.toolStep` on 0.3.x). Runtime dependencies are caret ranges,
resolved from the plugin's own `node_modules`.

## Limits

- The model-facing wording is fixed English: the reminder is not localized
  (the plugin's own name and description shipped with the bundle are English
  too).
- The reminder names tools only. A tool whose **schema or description** changed
  while its name stayed the same produces no reminder — the harness itself
  logs no tool-addition/removal for that case.
- Nothing is injected on a session's first request: with no committed request
  header there is no "before" to compare against, so the initial tool set is
  never announced.
- The reminder is model-facing, not a UI notification. In the chat it appears
  as a collapsed context row with a summary; expand it to read the names.
- Injection happens at a step boundary. A change applied while the agent is
  idle is announced at its next step, together with the input that wakes it.
