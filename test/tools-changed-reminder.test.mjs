/**
 * Behavioural tests for the Host half, run without installing the bundle.
 *
 * The harness is a small fake of exactly the two surfaces the plugin touches —
 * the `system-prompt/assemble` waterfall (which carries the step's tool input:
 * `ResolvedToolSet` on DSH 0.2.x, `ToolStep` on 0.3.x) and the `agent/pre-step`
 * waterfall (whose decision the agent loop commits as durable user messages) —
 * plus a fake Session that reports its last committed request header.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, Config, SOURCE_KIND, inject } from '../index.js'

/**
 * One fake Session whose committed request header the test controls.
 * @returns the session fixture.
 */
function makeSession() {
  let header
  return {
    id: 'session-test',
    requestHeader: () => header,
    /** Commit a request header with these tool names (no header before the first call). */
    commitHeader(names) {
      header = { config: { provider: 'p', model: 'm' }, tools: names.map(name => ({ name, description: '', parameters: {} })) }
    },
    /** Replace the header getter with a throwing one (log-recovery test). */
    breakHeader() {
      const self = this
      self.requestHeader = () => { throw new Error('log unavailable') }
    },
  }
}

/**
 * Mount the plugin against a fake Cordis context.
 * @param {object} [config] - raw plugin config (the harness validates defaults).
 * @returns the fixture used by the tests.
 */
function mount(config = {}) {
  const handlers = new Map()
  const warnings = []
  const ctx = {
    logger: {
      warn: message => warnings.push(String(message)),
      info: () => {},
      debug: () => {},
    },
    on(event, listener) {
      const listeners = handlers.get(event) ?? []
      listeners.push(listener)
      handlers.set(event, listeners)
      return () => {}
    },
  }
  apply(ctx, config)

  const fixture = {
    warnings,
    /** Run the registered `system-prompt/assemble` listener with a fake assembly context. */
    assemble(context) {
      const listener = handlers.get('system-prompt/assemble')?.[0]
      assert.ok(listener, 'the plugin listens to system-prompt/assemble')
      return listener({ sections: [], contexts: [], variables: {} }, context, async () => ({ sections: [], contexts: [], variables: {} }))
    },
    /** Record the 0.2.x admitted tool set of one step for an agent. */
    admit(agent, names) {
      const view = new Map(names.map(name => [name, { name }]))
      return fixture.assemble({ agent, scope: agent, toolSet: { view: () => view } })
    },
    /** Record the 0.3.x ToolStep input: a captured step whose declarations name the tools. */
    admitToolStep(agent, names, toolStepAgent = agent) {
      return fixture.assemble({
        agent,
        scope: agent,
        toolStep: { agent: toolStepAgent, declarations: names.map(name => ({ name })) },
      })
    },
    /** Run the registered `agent/pre-step` waterfall listener. */
    preStep(agent, decision = { kind: 'enter', messages: [] }) {
      const listener = handlers.get('agent/pre-step')?.[0]
      assert.ok(listener, 'the plugin listens to agent/pre-step')
      return listener(
        { agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal, modelSelection: { provider: 'p', model: 'm' } },
        async () => decision,
      )
    },
  }
  return fixture
}

/**
 * Agent fixture with its own session.
 * @param {object} session - the session fixture.
 * @returns the agent fixture.
 */
const makeAgent = session => ({ id: session.id, session })

/** The reminder messages a decision carries beyond its original batch. */
const injected = decision => decision.messages.slice(0)

test('manifest constants: the plugin injects systemPrompt and exports a notice source kind', () => {
  assert.deepEqual(inject, ['systemPrompt'])
  assert.equal(SOURCE_KIND, 'tools-changed-reminder/notice')
  assert.equal(typeof Config, 'function', 'the Config schema is a schemastery object')
  assert.deepEqual(Config({}), { frame: true }, 'documented default')
})

test('a first request is never announced: there is no previous tool set', async () => {
  const session = makeSession()
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'b'])
  const decision = await plugin.preStep(agent)

  assert.deepEqual(decision, { kind: 'enter', messages: [] })
})

test('added tools produce a system-reminder', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'c', 'b'])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 1)
  const [message] = injected(decision)
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.equal(message.content[0].type, 'text')
  assert.equal(
    message.content[0].text,
    '<system-reminder>\nThe following tools were added: b, c\n</system-reminder>',
  )
  assert.equal(message.source.kind, SOURCE_KIND)
  assert.equal(message.source.form, 'notice')
  assert.equal(message.source.summary, 'Tool set changed (+2 / −0)')
})

test('a ToolStep (DSH 0.3.x) declares the diff like the 0.2 admitted set', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admitToolStep(agent, ['a', 'c', 'b'])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 1)
  assert.equal(
    decision.messages[0].content[0].text,
    '<system-reminder>\nThe following tools were added: b, c\n</system-reminder>',
  )
})

test('a ToolStep also reports removals against the committed header', async () => {
  const session = makeSession()
  session.commitHeader(['a', 'gone'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admitToolStep(agent, ['a'])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 1)
  assert.equal(
    decision.messages[0].content[0].text,
    '<system-reminder>\nThe following tools were removed: gone\n</system-reminder>',
  )
  assert.equal(decision.messages[0].source.summary, 'Tool set changed (+0 / −1)')
})

test('a ToolStep captured for another agent records nothing', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admitToolStep(agent, ['a', 'b'], { id: 'other-agent' })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
})

