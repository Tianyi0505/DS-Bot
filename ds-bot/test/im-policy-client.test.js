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
const connection = (platform = 'wecom', wecom) => ({ id: 'im-1', platform, botId: 'bot-1', enabled: true, account: { name: 'Work bot' }, requests: [], paired: [], chats: {}, ...(wecom ? { wecom } : {}) })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const settle = async () => { await new Promise(resolve => setImmediate(resolve)) }

function createHarness({ connections = [], actions = {}, readOnly = false, language = 'en' } = {}) {
  let current, dirty = false, effects = []
  const instances = new Map()
  const slot = make => {
    const index = current.index++
    return current.slots[index] ??= make()
  }
  const effect = (make, deps) => {
    const cell = slot(() => ({}))
    if (!cell.deps || deps === undefined || deps.length !== cell.deps.length || deps.some((value, index) => !Object.is(value, cell.deps[index]))) {
      cell.deps = deps
      effects.push(() => { cell.stop?.(); cell.stop = make() })
    }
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
    useMemo: make => make(),
    useCallback: fn => fn,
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
    document: { body: {}, querySelectorAll: () => [] },
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout, clearTimeout, console,
  })
  const { ImPage, DICTIONARY, installLocale } = mod.exports
  const dict = DICTIONARY[language] ?? {}
  installLocale({
    register: () => () => {},
    bind: () => key => dict[key] ?? key,
    getLocale: () => ({ active: language }),
  })
  const props = { roster: { bots: [{ id: 'bot-1', name: 'Writer' }], rooms: [], im: { platforms: ['wecom', 'telegram', 'feishu', 'dingtalk', 'qq', 'discord', 'slack', 'weixin'], connections }, imStatus: {}, readOnly }, actions }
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
      tree = expand(react.createElement(ImPage, props))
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
const fillWecom = ui => { ui.change('Bot ID', 'mock-bot-id'); ui.change('Secret', 'mock-secret') }
const assertPolicyDisabled = (ui, disabled) => {
  for (const label of ['Automatically allow accounts', 'Reuse session', 'Always new', 'After inactivity']) assert.equal(Boolean(ui.button(label).props.disabled), disabled, label)
  for (const node of all(ui.render(), node => node.type === 'input' && node.props['aria-label'] === 'Inactivity (minutes)')) assert.equal(Boolean(node.props.disabled), disabled)
}

test('WeCom setup exposes safe defaults and sends a complete default policy', async () => {
  const added = []
  const ui = createHarness({ actions: { imAdd: payload => added.push(plain(payload)) } })
  openAdd(ui)
  assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], false)
  assert.equal(ui.button('Reuse session').props['aria-pressed'], true)
  assert.equal(all(ui.render(), node => node.type === 'input' && node.props.type === 'number').length, 0)
  assert.match(textOf(ui.render()), /Every second, automatically allow new accounts/)
  assert.match(textOf(ui.render()), /Anyone who can contact this bot can access it/)
  assert.match(textOf(ui.render()), /Card replies stay with their original task/)
  fillWecom(ui)
  ui.click('Connect')
  assert.deepEqual(added, [{ platform: 'wecom', botId: 'bot-1', fields: { botId: 'mock-bot-id', secret: 'mock-secret' }, wecom: { autoApprove: false, sessionMode: 'reuse', idleMinutes: 30 } }])
  await settle()
})

test('WeCom setup submits chosen controls, blocks invalid minutes, and disables while saving', async () => {
  const pending = deferred(), added = []
  const ui = createHarness({ actions: { imAdd: payload => { added.push(plain(payload)); return pending.promise } } })
  openAdd(ui)
  fillWecom(ui)
  ui.click('Automatically allow accounts')
  ui.click('Always new')
  assert.equal(ui.button('Always new').props['aria-pressed'], true)
  ui.click('After inactivity')
  assert.equal(ui.input('Inactivity (minutes)').props.value, '30')
  assert.match(textOf(ui.render()), /only after more than this many minutes/)
  for (const value of ['', '0', '-1', '1.5', '1441', 'invalid']) {
    ui.change('Inactivity (minutes)', value)
    assert.equal(ui.button('Connect').props.disabled, true, value)
    assert.equal(ui.input('Inactivity (minutes)').props['aria-invalid'], true)
  }
  ui.change('Inactivity (minutes)', '1440')
  ui.click('Connect')
  assert.deepEqual(added[0].wecom, { autoApprove: true, sessionMode: 'idle', idleMinutes: 1440 })
  assertPolicyDisabled(ui, true)
  assert.equal(ui.input('Secret').props.disabled, true)
  assert.equal(ui.input('Bot ID').props.disabled, true)
  pending.reject(new Error('Cannot save connection'))
  await settle()
  assert.match(textOf(ui.render()), /Cannot save connection/)
  assertPolicyDisabled(ui, false)
  assert.equal(ui.input('Inactivity (minutes)').props.value, '1440')
})

