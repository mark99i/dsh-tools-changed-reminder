/**
 * dsh-tools-changed-reminder — inject a model-facing reminder that names the
 * tools added to and removed from the next model step of a chat.
 *
 * WHAT IT DOES
 *
 * When the set of tools a model can call changes between two steps of the
 * same chat, this plugin appends one durable `<system-reminder>` message to
 * the step that admits the new set:
 *
 *   <system-reminder>
 *   The following tools were removed: a, b
 *   The following tools were added: c
 *   </system-reminder>
 *
 * The wording is fixed English; the plugin carries no localization of the
 * reminder.
 *
 * The reminder covers EVERY tool change, not just MCP: plugin installs and
 * removals, skill/office/team/session-query tool registrations, per-agent
 * restrictions (`ctx.tools.restrict`, the MCP toggle, …), and conditional
 * registrations that only activate for some steps (`when`, e.g. the Agent
 * Teams toggle or a web provider becoming ready). The comparison is done over
 * the exact admitted tool set of the step, i.e. the same set the agent loop
 * sends to the model, so the reminder matches the harness's own
 * `tool-addition` / `tool-removal` developer message 1:1 — including the
 * `deferLoading`/conditional cases a registry-level diff would get wrong.
 *
 * WHY THE PRE-STEP WATERFALL (and not `agent.inject()`)
 *
 * `agent.inject()` queues context for the NEXT admitted step: the loop claims
 * its inbox batch before the step is prepared, so a message injected from a
 * tool-change event misses the request that introduces the change (and, when
 * the change lands in a turn's last step, it can only arrive in a later turn).
 * The `agent/pre-step` waterfall is the one documented place where a plugin
 * can put a message into the step currently being admitted ("Reject a
 * proposed step or replace the messages that enter it"), and the agent loop
 * commits that message as a durable `user/message` session event BEFORE it
 * builds the request. The reminder therefore rides the very request whose
 * tool set changed, is reconstructed from the log on resume/fork just like
 * every other message, and renders in the chat as a collapsed context row
 * (source kind `tools-changed-reminder/notice`, form `notice`), not as a user
 * bubble.
 *
 * WHERE THE TOOL SET COMES FROM
 *
 * The step's admitted set exists only inside step preparation: the loop
 * resolves it and hands it to prompt assembly, then the pre-step waterfall
 * runs without it. This plugin reads it from the `system-prompt/assemble`
 * waterfall, whose `context.agent` is the requesting Agent and whose `scope`
 * identifies the same agent. The shape of the step's tool input differs
 * between DSH branches and is feature-detected, never read from a version:
 *
 * - 0.2.x passes the step's `ResolvedToolSet` as `context.toolSet`; its
 *   `view(agent)` admits only the requesting agent's entries.
 * - 0.3.x replaces it with the captured `ToolStep` as `context.toolStep`;
 *   its `declarations` are the root entries that step declares to its model.
 *
 * Both describe exactly the set the step's request declares. The baseline is
 * the Session's last committed request header (`session.requestHeader()`), so
 * the diff needs no plugin state: nothing is remembered between steps, a
 * rejected step simply reminds again on the next one, and a resumed session
 * compares against the header it actually sent before the restart.
 *
 * @module dsh-tools-changed-reminder
 */

import { randomUUID } from 'node:crypto'
import Schemastery from '@deepseek-ai/schemastery'

/** Durable `user/message` source kind of an injected reminder. */
export const SOURCE_KIND = 'tools-changed-reminder/notice'

/** Services this plugin requires; without them it stays inactive instead of throwing. */
export const inject = ['systemPrompt']

/** Plugin configuration. */
export const Config = Schemastery.object({
  frame: Schemastery.boolean().default(true).description(
    'Wrap the reminder in a <system-reminder> frame — the harness convention for system guidance '
    + 'carried by a user-role message. false injects the bare lines.',
  ),
})

/** Fixed model-facing wording; the summary is the one-line account on the collapsed chat row. */
const REMOVED_LABEL = 'The following tools were removed:'
const ADDED_LABEL = 'The following tools were added:'
const summaryOf = (added, removed) => `Tool set changed (+${added} / −${removed})`

/** Closing tag of the harness's system-reminder frame; escaped inside the body. */
const REMINDER_CLOSE = '</system-reminder>'

/** One-line summary bound committed to the durable log (`CONTEXT_SUMMARY_MAX_CHARS`). */
const SUMMARY_MAX_CHARS = 120

/**
 * Bound a `notice` summary to the harness limit.
 * @param {string} summary - one-line account.
 * @returns {string} the account, ellipsized when too long.
 */
const boundSummary = (summary) => summary.length <= SUMMARY_MAX_CHARS
  ? summary
  : `${summary.slice(0, SUMMARY_MAX_CHARS - 1)}…`

/** In-place deep freeze: the harness freezes every published message graph. */
const deepFreeze = (value) => {
  const stack = [value]
  while (stack.length > 0) {
    const node = stack.pop()
    if (node === null || typeof node !== 'object') continue
    Object.freeze(node)
    for (const key of Object.keys(node)) stack.push(node[key])
  }
  return value
}

/**
 * Self-contained copy of the harness `createUserMessage` (plain-JSON wire
 * format), keeping this plugin free of a version-pinned `@deepseek-ai/dsh-llm`
 * dependency.
 * @param {object} input - message fields except `role` and `id`.
 * @returns {object} a frozen user message.
 */
