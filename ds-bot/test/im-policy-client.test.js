import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    contents: `
      import './locales/all.js'
      export { ImPage } from './im-page.js'
      export { BotSettingsForm } from './bot-settings.js'
      export { DICTIONARY, installLocale } from './i18n.js'
    `,
    resolveDir: fileURLToPath(new URL('../src/client', import.meta.url)),
    loader: 'js',
  },
  bundle: true, format: 'cjs', platform: 'browser', write: false, logLevel: 'silent',
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})

const plain = value => JSON.parse(JSON.stringify(value))
const textOf = node => Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' ? node.props?.['aria-hidden'] ? '' : textOf(node.props?.children) : node == null || node === false ? '' : String(node)
const all = (node, check) => Array.isArray(node) ? node.flatMap(child => all(child, check)) : !node || typeof node !== 'object' ? [] : [...(check(node) ? [node] : []), ...all(node.props?.children, check)]
const connection = (platform = 'wecom') => ({ id: 'im-1', platform, botId: 'bot-1', enabled: true, account: { name: 'Work bot' }, requests: [], paired: [], chats: {} })
const configuredBot = (imPolicy = { autoApprove: false, sessionMode: 'reuse', idleMinutes: 30 }) => ({ id: 'bot-1', name: 'Writer', imPolicy })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settle = async () => { await new Promise(resolve => setImmediate(resolve)) }

function createHarness({ bot = { id: 'bot-1', name: 'Writer' }, page = 'bot', connections = [], actions = {}, readOnly = false, language = 'en' } = {}) {
  let current, dirty = false, effects = []
  const instances = new Map()
  const slot = make => {
    const index = current.index++
    return current.slots[index] ??= make()
  }
  const changed = (cell, deps) => !cell.deps || deps === undefined || deps.length !== cell.deps.length || deps.some((value, index) => !Object.is(value, cell.deps[index]))
  const effect = (make, deps) => {
    const cell = slot(() => ({}))
    if (changed(cell, deps)) {
      cell.deps = deps
      effects.push(() => { cell.stop?.(); cell.stop = make() })
    }
  }
  const memo = (make, deps) => {
    const cell = slot(() => ({}))
    if (changed(cell, deps)) { cell.deps = deps; cell.value = make() }
    return cell.value
  }
  const react = {
    Fragment: Symbol('Fragment'),
    createElement: (type, props, ...children) => ({ type, props: { ...props, children: children.flat(Infinity) } }),
    createContext: value => ({ value, Provider: () => null }),
    useContext: context => context.value,
    useState: initial => {
      const cell = slot(() => ({ value: typeof initial === 'function' ? initial() : initial }))
      return [cell.value, next => {
        const value = typeof next === 'function' ? next(cell.value) : next
        if (!Object.is(value, cell.value)) { cell.value = value; dirty = true }
      }]
    },
    useRef: value => slot(() => ({ current: value })),
    useEffect: effect,
    useLayoutEffect: effect,
    useMemo: memo,
    useCallback: (fn, deps) => memo(() => fn, deps),
    useSyncExternalStore: (subscribe, get) => get(),
    useId: () => 'policy-id',
    memo: component => component,
    forwardRef: component => component,
  }
  const mod = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    module: mod, exports: mod.exports,
    require: name => name === 'react' ? react : name === 'react-dom' ? { createPortal: node => node } : {},
    window: { addEventListener() {}, removeEventListener() {}, matchMedia: () => ({ matches: false }) },
    document: { body: {}, hidden: true, querySelectorAll: () => [], addEventListener() {}, removeEventListener() {} },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout, clearTimeout, console,
  })
  const { ImPage, BotSettingsForm, DICTIONARY, installLocale } = mod.exports
  const dict = DICTIONARY[language] ?? {}
  installLocale({
    register: () => () => {},
    bind: () => key => dict[key] ?? key,
    getLocale: () => ({ active: language }),
  })
  const props = {
    bot, run: task => task,
    roster: { bots: [bot], mainBotIds: [], rooms: [], memory: false, models: [], im: { platforms: ['wecom', 'telegram', 'feishu', 'dingtalk', 'qq', 'discord', 'slack', 'weixin'], connections }, imStatus: {}, readOnly },
    actions,
  }
  const expand = (node, path = 'root') => {
    if (Array.isArray(node)) return node.map((child, index) => expand(child, `${path}.${child?.props?.key ?? index}`))
    if (!node || typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      let instance = instances.get(path)
      if (!instance || instance.type !== node.type) {
        instance = { type: node.type, slots: [] }
        instances.set(path, instance)
      }
      current = instance
      current.index = 0
      const result = node.type(node.props)
      current = undefined
      return expand(result, `${path}.render`)
    }
    return { ...node, props: { ...node.props, children: expand(node.props?.children, `${path}.children`) } }
  }
  const render = () => {
    let tree
    for (let turn = 0; turn < 10; turn += 1) {
      dirty = false
      tree = expand(react.createElement(page === 'im' ? ImPage : BotSettingsForm, props))
      const pending = effects
      effects = []
      for (const run of pending) run()
      if (!dirty) return tree
    }
    throw new Error('render did not settle')
  }
  const button = label => {
    const found = all(render(), node => node.type === 'button' && (node.props['aria-label'] === label || textOf(node) === label))[0]
    assert.ok(found, `button ${label} exists`)
    return found
  }
  const input = label => {
    const found = all(render(), node => node.type === 'input' && node.props['aria-label'] === label)[0]
    assert.ok(found, `input ${label} exists`)
    return found
  }
  const click = label => {
    const node = button(label)
    assert.ok(!node.props.disabled, `${label} is enabled`)
    return node.props.onClick()
  }
  const change = (label, value) => {
    const node = input(label)
    assert.ok(!node.props.disabled, `${label} is enabled`)
    node.props.onChange({ target: { value } })
  }
  return { render, button, input, click, change, dict, props }
}

