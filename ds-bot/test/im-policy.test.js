import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IM_POLICY_DEFAULTS, parseImPolicy, storedImPolicy, migrateImPolicies } from '../src/shared/im-policy.js'

const policy = (extra = {}) => ({ ...IM_POLICY_DEFAULTS, ...extra })
const review = reason => policy({ migrationReview: reason })
const connection = (botId, wecom, extra = {}) => ({ platform: 'wecom', botId, ...(wecom === undefined ? {} : { wecom }), ...extra })
const migrate = (bots, connections) => migrateImPolicies(bots, connections).policies

test('Bot policy input is a complete strict aggregate and stored review stays safe', () => {
  assert.deepEqual(parseImPolicy(policy({ autoApprove: true, sessionMode: 'idle', idleMinutes: 1440 })), policy({ autoApprove: true, sessionMode: 'idle', idleMinutes: 1440 }))
  for (const given of [undefined, null, [], {}, { autoApprove: true }, policy({ autoApprove: 1 }), policy({ sessionMode: 'bad' }), policy({ idleMinutes: 0 }), policy({ idleMinutes: 1441 }), policy({ idleMinutes: 1.5 }), policy({ idleMinutes: '30' }), policy({ extra: true }), review('conflict')]) assert.throws(() => parseImPolicy(given))
  assert.deepEqual(storedImPolicy(policy()), policy())
  assert.deepEqual(storedImPolicy(policy({ autoApprove: true, migrationReview: 'conflict' })), review('conflict'))
  assert.deepEqual(storedImPolicy(null), review('invalid'))
  assert.deepEqual(storedImPolicy({ autoApprove: true }), review('invalid'))
  assert.deepEqual(storedImPolicy(review('invalid')), review('invalid'))
})

test('migration preserves a single legacy partial policy, never changes input, and leaves absent Bots legacy', () => {
  const bots = { a: {}, b: {} }
  const connections = { c: connection('a', { autoApprove: true, sessionMode: 'idle' }), orphan: connection('gone', null), other: { platform: 'telegram', botId: 'b', wecom: policy() } }
  const before = JSON.stringify({ bots, connections })
  assert.deepEqual(migrate(bots, connections), { a: policy({ autoApprove: true, sessionMode: 'idle' }) })
  assert.equal(JSON.stringify({ bots, connections }), before)
  assert.deepEqual(migrate({ a: {} }, { c: connection('a') }), {})
})

test('migration considers every default and conversation reference without widening admission', () => {
  const open = policy({ autoApprove: true, sessionMode: 'idle' })
  assert.deepEqual(migrate({ a: {} }, { x: connection('a', open), y: connection('a', open) }), { a: open })
  for (const second of [undefined, policy({ autoApprove: false, sessionMode: 'idle' }), policy({ autoApprove: true }), null, { idleMinutes: '30' }]) {
    const result = migrate({ a: {} }, { x: connection('a', open), y: connection('a', second) })
    assert.deepEqual(result.a, review(second === null || second?.idleMinutes === '30' ? 'invalid' : 'conflict'))
  }
  const cross = { x: connection('a', open, { chats: { dm: { target: { botId: 'b' } }, again: { target: { botId: 'a' } } } }) }
  assert.deepEqual(migrate({ a: {}, b: {} }, cross), { a: open, b: policy({ sessionMode: 'idle' }) })
  const manualDefault = { ...cross, y: connection('b', policy({ sessionMode: 'idle' })) }
  assert.deepEqual(migrate({ a: {}, b: {} }, manualDefault), { a: open, b: policy({ sessionMode: 'idle' }) })
  const targetConflict = { ...cross, y: connection('other', policy(), { chats: { dm: { target: { botId: 'b' } } } }) }
  assert.deepEqual(migrate({ b: {} }, targetConflict), { b: review('conflict') })
})

test('stored Bot policy wins, invalid never borrows legacy access, reviews are idempotent', () => {
  const connections = { c: connection('a', policy({ autoApprove: true })) }
  assert.deepEqual(migrate({ a: { imPolicy: policy({ sessionMode: 'new' }) } }, connections), { a: policy({ sessionMode: 'new' }) })
  assert.deepEqual(migrate({ a: { imPolicy: null } }, connections), { a: review('invalid') })
  for (const reason of ['conflict', 'invalid']) assert.deepEqual(migrate({ a: { imPolicy: review(reason) } }, {}), { a: review(reason) })
})
