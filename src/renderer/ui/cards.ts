// The small menu over a selection, and the paper card that shows a note, a
// footnote or a dictionary entry.

export type MenuItem = { label?: string; color?: string; on?: boolean; title?: string; act: () => void } | 'sep'

const menu = document.getElementById('sel-menu') as HTMLDivElement
const card = document.getElementById('card') as HTMLDivElement
let onCardClose: (() => void) | null = null

const SWATCH: Record<string, string> = { yellow: '#f6dc5c', green: '#a6d99a', pink: '#f2a2bd', blue: '#97c3ee' }

/** A menu above the rect (screen coordinates), or below it if there's no room. */
export function showMenu(around: { x: number; y: number; w: number; h: number }, items: MenuItem[]) {
  menu.replaceChildren()
  for (const it of items) {
    if (it === 'sep') {
      menu.append(Object.assign(document.createElement('span'), { className: 'sep' }))
      continue
    }
    const b = document.createElement('button')
    if (it.color) {
      b.className = `dot${it.on ? ' on' : ''}`
      b.style.background = SWATCH[it.color]
      b.title = it.title ?? it.color
    } else b.textContent = it.label ?? ''
    b.onclick = (e) => {
      e.stopPropagation()
      it.act()
    }
    menu.append(b)
  }
  menu.hidden = false
  const r = menu.getBoundingClientRect()
  const x = Math.min(innerWidth - r.width - 8, Math.max(8, around.x + around.w / 2 - r.width / 2))
  const above = around.y - r.height - 10
  menu.style.left = `${x}px`
  menu.style.top = `${above > 8 ? above : around.y + around.h + 10}px`
}

export function hideMenu() {
  menu.hidden = true
}

/** A paper card near a point; 'fill' builds its content. */
export function showCard(at: { x: number; y: number }, fill: (el: HTMLDivElement) => void, onClose?: () => void) {
  hideCard()
  card.replaceChildren()
  fill(card)
  card.hidden = false
  const r = card.getBoundingClientRect()
  card.style.left = `${Math.min(innerWidth - r.width - 12, Math.max(12, at.x - r.width / 2))}px`
  card.style.top = `${Math.min(innerHeight - r.height - 12, Math.max(12, at.y))}px`
  // slides in like a slip pulled from the book
  card.classList.add('enter')
  requestAnimationFrame(() => card.classList.remove('enter'))
  onCardClose = onClose ?? null
}

export function hideCard() {
  if (card.hidden) return
  card.hidden = true
  const close = onCardClose
  onCardClose = null
  close?.()
}

export const isOpen = () => !menu.hidden || !card.hidden
export const contains = (n: Node) => menu.contains(n) || card.contains(n)

export function closeAll() {
  hideMenu()
  hideCard()
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export function fillDefinition(el: HTMLDivElement, word: string, d: Awaited<ReturnType<typeof window.quire.define>>) {
  if (!d) {
    el.innerHTML = `<div class="label">${esc(word)}</div><p>Not in the dictionary.</p>`
    return
  }
  const byPos = new Map<string, typeof d.senses>()
  for (const s of d.senses) byPos.set(s.pos, [...(byPos.get(s.pos) ?? []), s])
  el.innerHTML =
    `<div class="label">${esc(d.word)}</div>` +
    [...byPos]
      .map(
        ([pos, senses]) =>
          `<div class="pos">${pos}</div><ol>${senses
            .map((s) => `<li>${esc(s.gloss)}${s.synonyms.length ? ` <span class="syn">— ${esc(s.synonyms.join(', '))}</span>` : ''}</li>`)
            .join('')}</ol>`,
      )
      .join('')
}