const createUserMessage = input =>
  deepFreeze(structuredClone({ role: 'user', ...input, id: randomUUID() }))

/**
 * Collect the tool names of one admitted set.
 * @param {ReadonlyMap<string, object>} view - `ResolvedToolSet.view(scope)`.
 * @returns {Set<string>} admitted names.
 */
const namesOfView = (view) => {
  const names = new Set()
  for (const name of view.keys()) names.add(name)
  return names
}

/**
 * Collect the tool names one 0.3.x `ToolStep` declares to its model.
 * @param {{ declarations?: readonly { name?: unknown }[] }} toolStep - `context.toolStep`.
 * @returns {Set<string> | undefined} declared names, or undefined when the
 *   object does not carry a declaration list this plugin can read.
 */
const namesOfDeclarations = (toolStep) => {
  const declarations = toolStep?.declarations
  if (!Array.isArray(declarations)) return undefined
  const names = new Set()
  for (const declaration of declarations) {
    if (typeof declaration?.name === 'string') names.add(declaration.name)
  }
  return names
}

/**
 * Collect the tool names of one committed request header.
 * @param {{ tools?: readonly { name?: unknown }[] }} header - `session.requestHeader()`.
 * @returns {Set<string>} names sent in that request.
 */
const namesOfHeader = (header) => {
  const names = new Set()
  for (const tool of header.tools ?? []) {
    if (typeof tool?.name === 'string') names.add(tool.name)
  }
  return names
}

/**
 * Build the model-facing reminder text.
 * @param {object} input - change description and rendering options.
 * @param {string[]} input.added - sorted added tool names.
 * @param {string[]} input.removed - sorted removed tool names.
 * @param {boolean} input.frame - whether to wrap the lines in `<system-reminder>`.
 * @returns {string} message text.
 */
const reminderText = ({ added, removed, frame }) => {
  const lines = []
  if (removed.length > 0) {
    lines.push(`${REMOVED_LABEL} ${removed.join(', ').replaceAll(REMINDER_CLOSE, '<\\/system-reminder>')}`)
  }
  if (added.length > 0) {
    lines.push(`${ADDED_LABEL} ${added.join(', ').replaceAll(REMINDER_CLOSE, '<\\/system-reminder>')}`)
  }
  const body = lines.join('\n')
  return frame ? `<system-reminder>\n${body}\n</system-reminder>` : body
}

/**
 * Host plugin entry point.
 * @param {object} ctx - Cordis plugin context.
 * @param {object} config - validated plugin config.
 */
export function apply(ctx, config) {
  const frame = config?.frame !== false

  /**
   * Admitted tool names of the step being prepared, keyed by the exact Agent
   * object. One assembly per step writes the entry and the following
   * `agent/pre-step` consumes it, so nothing outlives the step.
   * @type {WeakMap<object, Set<string>>}
   */
  const admitted = new WeakMap()

  /**
   * Record the step's admitted tool set from prompt assembly — the exact set
   * the step's request will declare.
   * @param {object} context - `AssembleContext` of one assembly.
   */
  const record = (context) => {
    const agent = context?.agent
    if (agent === undefined || context.scope !== agent) return
    try {
      // 0.2.x: the step's ResolvedToolSet.
      if (context.toolSet !== undefined) {
        admitted.set(agent, namesOfView(context.toolSet.view(agent)))
        return
      }
      // 0.3.x: the captured ToolStep. A step captured for another agent must
      // not describe this one.
      if (context.toolStep !== undefined) {
        if (context.toolStep.agent !== undefined && context.toolStep.agent !== agent) return
        const names = namesOfDeclarations(context.toolStep)
        if (names !== undefined) admitted.set(agent, names)
      }
    } catch (error) {
      // A reading failure must never fail step preparation: the reminder is
      // optional, the model step is not.
      ctx.logger.warn(`tools-changed-reminder: could not read the step's admitted tools: ${String(error)}`)
    }
  }

  ctx.on('system-prompt/assemble', (_assembly, context, next) => {
    record(context)
    return next()
  })

  /**
   * Compare the step's admitted set with the Session's last committed request
   * header and append the reminder when they differ.
   * @param {object} payload - `agent/pre-step` payload.
   * @param {() => Promise<object>} next - downstream waterfall.
   * @returns {Promise<object>} the step decision, carrying the reminder.
   */
  const remind = async (payload, next) => {
    const decision = await next()
    if (decision.kind !== 'enter') return decision

    const { agent } = payload
    const current = admitted.get(agent)
    if (current === undefined) return decision
    admitted.delete(agent)

    let previous
    try {
      const header = agent.session.requestHeader()
      // No committed request yet: the model has never been offered a set, so
      // nothing can have changed for it.
      if (header === undefined) return decision
      previous = namesOfHeader(header)
    } catch (error) {
      ctx.logger.warn(`tools-changed-reminder: could not read the request header of "${String(agent.id)}": ${String(error)}`)
      return decision
    }

    const added = [...current].filter(name => !previous.has(name)).sort()
    const removed = [...previous].filter(name => !current.has(name)).sort()
    if (added.length === 0 && removed.length === 0) return decision

    const message = createUserMessage({
      content: [{ type: 'text', text: reminderText({ added, removed, frame }) }],
      source: {
        kind: SOURCE_KIND,
        form: 'notice',
        summary: boundSummary(summaryOf(added.length, removed.length)),
      },
    })
    return { ...decision, messages: [...decision.messages, message] }
  }

  ctx.on('agent/pre-step', (payload, next) => remind(payload, next))
}
