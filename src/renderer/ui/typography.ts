// The typography panel behind the "Aa" button: font, size, leading, margins.
// Every change re-typesets the open book at once, so the book is the preview.
import type { Typography } from '../../preload/index'

export const DEFAULT_TYPE: Typography = { font: 'Alegreya', size: 1, leading: 1.45, margins: 1 }

const FONTS: [string, string][] = [
  ['', "Book's own"],
  ['Alegreya', 'Alegreya'],
  ['Libre Baskerville', 'Baskerville'],
  ['Lora', 'Lora'],
  ['Source Serif 4', 'Source Serif'],
  ['Noto Serif', 'Noto Serif'],
]

const SLIDERS: { key: 'size' | 'leading' | 'margins'; label: string; min: number; max: number; step: number; show: (v: number) => string }[] = [
  { key: 'size', label: 'Size', min: 0.8, max: 1.5, step: 0.05, show: (v) => `${Math.round(v * 100)} %` },
  { key: 'leading', label: 'Leading', min: 1.2, max: 1.9, step: 0.05, show: (v) => v.toFixed(2) },
  { key: 'margins', label: 'Margins', min: 0.6, max: 1.8, step: 0.1, show: (v) => `${Math.round(v * 100)} %` },
]

/** onChange fires on every change (live), onCommit when a choice is final (to save). */
export function initTypography(get: () => Typography, onChange: (t: Typography) => void, onCommit: (t: Typography) => void) {
  const button = document.getElementById('type-button') as HTMLButtonElement
  const panel = document.getElementById('type-panel') as HTMLDivElement
  const fonts = panel.querySelector('.fonts') as HTMLDivElement
  for (const [family, label] of FONTS) {
    const b = document.createElement('button')
    b.dataset.font = family
    b.textContent = label
    if (family) b.style.fontFamily = `"${family}", serif`
    b.onclick = () => {
      const t = { ...get(), font: family }
      onChange(t)
      onCommit(t)
      refresh()
    }
    fonts.append(b)
  }
  const inputs = SLIDERS.map((s) => {
    const row = document.createElement('label')
    row.className = 'slider'
    row.innerHTML = `<span>${s.label}</span><input type="range" min="${s.min}" max="${s.max}" step="${s.step}"><output></output>`
    panel.append(row)
    const input = row.querySelector('input')!
    const out = row.querySelector('output')!
    input.dataset.key = s.key
    input.oninput = () => {
      out.textContent = s.show(Number(input.value))
      onChange({ ...get(), [s.key]: Number(input.value) })
    }
    input.onchange = () => onCommit(get())
    return { input, out, s }
  })
  const reset = document.createElement('button')
  reset.className = 'reset'
  reset.textContent = 'Reset'
  reset.onclick = () => {
    onChange({ ...DEFAULT_TYPE })
    onCommit({ ...DEFAULT_TYPE })
    refresh()
  }
  panel.append(reset)

  const refresh = () => {
    const t = get()
    for (const b of fonts.querySelectorAll('button')) b.classList.toggle('on', b.dataset.font === t.font)
    for (const { input, out, s } of inputs) {
      input.value = String(t[s.key])
      out.textContent = s.show(t[s.key])
    }
  }
  button.onclick = (e) => {
    e.stopPropagation()
    panel.hidden = !panel.hidden
    refresh()
  }
  document.addEventListener('pointerdown', (e) => {
    if (!panel.hidden && !panel.contains(e.target as Node) && e.target !== button && !button.contains(e.target as Node)) panel.hidden = true
  })
  return { refresh, panel }
}