const openAdd = (ui, platform = 'WeCom') => ui.click(platform)
const openDetail = ui => {
  const row = all(ui.render(), node => node.type === 'button' && textOf(node).startsWith('Work bot'))[0]
  assert.ok(row)
  row.props.onClick()
}
const assertPolicyDisabled = (ui, disabled) => {
  for (const label of ['Automatically allow accounts', 'Reuse session', 'Always new', 'After inactivity']) assert.equal(Boolean(ui.button(label).props.disabled), disabled, label)
  for (const node of all(ui.render(), node => node.type === 'input' && node.props['aria-label'] === 'Inactivity (minutes)')) assert.equal(Boolean(node.props.disabled), disabled)
}
const assertNoPolicy = ui => assert.equal(all(ui.render(), node => ['Automatically allow accounts', 'Session mode', 'Inactivity (minutes)'].includes(node.props?.['aria-label'])).length, 0)
const enterMinutes = (ui, composing = false, keyCode = 13) => {
  let blurred = 0, prevented = 0
  ui.input('Inactivity (minutes)').props.onKeyDown({
    key: 'Enter', keyCode, nativeEvent: { isComposing: composing }, preventDefault: () => { prevented += 1 },
    currentTarget: { blur: () => { blurred += 1; ui.input('Inactivity (minutes)').props.onBlur() } },
  })
  return { blurred, prevented }
}

const scopeHint = "Currently WeCom only. Shared by this Bot's connections; does not approve tool calls."
const legacyHint = 'Existing routing stays unchanged until you save these settings.'
const conflictHint = 'Previous connection settings conflict. Safe settings are active. Review and apply your choices.'
const invalidHint = 'Previous settings were invalid. Safe settings are active. Review and apply your choices.'

test('Bot settings show safe absent choices without saving or changing legacy routing', async () => {
  const updates = []
  const ui = createHarness({ actions: { updateBot: (...args) => updates.push(args) } })
  assert.match(textOf(ui.render()), /Incoming messages/)
  assert.ok(textOf(ui.render()).includes(scopeHint))
  assert.ok(textOf(ui.render()).includes(legacyHint))
  assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], false)
  assert.equal(ui.button('Reuse session').props['aria-pressed'], true)
  ui.render()
  await settle()
  assert.deepEqual(updates, [])
  ui.click('Automatically allow accounts')
  await settle()
  assert.deepEqual(plain(updates), [['bot-1', { imPolicy: { autoApprove: true, sessionMode: 'reuse', idleMinutes: 30 } }]])
})

