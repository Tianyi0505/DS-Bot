// Channel routes for the independent activity-log patrol daemon.
// The daemon owns scheduling and the subscription database; the DS Bot host
// keeps the paired WeCom connection, the IM task session and the reply text.
export function imPatrolRoutes(rt) {
  const text = value => (typeof value === 'string' ? value : '')
  return {
    'im-patrol-send': {
      handler: async ({ body }) => {
        await rt.load()
        const sessionId = text(body.sessionId)
        const recipient = text(body.recipient)
        const content = text(body.content)
        if (!sessionId || !recipient || !content) {
          throw Object.assign(new Error('sessionId, recipient and content are required'), { code: 'bot/invalid' })
        }
        return rt.imPatrolSend({ sessionId, recipient, content })
      },
    },
    'im-patrol-wake': {
      handler: async ({ body }) => {
        await rt.load()
        const sessionId = text(body.sessionId)
        const recipient = text(body.recipient)
        const prompt = text(body.text)
        if (!sessionId || !recipient || !prompt) {
          throw Object.assign(new Error('sessionId, recipient and text are required'), { code: 'bot/invalid' })
        }
        const timeoutMs = Number.isSafeInteger(body.timeoutMs)
          ? Math.min(Math.max(body.timeoutMs, 1000), 300_000)
          : undefined
        return rt.imPatrolWake({ sessionId, recipient, text: prompt, timeoutMs })
      },
    },
  }
}
