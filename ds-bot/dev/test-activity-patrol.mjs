// Run with node --import ./test/harness-resolve.mjs dev/test-activity-patrol.mjs <skill directory>.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createActivityPatrol } from '../src/host/im/activity-patrol.js'

assert.ok(process.argv[2], 'Pass the activity-log-subscriptions checkout')
const directory = resolve(process.argv[2])
const home = mkdtempSync(join(tmpdir(), 'patrol-check-'))
process.env.HOME = home
process.env.PATH = home
const state = join(home, '.activity-log-subscriptions')
mkdirSync(state)
writeFileSync(join(state, 'users.json'), JSON.stringify({ viewer: ['uat'] }))
const raw = '测试告警 ' + '日志'.repeat(650) + ' [im-route:' + 'b'.repeat(64) + ']'
writeFileSync(join(home, 'minions'), `#!${process.execPath}
const arg = name => process.argv[process.argv.indexOf(name) + 1]
const source = arg('--source')
require('node:fs').appendFileSync(process.env.HOME + '/queries', source + '\\n')
console.log(JSON.stringify({complete:true, logs:source.endsWith(':1') ? [] : [{source, timestamp:Number(arg('--to'))*1000, 'log.msg':${JSON.stringify(raw)}}]}))
`, { mode: 0o700 })
const cli = (op, args, input = '') => JSON.parse(execFileSync(process.execPath, ['scripts/check.js', op, 'viewer', ...args.map(String)], { cwd: directory, input, encoding: 'utf8' }))
const route = 'a'.repeat(64)
const identity = { recipient: 'viewer', botId: 'bot', connId: 'connection', route }
const actions = []
const patrol = createActivityPatrol({ directory, routeFor: () => identity, ownedSession: (sid, bot) => sid === 'session' && bot === 'bot',
  sendRaw: async (entry, part) => {
    actions.push({ kind: 'raw', entry, part })
    return { sent: true, recipient: entry.recipient }
  },
  sendAnalysis: async (entry, message) => { actions.push({ kind: 'analysis', entry, message }) },
})
try {
  for (const id of [1, 2]) {
    const sub = cli('add', [], JSON.stringify({ activity: `check-${id}`, env: 'uat', rules: [{ app: 'test.app', source: `app/log.go:${id}`, marker: '测试告警', reason: '核对' }] }))
    assert.equal(sub.id, id)
    assert.deepEqual(await patrol.register('session', id), { registered: true, sub: id })
    await patrol.tick()
    if (id === 1) assert.deepEqual(actions, [])
  }
  assert.ok(actions.length >= 3)
  const analysis = actions.pop()
  assert.equal(analysis.kind, 'analysis')
  for (const { entry } of [...actions, analysis]) {
    assert.equal(entry.recipient, 'viewer')
    assert.equal(entry.sub, 2)
  }
  assert.ok(actions.every(item => item.kind === 'raw' && Buffer.byteLength(item.part) <= 3500))
  assert.equal(actions.map(item => item.part).join(''), raw)
  const text = analysis.message.content[0].text
  assert.equal(analysis.message.source.kind, 'schedule')
  assert.deepEqual(text.match(/\[im-route:[a-f0-9]{64}\]/g), [`[im-route:${route}]`])
  const [, event, lease] = text.match(/sub=2 event=(\d+) lease=(\d+)/)
  assert.equal(cli('prepare', [2, event, Number(lease) - 1], '过期分析').ready, false)
  const prepared = cli('prepare', [2, event, lease], '核对数据库')
  assert.equal(prepared.ready, true)
  assert.equal(prepared.recipient, 'viewer')
  assert.equal(prepared.content, '核对数据库')
  assert.equal(cli('prepare', [2, event, lease], '重复分析').ready, false)
  assert.equal(cli('ack', [2, event, prepared.lease], JSON.stringify({ sent: true, recipient: 'viewer' })).confirmed, true)
  actions.length = 0
  await patrol.tick()
  assert.deepEqual(actions, [])
  assert.equal(readFileSync(join(home, 'queries'), 'utf8'), 'app/log.go:1\napp/log.go:2\n')
  console.log('PASS: quiet window, raw chunks, one routed analysis, separate reply, receipt and deduplication')
} finally {
  patrol.dispose()
}