test('unrelated profile edits do not initialize absent policy or apply a review draft', async () => {
  for (const imPolicy of [undefined, { autoApprove: false, sessionMode: 'reuse', idleMinutes: 30, migrationReview: 'conflict' }]) {
    const bot = { id: 'bot-1', name: 'Writer', ...(imPolicy ? { imPolicy } : {}) }
    const updates = []
    const ui = createHarness({ bot, actions: { updateBot: (id, patch) => { updates.push([id, plain(patch)]); Object.assign(bot, plain(patch)) } } })
    if (imPolicy) ui.click('Automatically allow accounts')
    ui.change('Name', 'Editor')
    ui.input('Name').props.onBlur()
    await settle()
    assert.deepEqual(updates, [['bot-1', { name: 'Editor' }]])
    assert.equal(bot.imPolicy, imPolicy)
    assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], Boolean(imPolicy))
    if (imPolicy) assert.ok(textOf(ui.render()).includes(conflictHint))
    else assert.ok(textOf(ui.render()).includes(legacyHint))
  }
})

test('configured Bot changes always send a complete aggregate to updateBot', async () => {
  const bot = configuredBot({ autoApprove: true, sessionMode: 'reuse', idleMinutes: 45 })
  const updates = []
  const ui = createHarness({ bot, actions: { updateBot: (id, patch) => { updates.push([id, plain(patch)]); Object.assign(bot, plain(patch)) } } })
  assert.ok(!textOf(ui.render()).includes(legacyHint))
  for (const [label, mode] of [['Always new', 'new'], ['Reuse session', 'reuse'], ['After inactivity', 'idle']]) {
    assert.equal(ui.button(label).props['aria-label'], label)
    ui.click(label)
    await settle()
    assert.deepEqual(updates.at(-1), ['bot-1', { imPolicy: { autoApprove: true, sessionMode: mode, idleMinutes: 45 } }])
    assert.equal(ui.button(label).props['aria-pressed'], true)
  }
  ui.click('Automatically allow accounts')
  await settle()
  assert.deepEqual(updates.at(-1), ['bot-1', { imPolicy: { autoApprove: false, sessionMode: 'idle', idleMinutes: 45 } }])
  assert.equal(ui.input('Inactivity (minutes)').props.value, '45')
  bot.imPolicy = { autoApprove: false, sessionMode: 'idle', idleMinutes: 75 }
  assert.equal(ui.input('Inactivity (minutes)').props.value, '75')
})

test('Bot inactivity accepts integer bounds, rejects invalid input, and Enter saves only through blur', async () => {
  const bot = configuredBot({ autoApprove: false, sessionMode: 'idle', idleMinutes: 30 })
  const updates = []
  const ui = createHarness({ bot, actions: { updateBot: (id, patch) => { updates.push([id, plain(patch)]); Object.assign(bot, plain(patch)) } } })
  for (const value of ['', '0', '-1', '1.5', '1441', 'invalid']) {
    ui.change('Inactivity (minutes)', value)
    ui.input('Inactivity (minutes)').props.onBlur()
    assert.equal(ui.input('Inactivity (minutes)').props['aria-invalid'], true, value)
    ui.click('Automatically allow accounts')
    await settle()
    assert.equal(updates.length, 0, value)
  }
  for (const value of ['1', '1440']) {
    ui.change('Inactivity (minutes)', value)
    assert.deepEqual(enterMinutes(ui), { blurred: 1, prevented: 1 })
    await settle()
    assert.deepEqual(updates.at(-1), ['bot-1', { imPolicy: { autoApprove: false, sessionMode: 'idle', idleMinutes: Number(value) } }])
    const count = updates.length
    ui.input('Inactivity (minutes)').props.onBlur()
    await settle()
    assert.equal(updates.length, count)
  }
  ui.change('Inactivity (minutes)', '120')
  assert.deepEqual(enterMinutes(ui, true), { blurred: 0, prevented: 0 })
  assert.deepEqual(enterMinutes(ui, false, 229), { blurred: 0, prevented: 0 })
  assert.equal(updates.length, 2)
})