test('legacy WeCom connections default safely and save partial changes through imUpdate', async () => {
  const pending = deferred(), updates = []
  const conn = connection()
  const ui = createHarness({ connections: [conn], actions: { imUpdate: (id, patch) => { updates.push([id, plain(patch)]); return pending.promise } } })
  openDetail(ui)
  assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], false)
  assert.equal(ui.button('Reuse session').props['aria-pressed'], true)
  ui.click('Automatically allow accounts')
  assert.deepEqual(updates, [['im-1', { wecom: { autoApprove: true } }]])
  assertPolicyDisabled(ui, true)
  conn.wecom = { autoApprove: true, sessionMode: 'reuse', idleMinutes: 30 }
  pending.resolve()
  await settle()
  assert.equal(ui.button('Automatically allow accounts').props['aria-checked'], true)
  assertPolicyDisabled(ui, false)
})

test('connection modes and inactivity edits save only their changed field and follow refreshed values', async () => {
  const updates = []
  const conn = connection('wecom', { autoApprove: true, sessionMode: 'reuse', idleMinutes: 30 })
  const ui = createHarness({ connections: [conn], actions: { imUpdate: (id, patch) => { updates.push([id, plain(patch)]); Object.assign(conn.wecom, patch.wecom) } } })
  openDetail(ui)
  for (const [label, mode] of [['Always new', 'new'], ['Reuse session', 'reuse'], ['After inactivity', 'idle']]) {
    ui.click(label)
    await settle()
    assert.deepEqual(updates.at(-1), ['im-1', { wecom: { sessionMode: mode } }])
    assert.equal(ui.button(label).props['aria-pressed'], true)
  }
  assert.equal(ui.input('Inactivity (minutes)').props.value, '30')
  for (const value of ['', '0', '1441', '3.5']) {
    const count = updates.length
    ui.change('Inactivity (minutes)', value)
    ui.input('Inactivity (minutes)').props.onBlur()
    assert.equal(updates.length, count)
    assert.equal(ui.input('Inactivity (minutes)').props.value, '30')
  }
  for (const value of ['1', '1440']) {
    ui.change('Inactivity (minutes)', value)
    let blurred = false
    ui.input('Inactivity (minutes)').props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, target: { blur: () => { blurred = true; ui.input('Inactivity (minutes)').props.onBlur() } } })
    await settle()
    assert.equal(blurred, true)
    assert.deepEqual(updates.at(-1), ['im-1', { wecom: { idleMinutes: Number(value) } }])
  }
  conn.wecom.idleMinutes = 75
  assert.equal(ui.input('Inactivity (minutes)').props.value, '75')
})

test('WeCom connection policy is disabled for read-only viewers and failures show an actionable error', async () => {
  const conn = connection('wecom', { autoApprove: true, sessionMode: 'idle', idleMinutes: 45 })
  const readOnly = createHarness({ connections: [conn], readOnly: true })
  openDetail(readOnly)
  assertPolicyDisabled(readOnly, true)
  assert.equal(readOnly.input('Inactivity (minutes)').props.value, '45')
  const ui = createHarness({ connections: [conn], actions: { imUpdate: () => Promise.reject(new Error('Policy was not saved')) } })
  openDetail(ui)
  ui.click('Reuse session')
  await settle()
  assert.match(textOf(ui.render()), /Policy was not saved/)
  assert.equal(ui.button('After inactivity').props['aria-pressed'], true)
  assertPolicyDisabled(ui, false)
})

