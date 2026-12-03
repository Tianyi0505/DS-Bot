// Enterprise WeChat policy is opt-in. Absent saved policy keeps legacy routing.
export const WECOM_POLICY_DEFAULTS = Object.freeze({ autoApprove: false, sessionMode: 'reuse', idleMinutes: 30 })

export function updateWecomPolicy(platform, given, base) {
  if (given === undefined) return base
  if (platform !== 'wecom') throw new Error('WeCom policy is only available for Enterprise WeChat')
  if (given === null || typeof given !== 'object' || Array.isArray(given)) throw new Error('WeCom policy must be an object')
  for (const key of Object.keys(given)) {
    if (!Object.hasOwn(WECOM_POLICY_DEFAULTS, key)) throw new Error(`Unknown WeCom policy field: ${key}`)
  }
  if (Object.hasOwn(given, 'autoApprove') && typeof given.autoApprove !== 'boolean') throw new Error('autoApprove must be a boolean')
  if (Object.hasOwn(given, 'sessionMode') && !['reuse', 'new', 'idle'].includes(given.sessionMode)) throw new Error('sessionMode must be reuse, new or idle')
  if (Object.hasOwn(given, 'idleMinutes') && (!Number.isInteger(given.idleMinutes) || given.idleMinutes < 1 || given.idleMinutes > 1440)) throw new Error('idleMinutes must be an integer from 1 to 1440')
  return { ...WECOM_POLICY_DEFAULTS, ...base, ...given }
}

export const imConversationScope = (origin, botId) => JSON.stringify([origin.connId, origin.chatKey, origin.senderId, origin.binding, botId])

export const needsNewImConversation = (policy, pointer, receivedAt) => pointer === undefined
  || policy.sessionMode === 'new'
  || (policy.sessionMode === 'idle' && receivedAt - pointer.lastBusinessReceivedAt > policy.idleMinutes * 60_000)
