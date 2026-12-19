const threads = document.querySelectorAll('[data-thread]')
const workspaces = document.querySelectorAll('[data-workspace]')
const byId = id => document.getElementById(id)

function showWorkspace(id) {
  for (const button of workspaces) {
    const selected = button.dataset.workspace === id
    button.setAttribute('aria-pressed', String(selected))
    byId(button.dataset.workspace).hidden = !selected
  }
  byId('branch').textContent = byId(id).dataset.branch
}

function showThread(id) {
  for (const button of threads) {
    const thread = button.dataset.thread
    button.setAttribute('aria-pressed', String(thread === id))
    byId(thread).hidden = byId(thread + '-doc').hidden = thread !== id
  }
  // Each thread remembers its own terminal while the other thread is open.
  const group = byId(id)
  showWorkspace(group.dataset.last || group.querySelector('button').dataset.workspace)
}

for (const button of workspaces) {
  const id = button.dataset.workspace
  const group = button.closest('.workspaces')
  if (button.getAttribute('aria-pressed') === 'true') group.dataset.last = id
  button.disabled = false
  button.addEventListener('click', () => {
    group.dataset.last = id
    showWorkspace(id)
  })
}
for (const button of threads) {
  button.disabled = false
  button.addEventListener('click', () => showThread(button.dataset.thread))
}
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
