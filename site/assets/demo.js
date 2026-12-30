const demo = document.querySelector('.demo')
const windowPreview = demo.querySelector('.window')
const byId = id => document.getElementById(id)
const workspaceLinks = demo.querySelectorAll('[data-workspace]')
const docLinks = demo.querySelectorAll('[data-thread]')
const docMenus = demo.querySelectorAll('[data-doc-view]')
const screens = demo.querySelectorAll('.terminal .screen[data-branch]')
const workspaceTabs = demo.querySelector('.terminal [role="tablist"]')
const docTabs = byId('demo-doc').querySelector('[role="tablist"]')
const docMenuToggle = byId('doc-menu').querySelector('summary')
const docMenuName = docMenuToggle.getAttribute('aria-label')

let thread = 'ttft'
let workspace = 'inference'
let docExpanded = true
let authFinished = false
let codexOpened = false
let newCodexOpened = false
let previewOpened = false
const workspaceViews = new Map()
const docViews = new Map()

function tabButtons(tablist) {
  return Array.from(tablist.querySelectorAll('[role="tab"]'))
}

function setTabs(tablist, selected) {
  const tabs = tabButtons(tablist)
  for (const tab of tabs) {
    const active = tab.id === selected
    tab.setAttribute('aria-selected', String(active))
    tab.tabIndex = active || (!selected && tab === tabs[0]) ? 0 : -1
    byId(tab.getAttribute('aria-controls')).hidden = !active
  }
}

function showWorkspaceView(view) {
  workspaceViews.set(workspace, view)
  setTabs(workspaceTabs, view)
}

function showDocView(view) {
  docViews.set(thread, view)
  const extra = [...docMenus].find(button => button.dataset.docView === view)
  const label = byId('doc-extra-label')
  label.textContent = extra?.textContent ?? ''
  label.hidden = !extra
  docMenuToggle.setAttribute('aria-label', extra ? `${label.textContent} · ${docMenuName}` : docMenuName)
  for (const button of docMenus) {
    button.setAttribute('aria-pressed', String(button === extra))
  }
  setTabs(docTabs, extra ? null : `doc-${view}-tab`)
  for (const name of ['changes', 'codex']) {
    byId(`doc-${name}`).hidden = name !== view
  }
}

