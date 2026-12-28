import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const CLIENT_FILE = new URL('../../src/client/client.js', import.meta.url)

/** 极简 React 替身：createElement 记录树，hooks 返回初始值。 */
function makeFakeReact() {
  const noop = () => {}
  class Component {
    constructor(props) {
      this.props = props
      this.state = {}
    }
    setState() {}
  }
  return {
    Component,
    createElement(type, props, ...children) {
      const flat = children.flat(Infinity)
      return { type, props: { ...(props ?? {}), children: flat }, children: flat }
    },
    useState(initial) {
      const value = typeof initial === 'function' ? initial() : initial
      return [value, noop]
    },
    useEffect() {},
    useMemo(factory) {
      return factory()
    },
    useRef(initial) {
      return { current: initial }
    },
  }
}

function renderNode(node) {
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') {
    if (node.type.prototype && typeof node.type.prototype.render === 'function') {
      const instance = new node.type(node.props)
      return renderNode(instance.render())
    }
    return renderNode(node.type(node.props))
  }
  return node
}

function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') {
    out.push(String(node))
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out)
    return out
  }
  if (typeof node === 'object' && typeof node.type === 'function') {
    return collectText(renderNode(node), out)
  }
  if (node.children) collectText(node.children, out)
  return out
}

async function loadClientModule() {
  const code = await readFile(fileURLToPath(CLIENT_FILE), 'utf8')
  let factory
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          factory = definition.factory
        },
      },
    },
  }
  vm.runInNewContext(code, sandbox)
  assert.equal(typeof factory, 'function', 'factory should be registered')
  const fakeReact = makeFakeReact()
  const module = factory((name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require: ${name}`)
  })
  return { module, fakeReact }
}

function makeFakeCtx(localeId = 'zh') {
  const registrations = []
  const ctx = {
    slots: {
      inject(key, callback) {
        const result = callback()
        registrations.push({ key, result })
        return () => {}
      },
      register(options, component) {
        return { options, component }
      },
    },
    locale: {
      getLocale: () => ({ id: localeId }),
      subscribe: () => () => {},
    },
    remote: {
      session: { list: async () => ({ items: [] }) },
      workspace: { follow: async () => ({ [Symbol.asyncIterator]: async function* () {} }) },
      commands: { execute: async () => ({ ok: true, value: undefined }) },
    },
    uiWorkspace: { pickDirectory: async () => null },
    get(name) {
      return this[name]
    },
  }
  return { ctx, registrations }
}

test('Client factory 注册侧边栏底部按钮与全局浮层', async () => {
  const { module } = await loadClientModule()
  const { ctx, registrations } = makeFakeCtx()
  module.apply(ctx)
  const keys = registrations.map((item) => item.key)
  assert.ok(keys.includes('sidebar.footer.action'))
  assert.ok(keys.includes('shell.overlay'))
  assert.ok(keys.includes('settings.section'))
  const footer = registrations.find((item) => item.key === 'sidebar.footer.action')
  assert.equal(footer.result.options.id, 'mover')
  const overlay = registrations.find((item) => item.key === 'shell.overlay')
  assert.equal(overlay.result.options.id, 'mover-overlay')
})

test('底部按钮渲染中文标题', async () => {
  const { module } = await loadClientModule()
  const { ctx, registrations } = makeFakeCtx('zh')
  module.apply(ctx)
  const footer = registrations.find((item) => item.key === 'sidebar.footer.action')
  const tree = renderNode(footer.result.component())
  assert.equal(tree.props.title, '迁移对话或工作区')
  assert.equal(tree.props.type, 'button')
})

test('英文 locale 时按钮标题为英文', async () => {
  const { module } = await loadClientModule()
  const { ctx, registrations } = makeFakeCtx('en')
  module.apply(ctx)
  const footer = registrations.find((item) => item.key === 'sidebar.footer.action')
  const tree = renderNode(footer.result.component())
  assert.equal(tree.props.title, 'Migrate conversations or workspaces')
})

/** 递归展开组件树，收集满足条件的元素节点。 */
function findElements(node, predicate, out = []) {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out)
    return out
  }
  if (typeof node.type === 'function') return findElements(renderNode(node), predicate, out)
  if (predicate(node)) out.push(node)
  if (node.children) findElements(node.children, predicate, out)
  return out
}

test('反馈入口地址与 package.json bugs.url 一致', async () => {
  const { module } = await loadClientModule()
  const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
  assert.equal(module._test.ISSUES_URL, pkg.bugs.url)
})

for (const [localeId, label] of [
  ['zh', '反馈问题 ↗'],
  ['en', 'Report an issue ↗'],
]) {
  test(`浮层头部常驻低调反馈入口（${localeId}），新窗口打开且不带 opener`, async () => {
    const { module } = await loadClientModule()
    const { ctx, registrations } = makeFakeCtx(localeId)
    module.apply(ctx)
    const footer = registrations.find((item) => item.key === 'sidebar.footer.action')
    renderNode(footer.result.component()).props.onClick()
    const overlay = registrations.find((item) => item.key === 'shell.overlay')
    const links = findElements(overlay.result.component(), (node) => node.type === 'a')
    assert.equal(links.length, 1)
    const [link] = links
    assert.equal(link.props.href, module._test.ISSUES_URL)
    assert.equal(link.props.target, '_blank')
    assert.equal(link.props.rel, 'noopener noreferrer')
    assert.deepEqual(link.children, [label])
  })
}

test('任务进度视图在 factory 作用域读取 STAGE_LABELS（无 TDZ）', async () => {
  const { module } = await loadClientModule()
  const texts = { taskRunning: '正在执行', taskCancel: '取消' }
  const tree = renderNode(
    module._test.taskProgressView(
      { stage: 'pack-sessions', done: 1, total: 4, message: '打包中' },
      texts,
      () => {},
    ),
  )
  const text = collectText(tree).join('')
  assert.match(text, /正在执行：打包对话/)
  assert.match(text, /1\/4/)
  assert.match(text, /打包中/)
  assert.equal(module._test.STAGE_LABELS['pack-sessions'], '打包对话')

  const unknown = module._test.taskProgressView(
    { stage: 'custom-stage', done: 0, total: 0 },
    texts,
    () => {},
  )
  assert.match(collectText(renderNode(unknown)).join(''), /正在执行：custom-stage/)
})

test('SQLite 不可导出会话在客户端选择逻辑中被跳过', async () => {
  const { module } = await loadClientModule()
  const nonExportable = new Set(['s2'])
  const sessions = [
    { sessionId: 's1' },
    { sessionId: 's2' },
    { sessionId: 's3' },
  ]
  assert.equal(module._test.isExportableSession('s2', nonExportable), false)
  assert.equal(module._test.isExportableSession('s1', nonExportable), true)
  assert.deepEqual(
    [...module._test.toggleSessionSelection(new Set(), 's2', nonExportable)],
    [],
  )
  assert.deepEqual(
    [...module._test.toggleGroupSelection(new Set(), sessions, nonExportable)],
    ['s1', 's3'],
  )
  assert.deepEqual(
    [
      ...module._test.toggleGroupSelection(
        new Set(['s1', 's3']),
        sessions,
        nonExportable,
      ),
    ],
    [],
  )
})

test('树按 cwd 归组，session.list 不可用时回退', async () => {
  const { module } = await loadClientModule()
  const group = module._test.groupFromWorkspaces
  assert.equal(typeof group, 'function')
  const items = [
    { workspaceId: 'w1', path: 'C:\\Work\\Proj', title: 'Proj', sessionIds: ['s1'] },
    { workspaceId: 'w2', path: 'C:\\Work\\Other', title: 'Other', sessionIds: ['s9'] },
  ]
  const listItems = [
    { sessionId: 's1', cwd: 'C:\\Work\\Proj', updatedAt: 1 },
    { sessionId: 's2', cwd: 'c:/work/proj', updatedAt: 2 },
    { sessionId: 's3', cwd: 'C:\\Elsewhere', updatedAt: 3 },
  ]
  const titles = new Map([['s1', '标题一']])
  const texts = { sessionFallback: (id) => `对话 ${id}`, ungrouped: '未分组' }

  const groups = group(items, listItems, titles, 'zh', texts, new Set(), false)
  const proj = groups.find((entry) => entry.cwd === 'C:\\Work\\Proj')
  assert.equal(proj.sessions.length, 2)
  assert.equal(proj.sessions.find((s) => s.sessionId === 's1').title, '标题一')
  const ungrouped = groups.find((entry) => entry.cwd === undefined)
  assert.equal(ungrouped.title, '未分组')
  assert.equal(ungrouped.sessions.length, 1)

  const fallback = group(items, [], titles, 'zh', texts, new Set(), false)
  assert.equal(fallback[0].sessions.length, 1)
  assert.equal(fallback[1].sessions.length, 1)
})

/* ==========================================================================
 * 状态化 Fake React + 虚拟定时器驱动器
 * 覆盖 E-25 / E-26 / E-27 / I-37 / I-38 / I-39
 * ========================================================================== */

function makeVirtualTimers() {
  let now = 0
  let seq = 0
  const timers = new Map()
  return {
    now: () => now,
    pending: () => timers.size,
    setTimeout(fn, ms = 0, ...args) {
      const id = ++seq
      timers.set(id, { id, at: now + Math.max(0, Number(ms) || 0), fn, args })
      return id
    },
    clearTimeout(id) {
      timers.delete(id)
    },
    async advance(ms) {
      const target = now + Math.max(0, ms)
      for (let guard = 0; guard < 500; guard++) {
        let next = null
        for (const timer of timers.values()) {
          if (timer.at > target) continue
          if (!next || timer.at < next.at || (timer.at === next.at && timer.id < next.id)) next = timer
        }
        if (!next) break
        timers.delete(next.id)
        now = Math.max(now, next.at)
        next.fn(...next.args)
        await new Promise((resolve) => setImmediate(resolve))
      }
      now = target
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

/** 有状态 Fake React：按组件路径保留 hooks 槽位，支持 useState/useEffect/useMemo/useRef 与类组件。 */
function makeStatefulReact() {
  const instances = new Map()
  let currentRender = null
  let rootElement = null
  let tree = null
  let dirty = true

  function isClassComponent(type) {
    return Boolean(type && type.prototype && typeof type.prototype.render === 'function')
  }
  function instanceAt(path) {
    let inst = instances.get(path)
    if (!inst) {
      inst = { hooks: [], pendingEffects: [] }
      instances.set(path, inst)
    }
    return inst
  }
  function renderNode(node, path) {
    if (node === null || node === undefined || typeof node === 'boolean') return null
    if (typeof node === 'string' || typeof node === 'number') return node
    if (Array.isArray(node)) return node.map((child, index) => renderNode(child, `${path}.${index}`))
    if (typeof node !== 'object') return node
    if (typeof node.type === 'function') {
      if (isClassComponent(node.type)) {
        const inst = instanceAt(path)
        if (!inst.instance) inst.instance = new node.type(node.props)
        inst.instance.props = node.props
        return renderNode(inst.instance.render(), `${path}$`)
      }
      const inst = instanceAt(path)
      const previous = currentRender
      currentRender = { inst, cursor: 0 }
      let output
      try {
        output = node.type(node.props)
      } finally {
        currentRender = previous
      }
      return renderNode(output, path)
    }
    const children = Array.isArray(node.children)
      ? node.children.map((child, index) => renderNode(child, `${path}.${index}`))
      : []
    return { type: node.type, props: node.props, children }
  }

  function nextSlot(inst, init) {
    const index = currentRender.cursor
    currentRender.cursor += 1
    if (inst.hooks.length <= index) inst.hooks.push(init())
    return inst.hooks[index]
  }
  function depsChanged(prev, next) {
    if (!prev || prev.length !== next.length) return true
    for (let i = 0; i < next.length; i++) if (!Object.is(prev[i], next[i])) return true
    return false
  }
  function createElement(type, props, ...children) {
    const flat = children.flat(Infinity).flat(Infinity)
    return { type, props: { ...(props ?? {}), children: flat }, children: flat }
  }
  function useState(initial) {
    const inst = currentRender.inst
    const slot = nextSlot(inst, () => ({
      value: typeof initial === 'function' ? initial() : initial,
    }))
    const setter = (next) => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (Object.is(value, slot.value)) return
      slot.value = value
      dirty = true
    }
    return [slot.value, setter]
  }
  function useRef(initial) {
    return nextSlot(currentRender.inst, () => ({ current: initial }))
  }
  function useMemo(factory, deps) {
    const inst = currentRender.inst
    const slot = nextSlot(inst, () => ({ value: undefined, deps: undefined, has: false }))
    if (!slot.has || depsChanged(slot.deps, deps ?? [])) {
      slot.value = factory()
      slot.deps = deps
      slot.has = true
    }
    return slot.value
  }
  function useEffect(fn, deps) {
    const inst = currentRender.inst
    const slot = nextSlot(inst, () => ({ deps: undefined, cleanup: undefined }))
    if (deps === undefined || depsChanged(slot.deps, deps)) {
      slot.deps = deps
      inst.pendingEffects.push({ slot, fn })
    }
  }
  async function settle() {
    await new Promise((resolve) => setImmediate(resolve))
    await new Promise((resolve) => setImmediate(resolve))
  }
  function hasPendingEffects() {
    for (const inst of instances.values()) if (inst.pendingEffects.length > 0) return true
    return false
  }
  async function flush() {
    for (let guard = 0; guard < 120; guard++) {
      if (dirty) {
        dirty = false
        tree = renderNode(rootElement, 'r')
      }
      for (const inst of instances.values()) {
        if (inst.pendingEffects.length === 0) continue
        const effects = inst.pendingEffects
        inst.pendingEffects = []
        for (const { slot, fn } of effects) {
          if (typeof slot.cleanup === 'function') {
            const cleanup = slot.cleanup
            slot.cleanup = undefined
            try {
              cleanup()
            } catch {
              // ignore cleanup failures in the fake runtime
            }
          }
          const result = fn()
          slot.cleanup = typeof result === 'function' ? result : undefined
        }
      }
      await settle()
      if (!dirty && !hasPendingEffects()) break
    }
    await settle()
    return tree
  }

  const React = {
    Component: class Component {
      constructor(props) {
        this.props = props
        this.state = {}
      }
      setState(partial) {
        this.state = {
          ...this.state,
          ...(typeof partial === 'function' ? partial(this.state) : partial),
        }
      }
    },
    createElement,
    useState,
    useEffect,
    useMemo,
    useRef,
  }
  return {
    React,
    async mount(element) {
      rootElement = element
      dirty = true
      return await flush()
    },
    flush,
    get tree() {
      return tree
    },
  }
}

function hostElements(node, predicate, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) hostElements(child, predicate, out)
    return out
  }
  if (predicate(node)) out.push(node)
  if (node.children) for (const child of node.children) hostElements(child, predicate, out)
  return out
}

/** 收集 checkbox / radio 及其外层 label 文案（测试用控件寻址）。 */
function collectControls(node, labelText = null, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) collectControls(child, labelText, out)
    return out
  }
  const nextLabel = node.type === 'label' ? collectText(node).join('') : labelText
  if (
    node.type === 'input' &&
    (node.props?.type === 'checkbox' || node.props?.type === 'radio')
  ) {
    out.push({ input: node, labelText: nextLabel })
  }
  if (node.children) for (const child of node.children) collectControls(child, nextLabel, out)
  return out
}

function makeInspectPayload(overrides = {}) {
  const data = {
    packBytes: 2048,
    source: { platform: 'linux', dshVersion: '0.4.0' },
    machineName: null,
    sessions: 1,
    workspaces: 0,
    attachments: 0,
    previewTargets: [],
    conflicts: { sessions: 0, workspaces: 0, attachments: 0 },
    conflictDetails: { sessions: [], workspaces: [], attachments: [] },
    ...overrides,
  }
  return { ok: true, result: { kind: 'success', text: JSON.stringify(data) } }
}

function fixtureFromWorkspaces(workspaces, options = {}) {
  const workspaceItems = []
  const listItems = []
  const catalogWorkspaces = []
  for (const workspace of workspaces) {
    workspaceItems.push({
      workspaceId: workspace.id,
      path: workspace.path,
      title: workspace.title,
      sessionIds: workspace.sessions.map((session) => session.id),
    })
    for (const session of workspace.sessions) {
      listItems.push({
        sessionId: session.id,
        cwd: session.cwd ?? workspace.path,
        updatedAt: 1,
        projections: { values: { title: session.title } },
      })
    }
    catalogWorkspaces.push({
      sessions: workspace.sessions.map((session) => ({
        id: session.id,
        title: session.title,
        sizeBytes: session.sizeBytes ?? 0,
      })),
    })
  }
  const ungrouped = []
  for (const session of options.ungrouped ?? []) {
    listItems.push({
      sessionId: session.id,
      cwd: session.cwd ?? 'C:\\Loose',
      updatedAt: 1,
      projections: { values: { title: session.title } },
    })
    ungrouped.push({
      id: session.id,
      title: session.title,
      sizeBytes: session.sizeBytes ?? 0,
    })
  }
  return {
    workspaceItems,
    listItems,
    archivedSessionIds: options.archivedSessionIds ?? [],
    catalog: {
      workspaces: catalogWorkspaces,
      ungrouped,
      nonExportableIds: options.nonExportableIds ?? [],
      meta: { platform: 'win32', dshHome: 'C:\\e2e-home', dshVersion: '0.3.0-rc.4' },
    },
  }
}

/**
 * 启动一个完整的有状态 MoverDialog：mount → 点击 footer 入口 → flush 至清单加载完成。
 */
async function openMoverDialog(options = {}) {
  const timers = makeVirtualTimers()
  const react = makeStatefulReact()
  const execCalls = []
  const commandCalls = []
  let followCalls = 0

  async function defaultExec(request) {
    const { action, args } = request
    if (action === 'list') {
      return {
        ok: true,
        result: {
          kind: 'success',
          text: JSON.stringify(
            options.catalog ?? { workspaces: [], ungrouped: [], meta: { platform: 'win32' } },
          ),
        },
      }
    }
    if (action === 'inspect') {
      const payload = options.inspect
        ? await options.inspect(args)
        : makeInspectPayload()
      return payload
    }
    if (action === 'size') {
      const items = typeof options.size === 'function' ? options.size(args) : options.size ?? []
      return { ok: true, result: { kind: 'success', text: JSON.stringify({ items }) } }
    }
    if (action === 'task.start') {
      return { ok: true, result: { taskId: 'task-1' } }
    }
    if (action === 'task.poll') {
      return {
        ok: true,
        result: {
          status: 'success',
          frames: [],
          nextCursor: 1,
          result: { kind: 'success', text: options.successText ?? '完成' },
        },
      }
    }
    return { ok: true, result: { kind: 'success', text: '{}' } }
  }

  const remote = {
    session: { list: async () => ({ items: options.listItems ?? [] }) },
    workspace: {
      follow: async () => {
        followCalls += 1
        return {
          [Symbol.asyncIterator]: async function* () {
            yield {
              type: 'baseline',
              value: {
                items: options.workspaceItems ?? [],
                archivedSessionIds: options.archivedSessionIds ?? [],
              },
            }
          },
        }
      },
    },
    commands: {
      execute: async (agentId, line, attachments) => {
        commandCalls.push({ agentId, line, attachments })
        return { ok: true, value: { result: { kind: 'success', text: '完成' } } }
      },
    },
  }

  let factory
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(definition) {
          factory = definition.factory
        },
      },
      addEventListener() {},
      removeEventListener() {},
    },
    navigator: {},
    console: { error() {}, log() {}, warn() {} },
    AbortController,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    fetch: async (url, init) => {
      const request = { ...JSON.parse(init.body), url }
      execCalls.push(request)
      const payload = await (options.exec
        ? options.exec(request, defaultExec)
        : defaultExec(request))
      return {
        status: payload?.__status ?? 200,
        ok: true,
        json: async () => payload,
      }
    },
  }
  const code = await readFile(fileURLToPath(CLIENT_FILE), 'utf8')
  vm.runInNewContext(code, sandbox)
  assert.equal(typeof factory, 'function', 'factory should be registered')
  const module = factory((name) => {
    if (name === 'react') return react.React
    throw new Error(`unexpected require: ${name}`)
  })
  const { ctx, registrations } = makeFakeCtx(options.localeId ?? 'zh')
  ctx.remote = remote
  module.apply(ctx)
  const footer = registrations.find((item) => item.key === 'sidebar.footer.action').result.component
  const overlay = registrations.find((item) => item.key === 'shell.overlay').result.component
  await react.mount(
    react.React.createElement(
      'div',
      null,
      react.React.createElement(footer),
      react.React.createElement(overlay),
    ),
  )
  const t = module._test.TEXTS[options.localeId ?? 'zh']
  const launcher = hostElements(
    react.tree,
    (node) => node.type === 'button' && node.props?.title === t.launcher,
  )[0]
  assert.ok(launcher, 'footer launcher button should exist')
  launcher.props.onClick({ preventDefault() {}, stopPropagation() {} })
  await react.flush()

  const driver = {
    module,
    timers,
    execCalls,
    commandCalls,
    followCalls: () => followCalls,
    get tree() {
      return react.tree
    },
    flush: () => react.flush(),
    async advance(ms) {
      await timers.advance(ms)
      await react.flush()
    },
    texts() {
      return collectText(react.tree)
    },
    text() {
      return collectText(react.tree).join('\n')
    },
    control(label) {
      const matches = collectControls(react.tree).filter((entry) => entry.labelText === label)
      assert.equal(
        matches.length,
        1,
        `expected exactly one control labelled ${JSON.stringify(label)}, got ${matches.length}`,
      )
      return matches[0].input
    },
    button(text) {
      return (
        hostElements(
          react.tree,
          (node) => node.type === 'button' && collectText(node).join('') === text,
        )[0] ?? null
      )
    },
    async change(label, value) {
      const input = driver.control(label)
      input.props.onChange({
        target: {
          checked: typeof value === 'boolean' ? value : Boolean(input.props.checked),
          value: typeof value === 'string' ? value : undefined,
        },
      })
      await react.flush()
    },
    async toggle(label) {
      const input = driver.control(label)
      await driver.change(label, !input.props.checked)
    },
    async click(text) {
      const matches = hostElements(
        react.tree,
        (node) => node.type === 'button' && collectText(node).join('') === text,
      )
      assert.equal(
        matches.length,
        1,
        `expected exactly one button ${JSON.stringify(text)}, got ${matches.length}`,
      )
      matches[0].props.onClick({ preventDefault() {}, stopPropagation() {} })
      await react.flush()
    },
    async type(placeholder, value) {
      const matches = hostElements(
        react.tree,
        (node) =>
          node.type === 'input' && node.props?.type === 'text' && node.props.placeholder === placeholder,
      )
      assert.equal(
        matches.length,
        1,
        `expected exactly one text input with placeholder ${JSON.stringify(placeholder)}, got ${matches.length}`,
      )
      matches[0].props.onChange({ target: { value } })
      await react.flush()
    },
  }
  return driver
}

/* --------------------------------------------------------------------------
 * E-25 / E-26 / E-27：Web UI 交互升级（G-5）
 * -------------------------------------------------------------------------- */

test('E-25 导出模式文案、includeFiles 三态联动与 300ms 体积估算防抖', async () => {
  const fixture = fixtureFromWorkspaces(
    [
      {
        id: 'w1',
        path: 'C:\\Work\\Alpha',
        title: 'Alpha',
        sessions: [
          { id: 's_a1', title: 'A-One' },
          { id: 's_a2', title: 'A-Two' },
        ],
      },
      {
        id: 'w2',
        path: 'C:\\Work\\Beta',
        title: 'Beta',
        sessions: [{ id: 's_b1', title: 'B-One' }],
      },
    ],
    {
      ungrouped: [
        { id: 's_u1', title: 'U-One' },
        { id: 's_u2', title: 'U-Two' },
      ],
    },
  )
  const driver = await openMoverDialog({
    ...fixture,
    size: (args) => args.dirs.map((path) => ({ path, bytes: 1024 })),
  })
  const { TEXTS } = driver.module._test
  assert.equal(TEXTS.zh.exportModeSessions, '按对话与工作区选择（默认）')
  assert.equal(TEXTS.zh.exportModeWorkspaces, '仅空工作区或项目文件')
  assert.equal(TEXTS.en.exportModeSessions, 'Choose conversations and workspaces (default)')
  assert.equal(TEXTS.en.exportModeWorkspaces, 'Empty workspaces or project files only')
  assert.ok(driver.button('按对话与工作区选择（默认）'))
  assert.ok(driver.button('仅空工作区或项目文件'))

  // M === 0：文件复选框禁用、未勾选、提示未关联，且不发起任何 size 请求。
  assert.equal(driver.control('将工作区一并导出').props.disabled, true)
  assert.equal(driver.control('将工作区一并导出').props.checked, false)
  assert.ok(driver.texts().includes('所选对话未关联项目文件夹'))
  await driver.toggle('未分组2 个对话')
  assert.ok(driver.texts().includes('已选 2 个未分组对话（默认含对话附件）'))
  assert.equal(driver.control('将工作区一并导出').props.disabled, true)
  assert.equal(driver.control('将工作区一并导出').props.checked, false)
  await driver.advance(400)
  assert.equal(driver.timers.pending(), 0)
  assert.equal(driver.execCalls.filter((call) => call.action === 'size').length, 0)

  // M > 0 且用户未手动操作：自动勾选 includeFiles，并重新开始 300ms 防抖。
  await driver.toggle('Alpha2 个对话')
  assert.equal(driver.control('将工作区一并导出').props.disabled, false)
  assert.equal(driver.control('将工作区一并导出').props.checked, true)
  await driver.toggle('Beta1 个对话')
  await driver.advance(250)
  const sizeCalls = () => driver.execCalls.filter((call) => call.action === 'size')
  assert.equal(sizeCalls().length, 0, '防抖窗口内不应触发 size')
  await driver.advance(60)
  assert.equal(sizeCalls().length, 1, '防抖结束只应触发一次 size')
  assert.deepEqual(sizeCalls()[0].args.dirs, ['C:\\Work\\Alpha', 'C:\\Work\\Beta'])
  assert.ok(driver.texts().includes('已选 2 个工作区 · 5 个对话 · 含项目文件约 2.0 KB（默认含对话附件）'))

  // 用户手动关闭后，增减会话/工作区不再自动改回 includeFiles。
  await driver.toggle('将工作区一并导出')
  assert.equal(driver.control('将工作区一并导出').props.checked, false)
  await driver.advance(400)
  const countAfterManualOff = sizeCalls().length
  await driver.toggle('Beta1 个对话')
  assert.equal(driver.control('将工作区一并导出').props.checked, false)
  await driver.toggle('Beta1 个对话')
  assert.equal(driver.control('将工作区一并导出').props.checked, false)
  await driver.advance(400)
  assert.equal(sizeCalls().length, countAfterManualOff, '用户手动关闭后不应再发 size 请求')
  assert.ok(driver.texts().includes('已选 5 个对话（保留 2 个工作区归组，不含项目代码文件）'))

  // 命令回退通道：关闭附件时拼 --no-attachments。
  const fallback = await openMoverDialog({
    ...fixture,
    exec: async (request, fallbackExec) => {
      if (request.action === 'task.start' || request.action === 'export') return { __status: 404 }
      return fallbackExec(request)
    },
  })
  await fallback.type('保存位置：输入完整路径，或点「选择目录」', 'C:\\packs\\out.dshpack')
  await fallback.toggle('未分组2 个对话')
  await fallback.toggle('包含附件（图片 / 文件）')
  assert.equal(fallback.control('包含附件（图片 / 文件）').props.checked, false)
  await fallback.click('开始打包')
  assert.equal(fallback.commandCalls.length, 1)
  assert.ok(fallback.commandCalls[0].line.includes('--no-attachments'))
  assert.ok(!fallback.commandCalls[0].line.includes('--attachments '))
})

test('E-26 底部固定摘要栏三态文案（M/N/大小），附件默认开启', async () => {
  const MB = 1024 * 1024
  const workspaceBytesByPath = new Map([
    ['C:\\Work\\Alpha', 300 * MB],
    ['C:\\Work\\Beta', 300 * MB],
    ['C:\\Work\\Gamma', 210 * MB],
  ])
  const fixture = fixtureFromWorkspaces(
    [
      {
        id: 'w1',
        path: 'C:\\Work\\Alpha',
        title: 'Alpha',
        sessions: [
          { id: 's1', title: 'One', sizeBytes: 6 * MB },
          { id: 's2', title: 'Two', sizeBytes: 6 * MB },
        ],
      },
      {
        id: 'w2',
        path: 'C:\\Work\\Beta',
        title: 'Beta',
        sessions: [
          { id: 's3', title: 'Three', sizeBytes: 6 * MB },
          { id: 's4', title: 'Four', sizeBytes: 6 * MB },
        ],
      },
      {
        id: 'w3',
        path: 'C:\\Work\\Gamma',
        title: 'Gamma',
        sessions: [{ id: 's5', title: 'Five', sizeBytes: 6 * MB }],
      },
    ],
    {
      ungrouped: [
        { id: 'u1', title: 'U-One', cwd: 'C:\\Loose', sizeBytes: 0 },
        { id: 'u2', title: 'U-Two', cwd: 'C:\\Loose', sizeBytes: 0 },
        { id: 'u3', title: 'U-Three', cwd: 'C:\\Loose', sizeBytes: 0 },
      ],
    },
  )
  let resolveSize = null
  let sizeCalls = 0
  const driver = await openMoverDialog({
    ...fixture,
    exec: async (request, fallbackExec) => {
      if (request.action === 'size') {
        sizeCalls += 1
        return new Promise((resolve) => {
          resolveSize = () =>
            resolve({
              ok: true,
              result: {
                kind: 'success',
                text: JSON.stringify({
                  items: request.args.dirs.map((path) => ({
                    path,
                    bytes: workspaceBytesByPath.get(path) ?? 0,
                  })),
                }),
              },
            })
        })
      }
      return fallbackExec(request)
    },
  })
  assert.equal(driver.control('包含附件（图片 / 文件）').props.checked, true, '附件默认开启')

  await driver.toggle('Alpha2 个对话')
  await driver.toggle('Beta2 个对话')
  await driver.toggle('Gamma1 个对话')
  await driver.advance(300)
  assert.equal(sizeCalls, 1)
  assert.ok(
    driver.texts().includes('已选 3 个工作区 · 5 个对话 · 正在估算项目文件…（默认含对话附件）'),
    '估算中应显示加载文案',
  )
  resolveSize()
  await driver.flush()
  const fullSummary = '已选 3 个工作区 · 5 个对话 · 含项目文件约 840 MB（默认含对话附件）'
  assert.ok(driver.texts().includes(fullSummary), '状态 ① 逐字匹配')

  // 状态 ②：保留工作区归组但不含项目代码文件。
  await driver.toggle('将工作区一并导出')
  await driver.toggle('Gamma1 个对话')
  const withoutFiles = '已选 4 个对话（保留 2 个工作区归组，不含项目代码文件）'
  assert.ok(driver.texts().includes(withoutFiles), '状态 ② 逐字匹配')
  assert.ok(!driver.texts().includes(fullSummary))

  // 状态 ③：选中未分组对话且不含任何已登记工作区。
  await driver.toggle('Alpha2 个对话')
  await driver.toggle('Beta2 个对话')
  await driver.toggle('未分组3 个对话')
  const ungrouped = '已选 3 个未分组对话（默认含对话附件）'
  assert.ok(driver.texts().includes(ungrouped), '状态 ③ 逐字匹配')

  const { formatSelectionSummary, TEXTS } = driver.module._test
  assert.equal(
    formatSelectionSummary({
      texts: TEXTS.zh,
      workspaces: 3,
      sessions: 5,
      includeFiles: true,
      fileBytesLoading: false,
      bytesText: '840 MB',
    }),
    fullSummary,
  )
  assert.equal(
    formatSelectionSummary({
      texts: TEXTS.en,
      workspaces: 3,
      sessions: 5,
      includeFiles: true,
      fileBytesLoading: false,
      bytesText: '840 MB',
    }),
    '3 workspaces · 5 conversations · ~840 MB with project files (conversation attachments included by default)',
  )
  assert.equal(
    formatSelectionSummary({
      texts: TEXTS.zh,
      workspaces: 2,
      sessions: 4,
      includeFiles: false,
      fileBytesLoading: false,
      bytesText: '0 B',
    }),
    withoutFiles,
  )
  assert.equal(
    formatSelectionSummary({
      texts: TEXTS.en,
      workspaces: 0,
      sessions: 3,
      includeFiles: false,
      fileBytesLoading: false,
      bytesText: '0 B',
    }),
    '3 ungrouped conversations selected (conversation attachments included by default)',
  )
  assert.ok(
    driver.texts().every((line) => !line.includes('includeFiles') && !line.includes('workspaceKey')),
    '摘要文案不得出现技术术语',
  )
})

test('E-27 归档会话可单选导出、工作区行级全选隔离归档且切换不重刷远端', async () => {
  const fixture = fixtureFromWorkspaces(
    [
      {
        id: 'w1',
        path: 'C:\\Work\\Proj',
        title: 'Proj',
        sessions: [
          { id: 's_norm', title: 'Norm' },
          { id: 's_pin', title: 'Pinned One' },
          { id: 's_arc', title: 'Archived One' },
          { id: 's_sq', title: 'Sqlite One' },
        ],
      },
    ],
    { archivedSessionIds: ['s_arc'], nonExportableIds: ['s_sq'] },
  )
  const driver = await openMoverDialog(fixture)

  // 初始不展示归档会话，行级全选只覆盖未归档可导出会话。
  assert.ok(!driver.texts().includes('Archived One'))
  assert.equal(driver.followCalls(), 1)
  await driver.toggle('Proj3 个对话')
  assert.equal(driver.control('Norm').props.checked, true)
  assert.equal(driver.control('Pinned One').props.checked, true)
  assert.equal(driver.control('Sqlite One（SQLite 存储，暂不支持导出）').props.checked, false)
  assert.equal(driver.control('Sqlite One（SQLite 存储，暂不支持导出）').props.disabled, true)

  // 重复点击整组：取消全部。
  await driver.toggle('Proj3 个对话')
  assert.equal(driver.control('Norm').props.checked, false)
  assert.equal(driver.control('Pinned One').props.checked, false)

  // 展开归档：只重新派生分组，不重刷远端、不丢选区。
  await driver.toggle('显示已归档')
  assert.equal(driver.followCalls(), 1, '切换显示已归档不应重刷远端')
  assert.ok(driver.texts().includes('Archived One'))
  assert.equal(driver.control('Archived One').props.disabled, false)
  assert.equal(driver.control('Archived One').props.checked, false)
  const groupCheckbox = driver.control('Proj4 个对话')
  assert.equal(groupCheckbox.props.checked, false, '整组复选框不得把归档会话计入 allSelected')

  // 单勾归档会话：只切换它自己；整组仍为未全选。
  await driver.toggle('Archived One')
  assert.equal(driver.control('Archived One').props.checked, true)
  assert.equal(driver.control('Norm').props.checked, false)
  assert.equal(driver.control('Pinned One').props.checked, false)
  assert.equal(driver.control('Proj4 个对话').props.checked, false)

  // 导出只带归档会话。
  await driver.type('保存位置：输入完整路径，或点「选择目录」', 'C:\\packs\\out.dshpack')
  await driver.click('开始打包')
  const startCalls = () => driver.execCalls.filter((call) => call.action === 'task.start')
  assert.equal(startCalls().length, 1)
  assert.deepEqual(startCalls()[0].args.sessionIds, ['s_arc'])
  assert.equal(startCalls()[0].args.options.attachments, true)
  // E-25：s_arc 属于已登记工作区 Proj（M=1），在用户未手动改过文件选项时自动联动开启 includeFiles。
  assert.equal(startCalls()[0].args.includeFiles, true)
  assert.equal(driver.followCalls(), 2, '导出成功后的刷新会重新读取远端一次')

  // 取消单选的归档会话，切回隐藏再展开，选区不丢；整组只选中未归档可导出会话。
  await driver.toggle('Archived One')
  await driver.toggle('显示已归档')
  assert.ok(!driver.texts().includes('Archived One'))
  assert.equal(driver.followCalls(), 2)
  await driver.toggle('显示已归档')
  assert.equal(driver.followCalls(), 2)
  await driver.toggle('Proj4 个对话')
  assert.equal(driver.control('Archived One').props.checked, false)
  assert.equal(driver.control('Norm').props.checked, true)
  assert.equal(driver.control('Pinned One').props.checked, true)
  await driver.click('开始打包')
  assert.equal(startCalls().length, 2)
  const second = startCalls()[1].args.sessionIds
  assert.equal(second.length, 2)
  assert.deepEqual([...second].sort(), ['s_norm', 's_pin'])
  assert.ok(!second.includes('s_sq'))

  // 纯函数：归档会话在分组对象上带 archived 标记。
  const groups = driver.module._test.groupFromWorkspaces(
    fixture.workspaceItems,
    fixture.listItems,
    new Map([['s_arc', 'Archived One']]),
    'zh',
    driver.module._test.TEXTS.zh,
    new Set(['s_arc']),
    true,
  )
  const proj = groups.find((group) => group.cwd === 'C:\\Work\\Proj')
  assert.equal(proj.sessions.find((session) => session.sessionId === 's_arc').archived, true)
  assert.equal(proj.sessions.find((session) => session.sessionId === 's_norm').archived, false)
})

/* --------------------------------------------------------------------------
 * I-37 / I-38 / I-39：导入预览与覆盖确认（G-5）
 * -------------------------------------------------------------------------- */

test('I-37 导入路径变化触发 250ms 防抖只读预览并丢弃过期响应', async () => {
  const PACK_A = 'C:\\packs\\a.dshpack'
  const PACK_B = 'C:\\packs\\b.dshpack'
  const PACK_ERR = 'C:\\packs\\err.dshpack'
  const PACK_OK = 'C:\\packs\\ok.dshpack'
  const PACK_OK2 = 'C:\\packs\\ok2.dshpack'
  const TARGET = 'C:\\target\\one'
  const pending = []
  const driver = await openMoverDialog({
    inspect: (args) => {
      if (args.pack === PACK_A) {
        return new Promise((resolve) => pending.push({ args, resolve }))
      }
      if (args.pack === PACK_ERR) {
        return new Promise((resolve) => pending.push({ args, resolve }))
      }
      if (args.pack === PACK_OK) {
        return new Promise((resolve) => pending.push({ args, resolve }))
      }
      if (args.pack === PACK_B) return makeInspectPayload({ machineName: 'SRC-B', sessions: 9 })
      if (args.pack === PACK_OK2) return makeInspectPayload({ machineName: 'SRC-OK2', sessions: 2 })
      return makeInspectPayload()
    },
  })
  const inspectCalls = () => driver.execCalls.filter((call) => call.action === 'inspect')
  await driver.click('导入')

  // 只填包路径：250ms 后自动预览（无 target 键）。
  await driver.type('迁移包路径', PACK_A)
  assert.equal(inspectCalls().length, 0)
  await driver.advance(249)
  assert.equal(inspectCalls().length, 0, '防抖窗口内不得请求预览')
  await driver.advance(1)
  assert.equal(inspectCalls().length, 1, '到达 250ms 应自动触发预览')
  assert.deepEqual(inspectCalls()[0].args, { pack: PACK_A })
  assert.equal(driver.timers.pending(), 0)

  // 再填目标目录：重新计时 250ms，携带 target 发起第二次预览（响应 B）。
  await driver.type('目标目录（必填）', TARGET)
  await driver.advance(250)
  assert.equal(inspectCalls().length, 2)
  assert.deepEqual(inspectCalls()[1].args, { pack: PACK_A, target: TARGET })
  assert.equal(pending.length, 2)

  // 快响应 B 先到：落地 SRC-NEW。
  pending[1].resolve(makeInspectPayload({ machineName: 'SRC-NEW', sessions: 7 }))
  await driver.flush()
  assert.ok(driver.text().includes('来源机器：SRC-NEW'))
  assert.ok(driver.text().includes('对话 7 · 工作区 0 · 附件 0'))

  // 慢响应 A 后到：已被丢弃，不覆盖预览、不改错误。
  pending[0].resolve(makeInspectPayload({ machineName: 'SRC-OLD', sessions: 3 }))
  await driver.flush()
  assert.ok(driver.text().includes('来源机器：SRC-NEW'))
  assert.ok(!driver.text().includes('SRC-OLD'))
  assert.ok(!driver.text().includes('对话 3 · 工作区 0 · 附件 0'))

  // 过期错误响应同样丢弃：不覆盖已落地的新预览，也不污染错误提示。
  await driver.type('迁移包路径', PACK_ERR)
  await driver.advance(250)
  assert.equal(pending.length, 3)
  await driver.type('迁移包路径', PACK_OK)
  await driver.advance(250)
  assert.equal(pending.length, 4)
  pending[3].resolve(makeInspectPayload({ machineName: 'SRC-OK', sessions: 5 }))
  await driver.flush()
  assert.ok(driver.text().includes('来源机器：SRC-OK'))
  pending[2].resolve({ ok: false, error: 'stale inspect failure' })
  await driver.flush()
  assert.ok(!driver.text().includes('stale inspect failure'))
  assert.ok(driver.text().includes('来源机器：SRC-OK'))

  // 手动「预览」：清除挂起的防抖定时器并立即请求；随后时间推进不再重复请求。
  await driver.type('迁移包路径', PACK_OK2)
  assert.equal(driver.timers.pending(), 1, '输入后应挂起一个防抖定时器')
  const beforeManual = inspectCalls().length
  await driver.click('预览')
  assert.equal(inspectCalls().length, beforeManual + 1)
  assert.deepEqual(inspectCalls()[beforeManual].args, { pack: PACK_OK2, target: TARGET })
  assert.equal(driver.timers.pending(), 0, '手动预览应清理挂起的防抖定时器')
  assert.ok(driver.text().includes('来源机器：SRC-OK2'))
  await driver.advance(300)
  assert.equal(inspectCalls().length, beforeManual + 1)
})

test('I-38 覆盖模式防绕过确认：补预览、过期目标重检、取消零导入、确认一次导入、零冲突直导', async () => {
  const PACK = 'C:\\packs\\dup.dshpack'
  const TARGET_A = 'C:\\target\\a'
  const TARGET_B = 'C:\\target\\b'
  const conflictPayload = () =>
    makeInspectPayload({
      machineName: 'SRC-CONFLICT',
      sessions: 2,
      conflicts: { sessions: 1, workspaces: 0, attachments: 0 },
      conflictDetails: {
        sessions: [{ id: 's_old', title: 'Old One', kind: 'in-place' }],
        workspaces: [],
        attachments: [],
      },
    })
  const cleanPayload = () =>
    makeInspectPayload({
      conflicts: { sessions: 0, workspaces: 0, attachments: 0 },
      conflictDetails: { sessions: [], workspaces: [], attachments: [] },
    })
  const starts = (driver) => driver.execCalls.filter((call) => call.action === 'task.start')

  // ① preview === null：点击导入必须先补预览，未确认前绝不发起任务。
  const pending = []
  const d1 = await openMoverDialog({
    successText: '导入完成',
    inspect: (args) => new Promise((resolve) => pending.push({ args, resolve })),
  })
  await d1.click('导入')
  await d1.change('已存在对话：覆盖', true)
  await d1.type('迁移包路径', PACK)
  await d1.type('目标目录（必填）', TARGET_A)
  await d1.click('开始导入')
  assert.equal(pending.length, 1, '必须为新 (pack,target) 补发一次只读预览')
  assert.deepEqual(pending[0].args, { pack: PACK, target: TARGET_A })
  assert.equal(starts(d1).length, 0, '补预览未返回前不得调用 task.start')
  assert.equal(d1.timers.pending(), 0, '手动导入应清理挂起的防抖定时器')

  pending[0].resolve(conflictPayload())
  await d1.flush()
  assert.ok(d1.texts().includes('目标已存在数据，覆盖前需要再次确认（旧文件会自动备份）。'))
  assert.ok(d1.texts().includes('与当前数据冲突：1 个对话、0 个工作区'))
  assert.ok(d1.button('确认覆盖'))
  assert.ok(d1.button('取消'))
  assert.equal(starts(d1).length, 0, '出现二次确认框时不得发起导入')

  await d1.click('取消')
  assert.equal(d1.button('确认覆盖'), null)
  assert.equal(d1.button('取消'), null)
  assert.ok(!d1.texts().includes('目标已存在数据，覆盖前需要再次确认（旧文件会自动备份）。'))
  assert.equal(starts(d1).length, 0, '点击取消全程零次导入')

  // 再次点击「开始导入」：预览已新鲜，不重复 inspect，重新弹出确认框。
  await d1.click('开始导入')
  assert.equal(pending.length, 1, '新鲜预览不应重复请求 inspect')
  assert.equal(starts(d1).length, 0)
  assert.ok(d1.button('确认覆盖'))

  await d1.click('确认覆盖')
  assert.equal(starts(d1).length, 1, '点击确认覆盖后恰好发起一次导入')
  const call1 = starts(d1)[0].args
  assert.equal(call1.kind, 'import')
  assert.equal(call1.pack, PACK)
  assert.equal(call1.target, TARGET_A)
  assert.equal(call1.options.sessionPolicy, 'overwrite')
  assert.ok(d1.texts().includes('导入完成'))
  assert.equal(d1.button('确认覆盖'), null)

  // ② 改 targetRoot 后旧预览过期：点击导入必须为最新目标重新只读预览。
  const pending2 = []
  let inspectCount2 = 0
  const d2 = await openMoverDialog({
    inspect: (args) => {
      inspectCount2 += 1
      if (args.target === TARGET_B) {
        return new Promise((resolve) => pending2.push({ args, resolve }))
      }
      return conflictPayload()
    },
  })
  await d2.click('导入')
  await d2.change('已存在对话：覆盖', true)
  await d2.type('迁移包路径', PACK)
  await d2.type('目标目录（必填）', TARGET_A)
  await d2.advance(250)
  assert.equal(inspectCount2, 1)
  assert.ok(d2.texts().includes('与当前数据冲突：1 个对话、0 个工作区'))

  await d2.type('目标目录（必填）', TARGET_B)
  await d2.click('开始导入')
  assert.equal(inspectCount2, 2, '目标变化后必须为最新目标重新请求预览')
  assert.deepEqual(pending2[0].args, { pack: PACK, target: TARGET_B })
  assert.equal(starts(d2).length, 0, '新目标预览未返回前不得导入')
  await d2.advance(300)
  assert.equal(inspectCount2, 2, '被手动导入清除的防抖定时器不得再次触发')

  pending2[0].resolve(conflictPayload())
  await d2.flush()
  assert.ok(d2.button('确认覆盖'))
  assert.equal(starts(d2).length, 0)
  await d2.click('取消')
  assert.equal(starts(d2).length, 0)
  await d2.click('开始导入')
  assert.equal(inspectCount2, 2, '最新目标的新鲜预览可直接复用')
  assert.ok(d2.button('确认覆盖'))
  await d2.click('确认覆盖')
  assert.equal(starts(d2).length, 1)
  assert.equal(starts(d2)[0].args.target, TARGET_B)
  assert.equal(starts(d2)[0].args.options.sessionPolicy, 'overwrite')

  // ③ 冲突为 0：即使 preview === null 也无需二次确认，直接发起一次导入。
  let inspectCount3 = 0
  const d3 = await openMoverDialog({
    inspect: () => {
      inspectCount3 += 1
      return cleanPayload()
    },
  })
  await d3.click('导入')
  await d3.change('已存在对话：覆盖', true)
  await d3.type('迁移包路径', PACK)
  await d3.type('目标目录（必填）', TARGET_A)
  await d3.click('开始导入')
  assert.equal(inspectCount3, 1)
  assert.equal(starts(d3).length, 1, '无冲突时点击一次即导入一次')
  assert.equal(starts(d3)[0].args.options.sessionPolicy, 'overwrite')
  assert.ok(!d3.texts().includes('目标已存在数据，覆盖前需要再次确认（旧文件会自动备份）。'))
  assert.equal(d3.button('确认覆盖'), null)

  // ④ 有效预览且冲突为 0：直接导入，不重复 inspect。
  let inspectCount4 = 0
  const d4 = await openMoverDialog({
    inspect: () => {
      inspectCount4 += 1
      return cleanPayload()
    },
  })
  await d4.click('导入')
  await d4.change('已存在对话：覆盖', true)
  await d4.type('迁移包路径', PACK)
  await d4.type('目标目录（必填）', TARGET_A)
  await d4.advance(250)
  assert.equal(inspectCount4, 1)
  await d4.click('开始导入')
  assert.equal(inspectCount4, 1, '新鲜且无冲突的预览无需再 inspect')
  assert.equal(starts(d4).length, 1)
  assert.equal(d4.button('确认覆盖'), null)
})

test('I-39 导入预览并列展示侧栏标题与物理目录、未分组独立成行且导入结果一致', async () => {
  const PACK = 'C:\\packs\\preview.dshpack'
  const TARGET = 'D:\\out'
  const sidebarRow = 'Proj（导入 1） → D:\\out\\Proj (1)（改名）'
  const createRow = 'Named → D:\\out\\Named（新建）'
  const ungroupedRow = '未归入工作区 → D:\\out\\_ungrouped（2 个对话，不创建侧栏工作区）'
  const successLine = `导入完成\n${ungroupedRow}`
  let inspectArgs = null
  const driver = await openMoverDialog({
    successText: successLine,
    inspect: (args) => {
      inspectArgs = args
      return makeInspectPayload({
        packBytes: 4096,
        machineName: 'SRC-M',
        sessions: 3,
        workspaces: 1,
        attachments: 2,
        previewTargets: [
          {
            workspaceKey: 'ws-1',
            title: 'Proj',
            sidebarTitle: 'Proj（导入 1）',
            path: 'D:\\out\\Proj (1)',
            action: 'rename',
          },
          {
            workspaceKey: 'ws-2',
            title: 'Named',
            sidebarTitle: 'Named',
            path: 'D:\\out\\Named',
            action: 'create',
          },
        ],
        ungroupedTarget: { count: 2, path: 'D:\\out\\_ungrouped' },
      })
    },
  })
  await driver.click('导入')
  await driver.type('迁移包路径', PACK)
  await driver.type('目标目录（必填）', TARGET)
  await driver.advance(250)
  assert.deepEqual(inspectArgs, { pack: PACK, target: TARGET })

  const texts = driver.texts()
  assert.ok(texts.includes('对话 3 · 工作区 1 · 附件 2'), '工作区计数不含未分组虚拟组')
  assert.ok(!texts.includes('工作区 2'), '未分组不计入工作区数量')
  assert.ok(texts.includes('linux · DSH 0.4.0 · 4.0 KB · 来源机器：SRC-M'))
  assert.ok(texts.includes(sidebarRow), '同一行并列侧栏标题与物理目录')
  assert.ok(texts.includes(createRow))
  assert.ok(texts.includes(ungroupedRow), '未分组独立一行')

  // 未分组行是独立的 div 文本行，而不是工作区列表中的一行。
  const ungroupedDivs = hostElements(
    driver.tree,
    (node) =>
      node.type === 'div' &&
      node.children.length === 1 &&
      node.children[0] === ungroupedRow,
  )
  assert.equal(ungroupedDivs.length, 1)
  assert.ok(!driver.texts().includes('未归入工作区 → D:\\out\\_ungrouped（1 个对话，不创建侧栏工作区）'))

  // 跳过模式（默认）导入：无需二次确认，结果摘要同样带出未分组独立目标。
  await driver.click('开始导入')
  const starts = driver.execCalls.filter((call) => call.action === 'task.start')
  assert.equal(starts.length, 1)
  assert.deepEqual(starts[0].args, {
    kind: 'import',
    pack: PACK,
    target: TARGET,
    options: { sessionPolicy: 'skip' },
  })
  const messageDivs = hostElements(
    driver.tree,
    (node) =>
      node.type === 'div' &&
      node.children.length === 1 &&
      typeof node.children[0] === 'string' &&
      node.children[0].startsWith('导入完成'),
  )
  assert.equal(messageDivs.length, 1)
  assert.equal(messageDivs[0].children[0], successLine)
  assert.ok(messageDivs[0].children[0].includes(ungroupedRow))
  assert.ok(driver.texts().includes('导入内容若未出现在左侧列表，请重启 DSH 后可见（工作区索引在启动时构建）。'))
})

test('ADR-0027：导出页高级选项默认勾选全量打包与导出工作区附加目录，且开关正确传递', async () => {
  const fixture = fixtureFromWorkspaces([
    {
      id: 'w1',
      path: 'C:\\Work\\Multi',
      title: 'Multi',
      sessions: [{ id: 's1', title: 'S1' }],
    },
  ])
  const driver = await openMoverDialog(fixture)
  assert.equal(driver.control('全量打包（不排除任何目录）').props.checked, true)
  assert.equal(driver.control('导出工作区附加目录').props.checked, true)

  await driver.toggle('Multi1 个对话')
  await driver.type('保存位置：输入完整路径，或点「选择目录」', 'C:\\packs\\m1.dshpack')
  await driver.click('开始打包')
  const starts = () => driver.execCalls.filter((call) => call.action === 'task.start')
  assert.equal(starts().length, 1)
  assert.equal(starts()[0].args.options.full, true)
  assert.equal(starts()[0].args.options.includeExtraDirs, true)

  await driver.toggle('全量打包（不排除任何目录）')
  await driver.toggle('导出工作区附加目录')
  await driver.click('开始打包')
  assert.equal(starts().length, 2)
  assert.equal(starts()[1].args.options.full, false)
  assert.equal(starts()[1].args.options.includeExtraDirs, false)
})
