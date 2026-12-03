import { isActiveTask, taskSessionIds } from '../threads.js'

// IM conversations are transport-owned threads, not the retired foreground/task
// delegation feature. Session creation and resolution still belong to SessionPool.
export function installImTasks(rt) {
  const { ctx, state } = rt
  const settling = new Map()
  const owned = taskId => {
    const found = rt.taskById(taskId)
    return found?.task.origin === 'im' ? found : undefined
  }
  const reopenImTask = async taskId => {
    await settling.get(taskId)
    const found = owned(taskId)
    if (!found || (!isActiveTask(found.task) && found.task.status !== 'completed')) {
      throw Object.assign(new Error('IM conversation cannot be resumed'), { code: 'bot/stale' })
    }
    const { task } = found
    const before = { ...task }
    task.status = 'running'
    task.updatedAt = Date.now()
    delete task.endedAt
    delete task.error
    try { await rt.save({ required: true }) } catch (error) {
      for (const key of ['status', 'updatedAt', 'endedAt', 'error']) {
        if (Object.hasOwn(before, key)) task[key] = before[key]
        else delete task[key]
      }
      throw error
    }
    return task.sessionId
  }
  const settle = (task, status, error) => {
    if (settling.has(task.id)) return settling.get(task.id)
    const run = (async () => {
      const before = { ...task }
      task.status = status
      task.updatedAt = Date.now()
      task.endedAt = task.updatedAt
      if (error !== undefined) task.error = String(error)
      try { await rt.save({ required: true }) } catch (failure) {
        for (const key of ['status', 'updatedAt', 'endedAt', 'error']) {
          if (Object.hasOwn(before, key)) task[key] = before[key]
          else delete task[key]
        }
        throw failure
      }
    })()
    settling.set(task.id, run)
    void run.finally(() => { if (settling.get(task.id) === run) settling.delete(task.id) }).catch(() => {})
    return run
  }
  const stopImTask = async (botId, taskId, reason = 'stopped') => {
    const found = owned(taskId)
    if (!found || found.bot.id !== botId || !isActiveTask(found.task)) return false
    const { task } = found
    try { await settle(task, 'stopped', reason) } finally {
      for (const sid of taskSessionIds(task)) {
        rt.cancelApprovals?.(sid)
        await rt.stopSubagents?.(sid)
        const agent = ctx.get?.('agents')?.get?.(sid)
        for (const message of [...(agent?.inbox?.nextStep ?? []), ...(agent?.inbox?.nextTurn ?? [])]) {
          agent.inbox.remove?.(message.id)
        }
        for (const job of rt.runningJobs?.(sid) ?? []) {
          try { ctx.get?.('jobs')?.kill(job.id, sid, reason) } catch {}
        }
        ctx.get?.('agents')?.get?.(sid)?.cancel?.({ kind: 'hook', reason })
      }
    }
    return true
  }
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const found = rt.taskBySession(session.id)
    if (found?.task.origin !== 'im' || found.task.sessionId !== session.id) return
    const { task } = found
    const reason = event.data?.reason
    if (reason?.kind === 'blocked' || reason?.reason?.kind === 'disposed' || rt.isSwitchingPart?.(session.id)) return
    queueMicrotask(() => {
      if (!isActiveTask(task)) return
      const live = rt.live.get(task.sessionId)
      const agent = ctx.get?.('agents')?.get?.(task.sessionId)
      if (live?.turn !== undefined || live?.retrying || agent?.inbox?.nextStep?.length || agent?.inbox?.nextTurn?.length
        || rt.hasSubagents?.(task.sessionId) === true || (rt.runningJobs?.(task.sessionId)?.length ?? 0) > 0) return
      let status = 'completed'
      if (state.questions?.[task.sessionId] || state.views?.[task.sessionId]) status = 'waiting_work'
      else if (rt.waitsForApproval?.(task.sessionId)) status = 'waiting_approval'
      else if (reason?.kind === 'error') status = 'failed'
      else if (reason?.kind === 'aborted') status = 'stopped'
      void settle(task, status, reason?.error?.message).catch(error => rt.warn('ds-bot: IM conversation settlement failed: %s', error))
    })
  })
  Object.assign(rt, { reopenImTask, stopImTask })
}