test('Bot policy disables pending controls, blocks duplicate events, and preserves failed input', async () => {
  const bot = configuredBot({ autoApprove: true, sessionMode: 'idle', idleMinutes: 30 })
  const pending = deferred(), updates = []
  const ui = createHarness({ bot, actions: { updateBot: (id, patch) => { updates.push([id, plain(patch)]); return pending.promise } } })
  ui.change('Inactivity (minutes)', '60')
  const staleBlur = ui.input('Inactivity (minutes)').props.onBlur
  enterMinutes(ui)
  staleBlur()
  assertPolicyDisabled(ui, true)
  ui.input('Inactivity (minutes)').props.onBlur()
  await settle()
  assert.deepEqual(updates, [['bot-1', { imPolicy: { autoApprove: true, sessionMode: 'idle', idleMinutes: 60 } }]])
  pending.reject(new Error('Policy was not saved'))
  await settle()
  assert.match(textOf(ui.render()), /Policy was not saved/)
  assertPolicyDisabled(ui, false)
  assert.equal(ui.input('Inactivity (minutes)').props.value, '60')
  assert.equal(bot.imPolicy.idleMinutes, 30)
})

test('Bot policy is read-only in the real Bot form, including review Apply', async () => {
  const updates = []
  for (const review of [undefined, 'conflict']) {
    const bot = configuredBot({ autoApprove: false, sessionMode: 'idle', idleMinutes: 30, ...(review ? { migrationReview: review } : {}) })
    const ui = createHarness({ bot, readOnly: true, actions: { updateBot: (...args) => updates.push(args) } })
    assertPolicyDisabled(ui, true)
    ui.button('Automatically allow accounts').props.onClick()
    ui.button('Always new').props.onClick()
    if (review) {
      assert.equal(ui.button('Apply settings').props.disabled, true)
      ui.button('Apply settings').props.onClick()
    } else {
      ui.input('Inactivity (minutes)').props.onChange({ target: { value: '60' } })
      ui.input('Inactivity (minutes)').props.onBlur()
    }
    await settle()
  }
  assert.deepEqual(updates, [])
})

test('migration review keeps safe settings and local draft until an explicit successful Apply', async () => {
  for (const reason of ['conflict', 'invalid']) {
    const bot = configuredBot({ autoApprove: false, sessionMode: 'reuse', idleMinutes: 30, migrationReview: reason })
    const updates = []
    let fail = true
    const ui = createHarness({ bot, actions: { updateBot: (id, patch) => {
      updates.push([id, plain(patch)])
      if (fail) return Promise.reject(new Error('Apply failed'))
      Object.assign(bot, plain(patch))
    } } })
    const warning = reason === 'conflict' ? conflictHint : invalidHint
    assert.ok(textOf(ui.render()).includes(warning))
    assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], false)
    assert.equal(ui.button('Reuse session').props['aria-pressed'], true)
    ui.click('Automatically allow accounts')
    ui.click('After inactivity')
    ui.change('Inactivity (minutes)', '90')
    enterMinutes(ui)
    await settle()
    assert.deepEqual(updates, [])
    assert.equal(bot.imPolicy.migrationReview, reason)
    assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], true)
    bot.role = 'Edited elsewhere'
    ui.render()
    assert.equal(ui.input('Inactivity (minutes)').props.value, '90')
    ui.click('Apply settings')
    assertPolicyDisabled(ui, true)
    assert.equal(ui.button('Apply settings').props.disabled, true)
    await settle()
    assert.deepEqual(updates, [['bot-1', { imPolicy: { autoApprove: true, sessionMode: 'idle', idleMinutes: 90 } }]])
    assert.match(textOf(ui.render()), /Apply failed/)
    assert.ok(textOf(ui.render()).includes(warning))
    assert.equal(ui.input('Inactivity (minutes)').props.value, '90')
    assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], true)
    assertPolicyDisabled(ui, false)
    fail = false
    ui.click('Apply settings')
    await settle()
    assert.equal(updates.length, 2)
    assert.deepEqual(updates[1], updates[0])
    assert.equal(bot.imPolicy.migrationReview, undefined)
    assert.ok(!textOf(ui.render()).includes(warning))
    assert.equal(all(ui.render(), node => node.type === 'button' && textOf(node) === 'Apply settings').length, 0)
  }
})

test('review refuses invalid minutes even when another session mode hides them', async () => {
  const updates = []
  const ui = createHarness({ bot: configuredBot({ autoApprove: false, sessionMode: 'reuse', idleMinutes: 30, migrationReview: 'conflict' }), actions: { updateBot: (...args) => updates.push(args) } })
  ui.click('After inactivity')
  ui.change('Inactivity (minutes)', '1441')
  assert.equal(ui.button('Apply settings').props.disabled, true)
  ui.click('Always new')
  assert.equal(ui.button('Apply settings').props.disabled, true)
  ui.button('Apply settings').props.onClick()
  await settle()
  assert.deepEqual(updates, [])
})

