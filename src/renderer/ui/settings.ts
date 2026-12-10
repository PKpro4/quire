// The small settings panel behind the gear in the corner.
import { AMBIENTS } from '../render/light'
import { PAPERS } from '../render/papers'
import type { Ambience, SoundSettings } from '../sound/sound'

const AMBIENCES: [Ambience, string][] = [['none', 'Silence'], ['rain', 'Rain'], ['fire', 'Fireplace'], ['room', 'Quiet room']]

type Hooks = {
  paper(): string
  wear(): boolean
  ambient(): string
  setPaper(id: string): void
  setWear(on: boolean): void
  setAmbient(id: string): void
  sound(): SoundSettings
  setSound(s: Partial<SoundSettings>, commit: boolean): void
}

export function initSettings(h: Hooks) {
  const gear = document.getElementById('gear') as HTMLButtonElement
  const panel = document.getElementById('settings') as HTMLDivElement
  const papers = panel.querySelector('.papers') as HTMLDivElement
  const wear = panel.querySelector('#wear') as HTMLInputElement
  const modes = panel.querySelector('.modes') as HTMLDivElement
  for (const [id, a] of Object.entries(AMBIENTS)) {
    const b = document.createElement('button')
    b.dataset.id = id
    b.textContent = a.label
    b.onclick = () => {
      h.setAmbient(id)
      refresh()
    }
    modes.append(b)
  }
  for (const [id, p] of Object.entries(PAPERS)) {
    const b = document.createElement('button')
    b.dataset.id = id
    b.innerHTML = `<span class="swatch"></span>${p.label}`
    const [r, g, bl] = p.color.map((c) => Math.round(c * 255))
    ;(b.firstChild as HTMLElement).style.background = `rgb(${r} ${g} ${bl})`
    b.onclick = () => {
      h.setPaper(id)
      refresh()
    }
    papers.append(b)
  }
  wear.onchange = () => h.setWear(wear.checked)
  // sound: paper sounds on/off and their volume; the ambience loop and its volume
  const pageSounds = panel.querySelector('#page-sounds') as HTMLInputElement
  const pageVolume = panel.querySelector('#page-volume') as HTMLInputElement
  const ambVolume = panel.querySelector('#amb-volume') as HTMLInputElement
  const ambiences = panel.querySelector('.ambience') as HTMLDivElement
  for (const [id, label] of AMBIENCES) {
    const b = document.createElement('button')
    b.dataset.id = id
    b.textContent = label
    b.onclick = () => {
      h.setSound({ ambience: id }, true)
      refresh()
    }
    ambiences.append(b)
  }
  pageSounds.onchange = () => {
    h.setSound({ pages: pageSounds.checked }, true)
    refresh()
  }
  pageVolume.oninput = () => h.setSound({ volume: Number(pageVolume.value) }, false)
  pageVolume.onchange = () => h.setSound({ volume: Number(pageVolume.value) }, true)
  ambVolume.oninput = () => h.setSound({ ambVolume: Number(ambVolume.value) }, false)
  ambVolume.onchange = () => h.setSound({ ambVolume: Number(ambVolume.value) }, true)
  const refresh = () => {
    for (const b of papers.querySelectorAll('button')) b.classList.toggle('on', b.dataset.id === h.paper())
    wear.checked = h.wear()
    for (const b of modes.querySelectorAll('button')) b.classList.toggle('on', b.dataset.id === h.ambient())
    const s = h.sound()
    pageSounds.checked = s.pages
    pageVolume.value = String(s.volume)
    pageVolume.disabled = !s.pages
    ambVolume.value = String(s.ambVolume)
    ambVolume.hidden = s.ambience === 'none'
    for (const b of ambiences.querySelectorAll('button')) b.classList.toggle('on', b.dataset.id === s.ambience)
  }
  gear.onclick = (e) => {
    e.stopPropagation()
    panel.hidden = !panel.hidden
    refresh()
  }
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target as Node) && e.target !== gear) panel.hidden = true
  })
  return { refresh }
}
