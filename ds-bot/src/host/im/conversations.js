import { randomBytes } from 'node:crypto'
import { imConversationScope, needsNewImConversation, storedImPolicy } from '../../shared/im-policy.js'

const reusable = task => task?.origin === 'im' && ['running', 'waiting_work', 'waiting_approval', 'completed'].includes(task.status)
const fail = message => Object.assign(new Error(message), { code: 'bot/stale' })

// The journal is saved in the team, together with the task allocation. A platform
// redelivery keeps its chosen task even when later messages rotated the pointer.
export function imConversations(rt) {
  const queues = new Map()
  const serial = (scope, work) => {
    const run = (queues.get(scope) ?? Promise.resolve()).catch(() => {}).then(work)
    queues.set(scope, run)
    void run.finally(() => { if (queues.get(scope) === run) queues.delete(scope) }).catch(() => {})
    return run
  }
  const scopeOf = (conn, chatKey, senderId, binding, botId) => imConversationScope({ connId: conn.id, chatKey, senderId, binding }, botId)
  const enabled = (conn, botId) => conn.platform === 'wecom' && rt.botOf(botId)?.imPolicy !== undefined
  const pinned = taskId => Object.values(rt.state.im?.connections ?? {}).some(conn =>
    Object.values(conn.imConversations ?? {}).some(pointer => pointer.taskId === taskId)
    || Object.values(conn.imAdmissions ?? {}).some(entry => entry.taskId === taskId && entry.phase !== 'admitted'))

  const confirming = new Map()
  const commit = async (conn, requestId, sessionId, durable = false) => {
    const entry = conn.imAdmissions?.[requestId]
    if (entry === undefined || entry.sessionId !== sessionId) return false
    const found = rt.taskById(entry.taskId)
    if (found?.task.origin !== 'im' || found.task.imScope !== entry.scope
      || imConversationScope(found.task.imOrigin, found.bot.id) !== entry.scope) return false
    if (entry.phase === 'admitted') {
      // A prior durable proof can outlive a failed team-state save.
      await rt.save({ required: true })
      return true
    }
    if (!durable && await rt.confirmSessionFlushed?.(sessionId, requestId) !== true) return false
    entry.phase = 'admitted'
    const pointers = (conn.imConversations ??= {})
    const previousAt = pointers[entry.scope]?.lastBusinessReceivedAt
    if (previousAt === undefined || entry.receivedAt >= previousAt) pointers[entry.scope] = { taskId: entry.taskId, lastBusinessReceivedAt: entry.receivedAt }
    // Never evict an outstanding reservation; it is its crash-safe allocation receipt.
    const completed = Object.keys(conn.imAdmissions).filter(key => conn.imAdmissions[key].phase === 'admitted')
    for (const key of completed.slice(0, Math.max(0, completed.length - 200))) delete conn.imAdmissions[key]
    await rt.save({ required: true })
    return true
  }
  const admitted = (sessionId, requestId, durable = false) => {
    if (typeof sessionId !== 'string' || typeof requestId !== 'string') return Promise.resolve(false)
    const conn = Object.values(rt.state.im?.connections ?? {}).find(item => item.imAdmissions?.[requestId]?.sessionId === sessionId)
    if (conn === undefined) return Promise.resolve(false)
    const key = JSON.stringify([conn.id, requestId])
    // A native inbox insertion can race the prompt acknowledgement's first flush.
    // Run its own barrier afterwards rather than losing the later admission signal.
    const run = (confirming.get(key) ?? Promise.resolve()).catch(() => {}).then(() => commit(conn, requestId, sessionId, durable))
    confirming.set(key, run)
    void run.finally(() => { if (confirming.get(key) === run) confirming.delete(key) }).catch(() => {})
    return run
  }

  const business = ({ conn, origin, botId, requestId, receivedAt, current, send }) => {
    const scope = imConversationScope(origin, botId)
    return serial(scope, async () => {
      if (!current()) throw fail('This IM binding is no longer active')
      const bot = rt.botOf(botId)
      if (bot === undefined) throw fail('Bot no longer exists')
      const admissions = (conn.imAdmissions ??= {})
      const pointers = (conn.imConversations ??= {})
      let entry = admissions[requestId]
      if (entry !== undefined && entry.scope !== scope) throw fail('This IM request belongs to a different source')
      if (entry === undefined) {
        const pointer = pointers[scope]
        const previous = pointer === undefined ? undefined : rt.taskById(pointer.taskId)?.task
        const fresh = needsNewImConversation(storedImPolicy(bot.imPolicy), pointer, receivedAt) || !reusable(previous)
        entry = admissions[requestId] = {
          scope, taskId: fresh ? `k_${randomBytes(6).toString('hex')}` : pointer.taskId,
          receivedAt, phase: 'reserved',
        }
        await rt.save({ required: true })
      }
      if (!current()) throw fail('This IM binding is no longer active')
      if (entry.phase === 'admitted') return { sessionId: entry.sessionId, alreadyAdmitted: true }
      let task = rt.taskById(entry.taskId)?.task
      if (task === undefined) {
        if (entry.phase !== 'reserved') throw fail('The receiving IM task is no longer available')
        const now = Date.now()
        const opened = await rt.openTaskPart(bot, rt.chatOf(bot.id), {
          id: entry.taskId, title: 'IM conversation', origin: 'im', status: 'running',
          createdAt: now, updatedAt: now, imOrigin: origin, imScope: scope,
        }, { fork: false })
        task = opened.task
        await rt.save({ required: true })
      }
      if (task.origin !== 'im' || task.imScope !== scope) throw fail('This task belongs to a different IM source')
      if (!current()) throw fail('This IM binding is no longer active')
      await rt.reopenImTask(task.id)
      entry.sessionId = task.sessionId
      entry.phase = 'session-ready'
      await rt.save({ required: true })
      if (!current()) throw fail('This IM binding is no longer active')
      const result = await send(task.sessionId)
      if (result === undefined) return result
      const receivingSessionId = result.sessionId ?? task.sessionId
      const durable = await admitted(receivingSessionId, requestId, result.durable === true)
      return durable ? { ...result, durable: true } : result
    })
  }
  return { enabled, scopeOf, business, pinned, admitted }
}
