import test from 'node:test'
import assert from 'node:assert/strict'
import { installImTasks } from '../src/host/im/tasks.js'

function rig() {
  let listener
  const task = { id: 'im-task', origin: 'im', sessionId: 'im-session', status: 'running' }
  const bot = { id: 'bot', tasks: [task] }
  const agent = { inbox: { nextStep: [{ id: 'step' }], nextTurn: [{ id: 'turn' }], remove(id) { this.nextStep = this.nextStep.filter(x => x.id !== id); this.nextTurn = this.nextTurn.filter(x => x.id !== id) } }, cancel() { this.cancelled = true } }
  const rt = {
    ctx: { on(name, fn) { listener = fn }, get(name) { return name === 'agents' ? new Map([['im-session', agent]]) : undefined } },
    state: { questions: {}, views: {} }, live: new Map(), warn() {}, save: async () => {},
    taskById: id => id === task.id ? { bot, task } : undefined,
    taskBySession: id => id === task.sessionId ? { bot, task } : undefined,
    stopSubagents: async () => { rt.childStops++ }, childStops: 0,
  }
  installImTasks(rt)
  const end = async reason => { listener({ id: task.sessionId }, { type: 'turn/end', data: { reason: reason ?? { kind: 'completed' } } }); await new Promise(resolve => setImmediate(resolve)) }
  return { rt, task, agent, end }
}

test('IM lifecycle settles completed without dropping transport ownership, then reopens', async () => {
  const { rt, task, agent, end } = rig()
  agent.inbox.nextStep = []; agent.inbox.nextTurn = []
  await end()
  assert.equal(task.status, 'completed')
  assert.equal(await rt.reopenImTask(task.id), task.sessionId)
  assert.equal(task.status, 'running')
  assert.equal(task.endedAt, undefined)
})

test('IM lifecycle keeps cards, approvals, and native children stoppable', async () => {
  for (const hold of ['question', 'view', 'approval', 'child']) {
    const { rt, task, agent, end } = rig()
    agent.inbox.nextStep = []; agent.inbox.nextTurn = []
    if (hold === 'question') rt.state.questions[task.sessionId] = {}
    if (hold === 'view') rt.state.views[task.sessionId] = {}
    if (hold === 'approval') rt.waitsForApproval = () => true
    if (hold === 'child') rt.hasSubagents = () => true
    await end()
    assert.equal(task.status, hold === 'approval' ? 'waiting_approval' : hold === 'child' ? 'running' : 'waiting_work')
    assert.equal(await rt.stopImTask('bot', task.id), true)
    assert.equal(rt.childStops, 1)
    assert.equal(agent.cancelled, true)
  }
})

test('IM stop is source scoped, clears queued business, and never invokes foreground stop', async () => {
  const { rt, task, agent } = rig()
  assert.equal(await rt.stopImTask('other-bot', task.id), false)
  assert.equal(await rt.stopImTask('bot', task.id), true)
  assert.equal(task.status, 'stopped')
  assert.deepEqual(agent.inbox.nextStep, [])
  assert.deepEqual(agent.inbox.nextTurn, [])
  assert.equal(agent.cancelled, true)
  await assert.rejects(rt.reopenImTask(task.id), { code: 'bot/stale' })
})

test('IM settlement and reopen required-save failures roll back and remain retryable', async () => {
  const { rt, task, agent, end } = rig()
  agent.inbox.nextStep = []; agent.inbox.nextTurn = []
  let fail = true
  rt.save = async () => { if (fail) throw new Error('mock save failed') }
  await end()
  assert.equal(task.status, 'running')
  assert.equal(task.endedAt, undefined)
  fail = false
  await end()
  assert.equal(task.status, 'completed')
  const endedAt = task.endedAt
  fail = true
  await assert.rejects(rt.reopenImTask(task.id), /mock save failed/)
  assert.equal(task.status, 'completed')
  assert.equal(task.endedAt, endedAt)
  fail = false
  await rt.reopenImTask(task.id)
  assert.equal(task.status, 'running')
})
