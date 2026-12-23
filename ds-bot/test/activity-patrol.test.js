import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createActivityPatrol } from '../src/host/im/activity-patrol.js'

function fixture(t, protocol) {
  const directory = mkdtempSync(join(tmpdir(), 'dsb-patrol-'))
  mkdirSync(join(directory, 'scripts'))
  writeFileSync(join(directory, 'scripts', 'patrol.js'), `let input='';process.stdin.on('data',c=>input+=c);process.stdin.on('end',async()=>{const value=await globalThis.handler(JSON.parse(input));process.stdout.write(JSON.stringify(value))})`)
  const route = 'a'.repeat(64)
  const calls = []
  const state = { alive: true, sent: [], messages: [] }
  const target = { sub: 7, recipient: 'u1', route, botId: 'bot', sessionId: 'session' }
  const run = async (_directory, input) => {
    calls.push(input)
    return protocol(input, target, state)
  }
  const patrol = createActivityPatrol({
    directory,
    run,
    routeFor: () => state.alive ? target : undefined,
    ownedSession: () => state.alive,
    sendRaw: async (_target, content) => { state.sent.push(content) },
    sendAnalysis: async (_target, message) => { state.messages.push(message) },
  })
  t.after(() => { patrol.dispose(); rmSync(directory, { recursive: true, force: true }) })
  return { patrol, calls, state, target, route }
}

test('registration uses a paired route and repeats idempotently', async t => {
  const f = fixture(t, async (input, target) => input.op === 'register' ? { registered: true, sub: target.sub } : {})
  assert.deepEqual(await f.patrol.register('session', 7), { registered: true, sub: 7 })
  assert.deepEqual(await f.patrol.register('session', 7), { registered: true, sub: 7 })
  assert.equal(f.calls.length, 2)
  f.patrol.dispose()
  await assert.rejects(f.patrol.register('session', 7), /stopped/)
})

test('raw event sends UTF-8 chunks before ack and analysis wake', async t => {
  const f = fixture(t, async (input, target) => {
    if (input.op === 'register') return { registered: true, sub: target.sub }
    if (input.op === 'list') return { items: [target] }
    if (input.op === 'tick') return { items: [{ event: 11, stage: 'raw', lease: 3, content: '界'.repeat(2000) }] }
    if (input.op === 'rawAck') return { confirmed: true }
    if (input.op === 'analysis') return { event: 11, stage: 'analysis', lease: 3, content: 'alarm' }
    return {}
  })
  await f.patrol.register('session', 7)
  await f.patrol.tick()
  assert.equal(f.state.sent.length, 2)
  assert.ok(f.state.sent.every(part => Buffer.byteLength(part) <= 3500))
  assert.deepEqual(f.calls.filter(call => call.op === 'rawAck').map(call => call.receipt), [{ sent: true, recipient: 'u1' }])
  assert.equal(f.state.messages.length, 1)
  assert.equal(f.state.messages[0].source.kind, 'schedule')
  assert.match(f.state.messages[0].content[0].text, /\[im-route:[a-f0-9]{64}\]/)
})

test('raw acknowledgement failure never wakes analysis', async t => {
  const f = fixture(t, async (input, target) => {
    if (input.op === 'register') return { registered: true, sub: target.sub }
    if (input.op === 'list') return { items: [target] }
    if (input.op === 'tick') return { items: [{ event: 11, stage: 'raw', lease: 3, content: 'raw' }] }
    if (input.op === 'rawAck') return { confirmed: false }
    return { event: 11, stage: 'analysis', lease: 3, content: 'alarm' }
  })
  await f.patrol.register('session', 7)
  await f.patrol.tick()
  assert.equal(f.state.messages.length, 0)
  assert.equal(f.calls.some(call => call.op === 'analysis'), false)
})

test('empty list never calls tick or wakes a session', async t => {
  const f = fixture(t, async input => input.op === 'list' ? { items: [] } : {})
  await f.patrol.tick()
  assert.deepEqual(f.calls.map(call => call.op), ['list'])
  assert.equal(f.state.messages.length, 0)
})
