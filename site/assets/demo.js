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
