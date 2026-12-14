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