test('policy saves stay with the selected Bot, not the default connection Bot', async () => {
  const updates = []
  const bot = { id: 'bot-target', name: 'Target' }
  const ui = createHarness({ bot, connections: [connection()], actions: { updateBot: (...args) => updates.push(plain(args)) } })
  ui.click('Always new')
  await settle()
  assert.deepEqual(updates, [['bot-target', { imPolicy: { autoApprove: false, sessionMode: 'new', idleMinutes: 30 } }]])
})

test('all connection setup views omit policy controls and policy payloads, including WeCom', async () => {
  const fields = { WeCom: ['Bot ID', 'Secret'], Telegram: ['Bot token'], 'Feishu / Lark': ['App ID', 'App Secret'], DingTalk: ['Client ID', 'Client Secret'], QQ: ['App ID', 'App Secret'], Discord: ['Bot token'], Slack: ['xapp-…', 'xoxb-…'] }
  for (const [name, labels] of Object.entries(fields)) {
    const added = []
    const ui = createHarness({ page: 'im', actions: { imAdd: payload => added.push(plain(payload)) } })
    openAdd(ui, name)
    assertNoPolicy(ui)
    for (const label of labels) ui.change(label, 'mock-credential')
    ui.click('Connect')
    assert.equal(added.length, 1)
    assert.deepEqual(Object.keys(added[0]).sort(), ['botId', 'fields', 'platform'])
    await settle()
  }
})

test('connection details expose no policy writer and reuse existing Bot navigation', async () => {
  for (const platform of ['wecom', 'telegram', 'feishu', 'dingtalk', 'qq', 'discord', 'slack', 'weixin']) {
    const updates = [], navigations = []
    const ui = createHarness({ page: 'im', connections: [connection(platform)], actions: { imUpdate: (id, patch) => updates.push([id, plain(patch)]), openSettings: (...args) => navigations.push(args) } })
    openDetail(ui)
    assertNoPolicy(ui)
    ui.click('Enabled')
    assert.deepEqual(updates, [['im-1', { enabled: false }]])
    if (platform === 'wecom') {
      ui.click('Edit Bot')
      assert.deepEqual(navigations, [['bots', 'bot-1']])
    }
    await settle()
  }
})

test('all seven locales render Bot policy controls, scope, legacy and review guidance', () => {
  const keys = ['Incoming messages', scopeHint, 'Automatically allow accounts', 'Every second, automatically allow new accounts. Anyone who can contact this bot can access it.', 'Session mode', 'For regular messages only. Card replies stay with their original task.', 'Reuse session', 'Always new', 'After inactivity', 'Inactivity (minutes)', 'Start a new session only after more than this many minutes without a regular message.']
  for (const language of ['zh', 'zh-TW', 'de', 'es', 'fr', 'ja', 'ko']) {
    const ui = createHarness({ bot: configuredBot({ autoApprove: false, sessionMode: 'idle', idleMinutes: 30 }), language })
    for (const key of [...keys, legacyHint, conflictHint, invalidHint, 'Apply settings', 'Enter a whole number from 1 to 1440.']) {
      assert.ok(ui.dict[key], `${language}: ${key}`)
      assert.notEqual(ui.dict[key], key)
    }
    for (const key of keys) assert.ok(textOf(ui.render()).includes(ui.dict[key]), `${language} renders ${key}`)
    assert.equal(ui.input(ui.dict['Inactivity (minutes)']).props.value, '30')
    ui.change(ui.dict['Inactivity (minutes)'], '0')
    assert.ok(textOf(ui.render()).includes(ui.dict['Enter a whole number from 1 to 1440.']))
    const absent = createHarness({ language })
    assert.ok(textOf(absent.render()).includes(absent.dict[legacyHint]))
    for (const [reason, key] of [['conflict', conflictHint], ['invalid', invalidHint]]) {
      const review = createHarness({ bot: configuredBot({ autoApprove: false, sessionMode: 'reuse', idleMinutes: 30, migrationReview: reason }), language })
      assert.ok(textOf(review.render()).includes(review.dict[key]))
      assert.ok(review.button(review.dict['Apply settings']))
    }
  }
})
