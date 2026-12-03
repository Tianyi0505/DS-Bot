import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, LlmAdapter } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as SessionPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createRuntime } from '../index.js'
import { adapters } from '../src/host/im/platforms/index.js'
import { fakeContext } from './fake-ctx.js'

const waitFor = async (check, label, timeout = 5000) => {
  const until = Date.now() + timeout
  while (!check() && Date.now() < until) await delay(10)
  assert.ok(check(), label)
}
const textOf = message => (message?.content ?? []).map(block => block.text ?? '').join('\n')

// Like fg-handoff-loop, only the host context and public controller contract are glue.
// All inbox, Session events, model completion and delivery below are native DSH work.
async function realImLoop(t, sessionMode) {
  const home = mkdtempSync(join(tmpdir(), 'ds-bot-im-loop-'))
  const workDir = join(home, 'team')
  mkdirSync(workDir, { recursive: true })
  writeFileSync(join(home, 'state.json'), JSON.stringify({
    version: 1, mainBotIds: ['a'], workspaceId: 'w1',
    bots: { a: { id: 'a', name: 'Chief', role: 'Boss', sessionId: 'dm-a', createdAt: 1 } },
    rooms: {}, agents: {}, exchanges: [], exchangeTurns: {}, works: {}, questions: {}, views: {},
    prefs: { backgroundAfterSec: 0 }, revision: 0,
  }))
  const trace = []
  const record = value => trace.push({ n: trace.length, ...value })
  const root = new Context()
  const agents = new Map()
  const prompts = []
  const creations = []
  const modelCalls = []
  const sent = []
  const warnings = []
  let rt, ctx, handlers, nextSession = 0, stopped = false
  const originalAdapter = adapters.wecom
  const stateMeta = sid => ({
    hasOrigin: rt?.captureImOrigin?.(sid) !== undefined,
    taskStatus: rt?.taskBySession?.(sid)?.task?.status
      ?? rt?.state?.bots?.a?.tasks?.find(task => task.sessionId === sid)?.status,
    sendCount: sent.length,
  })
  t.after(async () => {
    try {
      for (const agent of agents.values()) agent.cancel({ kind: 'disposed' })
      await Promise.allSettled([...agents.values()].map(agent => agent.whenIdle()))
      await rt?.imWhenIdle?.()
      await ctx?.dispose()
      await root.fiber.dispose()
    } finally {
      adapters.wecom = originalAdapter
      rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 })
      if (handlers !== undefined) assert.equal(stopped, true, 'test cleanup must stop the platform adapter')
      t.diagnostic(JSON.stringify({ cleanup: { platformStopped: stopped, adapterRestored: adapters.wecom === originalAdapter } }))
    }
  })
  await mountAgentLoopTestDependencies(root)
  await root.plugin(SessionPersistence, { root: join(home, 'sessions') })
  class MockModel extends LlmAdapter {
    async resolveModel(provider, id) {
      return { provider, id, name: id, inputModalities: ['text'], context: { contextWindow: 100000 } }
    }
    async *stream(options) {
      modelCalls.push({ sessionId: options.sessionId, userTexts: options.messages.filter(message => message.role === 'user').map(textOf) })
      record({ stage: 'model', sessionId: options.sessionId, ...stateMeta(options.sessionId) })
      const text = `IM_MODEL_REPLY_${modelCalls.length}`
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    }
  }
  root.llm.registerAdapter(['im-loop-test'], new MockModel())
  await mountAgentLoopTestHarness(root)
  root.on('session/flush', async () => {})
  const makeAgent = async sid => {
    const agent = await root.agentLoop.create(SessionId(sid), { provider: 'im-loop-test', model: 'mock', cwd: workDir })
    agents.set(sid, agent)
    return agent
  }
  await makeAgent('dm-a')
  const workspaceRegistry = {
    get: () => ({ id: 'w1', path: workDir }), list: () => [{ id: 'w1', path: workDir }],
    resolveByPath: async () => undefined, create: async path => ({ id: 'w1', path }), archiveSession: async () => {},
  }
  const sessionController = {
    resolveAgent: async sid => ({ agent: agents.get(sid) ?? root.agents.get(sid) }),
    create: async () => {
      const sessionId = `im-native-${++nextSession}`
      creations.push({ kind: 'create', sessionId })
      await makeAgent(sessionId)
      return { sessionId }
    },
    fork: async () => { throw new Error('IM business tasks must create a clean Session, not fork foreground') },
    selectModel: async () => {},
    page: async () => ({ records: [], hasMore: false }),
    inspect: async sid => ({ events: agents.get(sid)?.session.snapshotEvents() ?? [] }),
    // Public DSH controller contract: do not emit synthetic inbox/session/assistant events.
    prompt: async request => {
      prompts.push(request)
      record({ stage: 'prompt', sessionId: request.sessionId, requestId: request.requestId, mode: request.mode })
      const agent = agents.get(request.sessionId)
      assert.ok(agent, 'prompt must target a real DSH agent')
      const message = createUserMessage({ content: request.content, source: { kind: 'user', rpcId: request.requestId } })
      if (request.mode === 'steer') agent.steer(message)
      else agent.followup(message)
      return { ok: true }
    },
  }
  const services = {
    agents: root.agents, llm: root.llm, sessions: root.sessions, tools: root.tools,
    workspaceRegistry, sessionController, sessionTitle: { rename: async () => {} },
  }
  ctx = fakeContext({ services })
  Object.assign(ctx, services)
  ctx.logger.warn = (...args) => warnings.push(String(args[0]))
  // Forward events emitted by the real engine, preserving runtime listener order.
  root.on('session/event', (session, event) => {
    const source = event.data?.source
    const meta = { sessionId: session.id, type: event.type, seq: event.seq, turn: event.data?.turn,
      dataKeys: Object.keys(event.data ?? {}),
      sourceKind: source?.kind, rpcId: source?.rpcId, sourceRole: source?.role }
    record({ stage: 'event-before', ...meta, ...stateMeta(session.id) })
    for (const listener of ctx.listeners.get('session/event') ?? []) if (listener.length >= 2) listener(session, event)
    record({ stage: 'event-after', ...meta, ...stateMeta(session.id) })
  })
  for (const name of ['agent/inbox/inserted', 'agent/inbox/discarded', 'agent/assistant-stream']) {
    root.on(name, payload => {
      record({ stage: name, sessionId: payload.agent?.id ?? payload.agent?.session?.id,
        sourceKind: payload.message?.source?.kind, rpcId: payload.message?.source?.rpcId })
      for (const listener of ctx.listeners.get(name) ?? []) listener(payload)
    })
  }
  root.on('agent/pre-step', (request, next) => {
    const chain = ctx.listeners.get('agent/pre-step') ?? []
    const run = index => index < chain.length ? chain[index](request, () => run(index + 1)) : next()
    return run(0)
  })
  adapters.wecom = {
    id: 'wecom', buttons: false,
    check: async () => ({ account: { id: 'mock-wecom', name: 'Mock WeCom' } }),
    connect(_fields, _env, connected) {
      handlers = connected
      connected.onStatus({ state: 'ready', account: { id: 'mock-wecom', name: 'Mock WeCom' } })
      return {
        send: async (chat, body) => {
          sent.push({ chat, ...body })
          record({ stage: 'adapter.send', chatKey: chat.key, sendCount: sent.length })
          return { messageId: `out-${sent.length}` }
        },
        typing: async () => {},
        stop: () => { stopped = true },
      }
    },
  }
  rt = createRuntime(ctx, { home })
  const displayItems = rt.displayItems
  rt.displayItems = (sid, events, ...rest) => {
    const result = displayItems(sid, events, ...rest)
    record({ stage: 'displayItems', sessionId: sid, eventTypes: events?.map(event => event.type),
      itemKinds: result.map(item => item.kind), ...stateMeta(sid) })
    return result
  }
  await rt.load()
  await rt.updateBot('a', { imPolicy: { autoApprove: false, sessionMode, idleMinutes: 30 } })
  const connection = await rt.imEndpoint('im-add', {
    platform: 'wecom', botId: 'a', fields: { botId: 'wecom-test', secret: 'mock-not-a-secret' },
  })
  const conn = () => rt.state.im.connections[connection.id]
  conn().paired.push({ id: 'u1', name: 'Test User', at: 1 })
  await rt.save()
  await waitFor(() => handlers !== undefined, 'fake platform must connect')
  const inbound = (messageId, receivedAt, text = 'Synthetic IM business input') => handlers.onMessage({
    chat: { key: 'dm-u1', kind: 'direct', title: 'Test direct chat' },
    sender: { id: 'u1', name: 'Test User' }, text, messageId, receivedAt,
  })
  const drain = async () => {
    await Promise.all([...agents.values()].map(agent => agent.whenIdle()))
    await rt.imWhenIdle()
    await delay(30)
    await rt.imWhenIdle()
  }
  const diagnostic = label => {
    const metadata = { label, sessionMode, prompts: prompts.length, modelCalls: modelCalls.length,
      sends: sent.length, stopped,
      tasks: rt.state.bots.a.tasks?.map(({ id, sessionId, origin, status }) => ({ id, sessionId, origin, status })),
      admissionPhases: Object.values(conn().imAdmissions ?? {}).map(({ phase, sessionId, receivedAt }) => ({ phase, sessionId, receivedAt })),
      pointers: Object.values(conn().imConversations ?? {}), warnings, trace }
    t.diagnostic(JSON.stringify(metadata))
  }
  return { rt, home, agents, prompts, creations, modelCalls, sent, trace, conn, inbound, drain, diagnostic }
}