function updateNavigation() {
  const layout = windowPreview.dataset.layout
  for (const button of docLinks) {
    const selected = layout === 'document' && button.dataset.thread === thread &&
      (button.closest('.sidebar') || button.closest('.demo-index'))
    if (selected) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
  for (const button of workspaceLinks) {
    const selected = layout === 'workspace' && button.dataset.workspace === workspace &&
      (!button.dataset.view || button.dataset.view === workspaceViews.get(workspace))
    if (selected) button.setAttribute('aria-current', 'page')
    else button.removeAttribute('aria-current')
  }
}

function updateDoc() {
  const layout = windowPreview.dataset.layout
  const title = demo.querySelector(`[data-thread="${thread}"] span`)
  byId('doc-title').textContent = title.firstChild.textContent
  byId('demo-doc').hidden = layout === 'index' || (layout === 'workspace' && !docExpanded)
  byId('plan-status').hidden = thread !== 'batching'
  byId('finish-record').hidden = thread !== 'auth' || !authFinished
  demo.querySelector('[data-action="finish"]').hidden = thread !== 'auth' || authFinished
  for (const panel of demo.querySelectorAll('[data-for-thread]')) {
    panel.hidden = panel.dataset.forThread !== thread
  }
  showDocView(docViews.get(thread) ?? 'document')
}

function showLayout(layout) {
  closeMenus()
  windowPreview.dataset.layout = layout
  byId('workspace-titlebar').hidden = layout !== 'workspace'
  demo.querySelector('.terminal').hidden = layout !== 'workspace'
  byId('demo-index').hidden = layout !== 'index'
  updateDoc()
  updateNavigation()
}

function setDisclosure(button, expanded) {
  button.setAttribute('aria-expanded', String(expanded))
  byId(button.getAttribute('aria-controls')).hidden = !expanded
}

function showWorkspace(id, view = workspaceViews.get(id) ?? 'workspace-terminal-tab') {
  workspace = id
  const screen = byId(id)
  const row = demo.querySelector(`.workspaces [data-workspace="${id}"]`)
  thread = row.closest('[data-sidebar-thread]').dataset.sidebarThread
  setDisclosure(row.closest('[data-sidebar-thread]').querySelector('.disclosure'), true)
  for (const item of screens) item.hidden = item !== screen
  byId('workspace-name').textContent = id
  byId('workspace-device').textContent = screen.dataset.device
  byId('branch').textContent = screen.dataset.branch

  const remoteExample = id === 'inference'
  byId('workspace-browser-tab').hidden = !remoteExample
  byId('workspace-codex-tab').hidden = !remoteExample || !codexOpened
  byId('workspace-new-codex-tab').hidden = !remoteExample || !newCodexOpened
  byId('workspace-preview-tab').hidden = !remoteExample || !previewOpened
  byId('workspace-menu').hidden = !remoteExample
  byId('agent-menu').hidden = !remoteExample
  showWorkspaceView(view)
  showLayout('workspace')
}

function showThread(id) {
  thread = id
  showLayout('document')
}

function closeMenus() {
  for (const menu of demo.querySelectorAll('.demo-menu[open]')) menu.open = false
}

function setActivity(open) {
  byId('activity-toggle').setAttribute('aria-pressed', String(open))
  byId('demo-activity').hidden = !open
  byId('demo-threads').hidden = open
}

function bindTabs(tablist, select) {
  tablist.addEventListener('click', event => {
    const tab = event.target.closest('[role="tab"]')
    if (tab) select(tab)
  })
  tablist.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
    const tabs = tabButtons(tablist).filter(tab => !tab.hidden)
    const index = tabs.indexOf(document.activeElement)
    if (index < 0) return
    event.preventDefault()
    const offset = event.key === 'ArrowLeft' ? -1 : 1
    const next = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) :
      tabs[(index + offset + tabs.length) % tabs.length]
    select(next)
    next.focus()
  })
}

bindTabs(workspaceTabs, tab => {
  showWorkspaceView(tab.id)
  updateNavigation()
})
bindTabs(docTabs, tab => showDocView(tab.id.split('-')[1]))

let taskQueued = false
const taskStatus = byId('task-status')
byId('task-queue-toggle').addEventListener('click', event => {
  taskQueued = !taskQueued
  const button = event.currentTarget
  taskStatus.textContent = taskQueued ? taskStatus.dataset.queued : taskStatus.dataset.draft
  button.textContent = taskQueued ? button.dataset.withdraw : button.dataset.enqueue
})

for (const button of demo.querySelectorAll('button[disabled], textarea[disabled], input[disabled]')) {
  button.disabled = false
}
for (const button of demo.querySelectorAll('.disclosure')) {
  button.addEventListener('click', () => setDisclosure(button, button.getAttribute('aria-expanded') !== 'true'))
}
for (const button of docLinks) {
  button.addEventListener('click', () => {
    showThread(button.dataset.thread)
    if (button.closest('.doc-panel, .demo-index')) byId('doc-title').focus()
  })
}
for (const button of workspaceLinks) {
  button.addEventListener('click', () => showWorkspace(button.dataset.workspace, button.dataset.view))
}
for (const button of docMenus) {
  button.addEventListener('click', () => {
    showDocView(button.dataset.docView)
    closeMenus()
    docMenuToggle.focus()
  })
}
for (const button of demo.querySelectorAll('[data-open-codex]')) {
  button.addEventListener('click', () => {
    const isNew = button.dataset.openCodex === 'new'
    if (isNew) newCodexOpened = true
    else codexOpened = true
    const view = isNew ? 'workspace-new-codex-tab' : 'workspace-codex-tab'
    showWorkspace('inference', view)
    byId(view).focus()
  })
}