test('other platforms neither display policy controls nor send wecom on creation or update', async () => {
  const fields = { Telegram: ['Bot token'], 'Feishu / Lark': ['App ID', 'App Secret'], DingTalk: ['Client ID', 'Client Secret'], QQ: ['App ID', 'App Secret'], Discord: ['Bot token'], Slack: ['xapp-…', 'xoxb-…'] }
  for (const [name, labels] of Object.entries(fields)) {
    const added = []
    const ui = createHarness({ actions: { imAdd: payload => added.push(plain(payload)) } })
    openAdd(ui, name)
    assert.equal(all(ui.render(), node => node.props?.['aria-label'] === 'Automatically allow accounts' || node.props?.['aria-label'] === 'Session mode').length, 0, name)
    for (const label of labels) ui.change(label, 'mock-credential')
    ui.click('Connect')
    assert.equal(Object.hasOwn(added[0], 'wecom'), false, name)
    await settle()
  }
  for (const platform of ['telegram', 'feishu', 'dingtalk', 'qq', 'discord', 'slack', 'weixin']) {
    const updates = []
    const ui = createHarness({ connections: [connection(platform)], actions: { imUpdate: (id, patch) => updates.push(plain(patch)) } })
    openDetail(ui)
    assert.equal(all(ui.render(), node => node.props?.['aria-label'] === 'Automatically allow accounts' || node.props?.['aria-label'] === 'Session mode').length, 0, platform)
    ui.click('Enabled')
    assert.deepEqual(updates, [{ enabled: false }], platform)
    await settle()
  }
})

test('setup never submits an invalid hidden inactivity value in reuse or new mode', async () => {
  for (const mode of ['Reuse session', 'Always new']) {
    const added = []
    const ui = createHarness({ actions: { imAdd: payload => added.push(plain(payload)) } })
    openAdd(ui)
    fillWecom(ui)
    ui.click('After inactivity')
    ui.change('Inactivity (minutes)', 'invalid')
    ui.click(mode)
    ui.click('Connect')
    assert.equal(added[0].wecom.idleMinutes, 30)
    assert.equal(added[0].wecom.sessionMode, mode === 'Reuse session' ? 'reuse' : 'new')
    await settle()
  }
})

test('Enter blurs once to save inactivity and busy state prevents another save', async () => {
  const pending = deferred(), updates = []
  const conn = connection('wecom', { autoApprove: false, sessionMode: 'idle', idleMinutes: 30 })
  const ui = createHarness({ connections: [conn], actions: { imUpdate: (id, patch) => { updates.push([id, plain(patch)]); return pending.promise } } })
  openDetail(ui)
  ui.change('Inactivity (minutes)', '60')
  ui.input('Inactivity (minutes)').props.onKeyDown({ key: 'Enter', nativeEvent: { isComposing: false }, target: { blur: () => ui.input('Inactivity (minutes)').props.onBlur() } })
  assert.deepEqual(updates, [['im-1', { wecom: { idleMinutes: 60 } }]])
  assertPolicyDisabled(ui, true)
  ui.input('Inactivity (minutes)').props.onBlur()
  assert.equal(updates.length, 1)
  conn.wecom.idleMinutes = 60
  pending.resolve()
  await settle()
  ui.input('Inactivity (minutes)').props.onBlur()
  assert.equal(updates.length, 1)
})

test('all seven non-English locales render translated policy labels and safety guidance', () => {
  const keys = ['Automatically allow accounts', 'Every second, automatically allow new accounts. Anyone who can contact this bot can access it.', 'Session mode', 'For regular messages only. Card replies stay with their original task.', 'Reuse session', 'Always new', 'After inactivity', 'Inactivity (minutes)', 'Start a new session only after more than this many minutes without a regular message.']
  for (const language of ['zh', 'zh-TW', 'de', 'es', 'fr', 'ja', 'ko']) {
    const ui = createHarness({ connections: [connection('wecom', { autoApprove: false, sessionMode: 'idle', idleMinutes: 30 })], language })
    openDetail(ui)
    for (const key of keys) {
      assert.ok(ui.dict[key], `${language}: ${key}`)
      assert.notEqual(ui.dict[key], key)
      assert.ok(textOf(ui.render()).includes(ui.dict[key]), `${language} renders ${key}`)
    }
    assert.equal(ui.input(ui.dict['Inactivity (minutes)']).props.value, '30')
  }
})