for (const sessionMode of ['new', 'idle']) {
  test(`native WeCom ${sessionMode}: inbound business -> real DSH model -> original chat reply and durable admission`, { timeout: 20000 }, async t => {
    const rig = await realImLoop(t, sessionMode)
    try {
      await rig.inbound('business-1', 100_000)
      await rig.drain()
      const first = rig.rt.state.bots.a.tasks[0]
      assert.equal(first.origin, 'im')
      assert.notEqual(first.sessionId, 'dm-a')
      assert.equal(first.inheritedSegments, undefined)
      assert.equal(first.contextSummary, undefined)
      assert.equal(rig.creations.length, 1)
      const events = rig.agents.get(first.sessionId).session.snapshotEvents()
      const user = events.find(event => event.type === 'user/message' && event.data?.source?.rpcId === rig.prompts[0]?.requestId)
      assert.ok(user, 'native engine must append the exact IM user/message')
      assert.equal(user.data.source.kind, 'user')
      assert.ok(rig.trace.some(item => item.stage === 'agent/inbox/inserted' && item.sessionId === first.sessionId))
      assert.ok(rig.modelCalls.some(call => call.sessionId === first.sessionId && call.userTexts.some(text => text.includes('Synthetic IM business input'))))
      assert.equal(rig.modelCalls.some(call => call.sessionId === 'dm-a'), false)
      assert.ok(rig.sent.some(job => job.chat.key === 'dm-u1' && job.text?.includes('IM_MODEL_REPLY_1')), 'native model reply must be sent back to original WeCom chat')
      assert.equal(first.status, 'completed')
      await rig.rt.save({ required: true })
      assert.deepEqual(rig.rt.taskOwners.get(first.sessionId), { botId: 'a', taskId: first.id })
      assert.equal(rig.rt.selfOf(first.sessionId), 'a', 'completed IM ownership survives reindex without waking a foreground session')
      await rig.rt.reconcileTasksAfterRestart()
      assert.equal(first.status, 'completed', 'legacy task retirement must not stop or archive IM conversations')
      const requestId = rig.prompts[0].requestId
      assert.equal(rig.conn().imAdmissions[requestId].phase, 'admitted', 'native asynchronous admission must not remain session-ready')
      const pointer = Object.values(rig.conn().imConversations)[0]
      assert.equal(pointer.taskId, first.id)
      assert.equal(pointer.lastBusinessReceivedAt, 100_000)
      const disk = JSON.parse(readFileSync(join(rig.home, 'state.json'), 'utf8')).im.connections[rig.conn().id]
      assert.equal(disk.imAdmissions[requestId].phase, 'admitted')
      assert.equal(Object.values(disk.imConversations)[0].lastBusinessReceivedAt, 100_000)
      const promptsBefore = rig.prompts.length, modelsBefore = rig.modelCalls.length, sendsBefore = rig.sent.length
      await rig.inbound('business-1', 999_999)
      await rig.drain()
      assert.equal(rig.prompts.length, promptsBefore, 'platform redelivery must not prompt again')
      assert.equal(rig.modelCalls.length, modelsBefore, 'platform redelivery must not call the model again')
      assert.equal(rig.sent.length, sendsBefore, 'platform redelivery must not duplicate output')
      assert.equal(Object.values(rig.conn().imConversations)[0].lastBusinessReceivedAt, 100_000)
      await rig.inbound('business-2', 100_001, 'Synthetic second business input')
      await rig.drain()
      if (sessionMode === 'idle') {
        assert.equal(rig.creations.length, 1, 'within idle window must reuse completed IM task')
        assert.equal(rig.prompts.at(-1).sessionId, first.sessionId)
      } else {
        assert.equal(rig.creations.length, 2, 'new mode must allocate one clean task for each distinct business input')
        assert.notEqual(rig.prompts.at(-1).sessionId, first.sessionId)
      }
      assert.equal(rig.sent.filter(job => job.chat.key === 'dm-u1' && job.text?.includes('IM_MODEL_REPLY_')).length, 2)
      assert.equal(Object.values(rig.conn().imConversations)[0].lastBusinessReceivedAt, 100_001)
      assert.equal(rig.conn().imAdmissions[rig.prompts.at(-1).requestId].phase, 'admitted')
      assert.equal(first.status, 'completed')
      const latestPointer = JSON.stringify(rig.conn().imConversations)
      await rig.inbound('business-1', 2_000_000)
      await rig.drain()
      assert.equal(rig.prompts.length, promptsBefore + 1, 'old redelivery after pointer rotation/reuse must remain deduplicated')
      assert.equal(rig.sent.length, sendsBefore + 1)
      assert.equal(JSON.stringify(rig.conn().imConversations), latestPointer, 'old redelivery must not roll back the pointer or idle clock')
      assert.equal(rig.rt.state.bots.a.sessionId, 'dm-a')
      rig.diagnostic('PASS complete native IM pipeline')
    } catch (error) {
      rig.diagnostic(`FAIL ${error.message}`)
      throw error
    }
  })
}