byId('activity-toggle').addEventListener('click', event => {
  setActivity(event.currentTarget.getAttribute('aria-pressed') !== 'true')
})
byId('doc-toggle').addEventListener('click', event => {
  docExpanded = !docExpanded
  event.currentTarget.setAttribute('aria-expanded', String(docExpanded))
  updateDoc()
})
demo.querySelector('[data-action="all-threads"]').addEventListener('click', () => {
  showLayout('index')
  byId('index-title').focus()
})
document.addEventListener('click', event => {
  for (const menu of demo.querySelectorAll('.demo-menu[open]')) {
    if (!menu.contains(event.target)) menu.open = false
  }
})
demo.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return
  const menu = event.target.closest('.demo-menu[open]')
  if (menu) {
    menu.open = false
    menu.querySelector('summary').focus()
  }
})

const filesDialog = byId('files-dialog')
const filesOpener = byId('workspace-menu').querySelector('summary')
demo.querySelector('[data-action="files"]').addEventListener('click', () => {
  closeMenus()
  filesDialog.returnValue = ''
  filesDialog.showModal()
})
filesDialog.addEventListener('close', () => {
  if (filesDialog.returnValue === 'preview') {
    previewOpened = true
    showWorkspace('inference', 'workspace-preview-tab')
    byId('workspace-preview-tab').focus()
  } else filesOpener.focus()
})

const finishDialog = byId('finish-dialog')
const finishOpener = demo.querySelector('[data-action="finish"]')
finishOpener.addEventListener('click', () => {
  finishDialog.returnValue = ''
  finishDialog.showModal()
})
finishDialog.addEventListener('close', () => {
  if (finishDialog.returnValue !== 'finish') {
    finishOpener.focus()
    return
  }
  authFinished = true
  const status = byId('auth-status')
  status.textContent = status.dataset.finished
  demo.querySelector('[data-sidebar-thread="auth"]').hidden = true
  demo.querySelector('[data-before-finish]').hidden = true
  demo.querySelector('[data-after-finish]').hidden = false
  byId('finish-note-result').textContent = byId('finish-note').value.trim() || byId('finish-note').dataset.empty
  docViews.set('auth', 'changes')
  showThread('auth')
  byId('doc-changes').focus()
})

byId('hint').hidden = false

const copy = byId('copy')
if (navigator.clipboard?.writeText) {
  copy.hidden = false
  const label = copy.querySelector('span')
  const initial = label.textContent
  let reset
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(document.querySelector('.source code').textContent)
      label.textContent = label.dataset.done
    } catch {
      label.textContent = label.dataset.failed
    }
    clearTimeout(reset)
    reset = setTimeout(() => { label.textContent = initial }, 2400)
  })
}

// Keep navigation and the demo independent of third-party script availability.
document.addEventListener('click', event => {
  const target = event.target.closest('a, [data-thread], [data-workspace]')
  if (!target || !window.umami?.track) return
  const repo = 'https://github.com/intentworks/super-thread'
  let name
  if (target.dataset.thread) name = 'demo_thread'
  else if (target.dataset.workspace) name = 'demo_workspace'
  else if (target.hasAttribute('data-star')) name = 'star_click'
  else if (target.href === repo) name = 'github_click'
  else if (target.href === repo + '/releases') name = 'download_click'
  else if (target.hreflang) name = 'language_switch'
  else if (target.href === repo + '#quick-start') name = 'quick_start_click'
  else if (target.href?.startsWith(repo + '/blob/main/docs/')) name = 'docs_click'
  if (!name) return
  const data = { language: document.documentElement.lang }
  if (target.matches('button')) data.selection = target.dataset.thread || target.dataset.workspace
  else {
    data.placement = target.closest('nav, footer')?.localName ||
      (target.closest('.hero') ? 'hero' : 'install')
    if (target.hreflang) data.selection = target.hreflang
    if (name === 'docs_click') data.selection = target.pathname.split('/').pop()
  }
  try {
    Promise.resolve(window.umami.track(name, data)).catch(() => {})
  } catch {
    // A blocked tracker must not interfere with the page.
  }
})
