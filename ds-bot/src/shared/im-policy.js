export const IM_POLICY_DEFAULTS = Object.freeze({ autoApprove: false, sessionMode: 'reuse', idleMinutes: 30 })

export function parseImPolicy(given) {
  if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new Error('IM policy must be an object')
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(IM_POLICY_DEFAULTS, key)) throw new Error(`Unknown IM policy field: ${key}`)
  }
  for (const key of Object.keys(IM_POLICY_DEFAULTS)) {
    if (!Object.hasOwn(given, key)) throw new Error(`IM policy requires ${key}`)
  }
  if (typeof given.autoApprove !== 'boolean') throw new Error('autoApprove must be a boolean')
  if (!['reuse', 'new', 'idle'].includes(given.sessionMode)) throw new Error('sessionMode must be reuse, new or idle')
  if (!Number.isInteger(given.idleMinutes) || given.idleMinutes < 1 || given.idleMinutes > 1440) throw new Error('idleMinutes must be an integer from 1 to 1440')
  return { autoApprove: given.autoApprove, sessionMode: given.sessionMode, idleMinutes: given.idleMinutes }
}

const review = migrationReview => ({ ...IM_POLICY_DEFAULTS, migrationReview })

export function storedImPolicy(given) {
  if (given !== null && typeof given === 'object' && !Array.isArray(given)
    && ['conflict', 'invalid'].includes(given.migrationReview)
    && Object.keys(given).every(key => key === 'migrationReview' || Object.hasOwn(IM_POLICY_DEFAULTS, key))) return review(given.migrationReview)
  try {
    return parseImPolicy(given)
  } catch {
    return review('invalid')
  }
}

export function migrateImPolicies(bots, connections = {}) {
  const policies = {}
  const legacyConnections = []
  const candidates = new Map()
  for (const [id, conn] of Object.entries(connections)) {
    if (conn === null || typeof conn !== 'object') continue
    if (Object.hasOwn(conn, 'wecom')) legacyConnections.push(id)
    if (conn.platform !== 'wecom') continue
    let policy
    if (Object.hasOwn(conn, 'wecom')) {
      try {
        // The old connection API accepted partial values, including an empty opt-in.
        if (conn.wecom === null || typeof conn.wecom !== 'object' || Array.isArray(conn.wecom)) throw new Error('Invalid legacy policy')
        policy = parseImPolicy({ ...IM_POLICY_DEFAULTS, ...conn.wecom })
      } catch {
        policy = review('invalid')
      }
    }
    const refs = new Set([conn.botId, ...Object.values(conn.chats ?? {}).map(chat => chat?.target?.botId)])
    for (const botId of refs) {
      if (!Object.hasOwn(bots, botId)) continue
      if (!candidates.has(botId)) candidates.set(botId, [])
      candidates.get(botId).push({ policy, defaultBinding: conn.botId === botId })
    }
  }
  for (const [id, bot] of Object.entries(bots)) {
    if (Object.hasOwn(bot, 'imPolicy')) {
      policies[id] = storedImPolicy(bot.imPolicy)
      continue
    }
    const refs = candidates.get(id) ?? []
    if (!refs.some(ref => ref.policy !== undefined)) continue
    if (refs.some(ref => ref.policy?.migrationReview === 'invalid')) {
      policies[id] = review('invalid')
      continue
    }
    const first = refs[0].policy
    const defaults = refs.filter(ref => ref.defaultBinding)
    if (refs.some(ref => ref.policy === undefined || ref.policy.sessionMode !== first?.sessionMode || ref.policy.idleMinutes !== first?.idleMinutes)
      || defaults.some(ref => ref.policy.autoApprove !== defaults[0].policy.autoApprove)) {
      policies[id] = review('conflict')
      continue
    }
    policies[id] = { ...first, autoApprove: defaults.length > 0 && defaults.every(ref => ref.policy.autoApprove) }
  }
  return { policies, legacyConnections }
}

export const imConversationScope = (origin, botId) => JSON.stringify([origin.connId, origin.chatKey, origin.senderId, origin.binding, botId])

export const needsNewImConversation = (policy, pointer, receivedAt) => pointer === undefined
  || policy.sessionMode === 'new'
  || (policy.sessionMode === 'idle' && receivedAt - pointer.lastBusinessReceivedAt > policy.idleMinutes * 60_000)