test('a ToolStep without a readable declaration list records nothing', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.assemble({ agent, scope: agent, toolStep: { agent } })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
})

test('a failing ToolStep declaration read is warned about, never thrown', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()
  const toolStep = { agent, get declarations() { throw new Error('step closed') } }

  await plugin.assemble({ agent, scope: agent, toolStep })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
  assert.equal(plugin.warnings.length, 1)
  assert.match(plugin.warnings[0], /admitted tools/)
})

test('an empty ToolStep declaration list announces removal of every previously sent tool', async () => {
  const session = makeSession()
  session.commitHeader(['a', 'b'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admitToolStep(agent, [])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 1)
  assert.equal(
    decision.messages[0].content[0].text,
    '<system-reminder>\nThe following tools were removed: a, b\n</system-reminder>',
  )
})

test('removed tools are listed first; both sides ride one reminder', async () => {
  const session = makeSession()
  session.commitHeader(['a', 'gone', 'b'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'fresh'])
  const decision = await plugin.preStep(agent)

  const text = decision.messages[0].content[0].text
  assert.equal(
    text,
    '<system-reminder>\nThe following tools were removed: b, gone\nThe following tools were added: fresh\n</system-reminder>',
  )
  assert.equal(decision.messages[0].source.summary, 'Tool set changed (+1 / −2)')
})

test('an unchanged tool set injects nothing', async () => {
  const session = makeSession()
  session.commitHeader(['a', 'b'])
  const agent = makeAgent(session)
  const plugin = mount()
  const decision = { kind: 'enter', messages: [{ id: 'user-1', role: 'user' }] }

  await plugin.admit(agent, ['b', 'a'])
  const result = await plugin.preStep(agent, decision)

  assert.equal(result, decision, 'the decision is returned untouched')
})

test('a rejected step passes through and is not announced', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()
  const reject = { kind: 'reject' }

  await plugin.admit(agent, ['b'])
  const result = await plugin.preStep(agent, reject)

  assert.equal(result, reject)
})

test('frame: false injects the bare lines', async () => {
  const session = makeSession()
  session.commitHeader([])
  const agent = makeAgent(session)
  const plugin = mount({ frame: false })

  await plugin.admit(agent, ['x'])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages[0].content[0].text, 'The following tools were added: x')
})

test('the injected message is frozen like every published message graph', async () => {
  const session = makeSession()
  session.commitHeader([])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['x'])
  const decision = await plugin.preStep(agent)
  const [message] = decision.messages

  assert.equal(Object.isFrozen(message), true)
  assert.equal(Object.isFrozen(message.content), true)
  assert.equal(Object.isFrozen(message.content[0]), true)
  assert.equal(Object.isFrozen(message.source), true)
})

test('the recorded set is consumed once: a second step does not repeat the reminder', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'b'])
  const first = await plugin.preStep(agent)
  const second = await plugin.preStep(agent)

  assert.equal(first.messages.length, 1)
  assert.equal(second.messages.length, 0, 'no assembly ran, so nothing is compared')
})

test('once the loop commits the new header, the reminder is not repeated', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'b'])
  const first = await plugin.preStep(agent)
  assert.equal(first.messages.length, 1)

  // The agent loop commits the request header carrying the new declaration list.
  session.commitHeader(['a', 'b'])
  await plugin.admit(agent, ['a', 'b'])
  const second = await plugin.preStep(agent)
  assert.equal(second.messages.length, 0)
})

test('agents are isolated: another agent has no recorded admission', async () => {
  const sessionA = makeSession()
  sessionA.commitHeader(['a'])
  const sessionB = { id: 'other', requestHeader: () => ({ tools: [{ name: 'a' }] }) }
  const agentA = makeAgent(sessionA)
  const agentB = makeAgent(sessionB)
  const plugin = mount()

  await plugin.admit(agentA, ['a', 'b'])
  const decision = await plugin.preStep(agentB)

  assert.equal(decision.messages.length, 0)
})

test('assembly contexts without a step tool input (diagnostics) are ignored', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.assemble({ agent, scope: agent })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
})

test('an assembly whose scope is not the agent records nothing', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  const other = { id: 'other-scope' }
  await plugin.assemble({ agent, scope: other, toolSet: { view: () => new Map([['b', {}]]) } })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
})

test('a failing request-header read is warned about, never thrown', async () => {
  const session = makeSession()
  session.breakHeader()
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.admit(agent, ['a', 'b'])
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
  assert.equal(plugin.warnings.length, 1)
  assert.match(plugin.warnings[0], /request header/)
})

test('a failing admitted-set read is warned about, never thrown', async () => {
  const session = makeSession()
  session.commitHeader(['a'])
  const agent = makeAgent(session)
  const plugin = mount()

  await plugin.assemble({
    agent,
    scope: agent,
    toolSet: { view: () => { throw new Error('closed') } },
  })
  const decision = await plugin.preStep(agent)

  assert.equal(decision.messages.length, 0)
  assert.equal(plugin.warnings.length, 1)
  assert.match(plugin.warnings[0], /admitted tools/)
})

test('defaults apply when the row carries no config', async () => {
  const session = makeSession()
  session.commitHeader([])
  const agent = makeAgent(session)
  const plugin = mount(undefined)

  await plugin.admit(agent, ['x'])
  const decision = await plugin.preStep(agent)

  assert.match(decision.messages[0].content[0].text, /^<system-reminder>\nThe following tools were added: x\n<\/system-reminder>$/)
})
