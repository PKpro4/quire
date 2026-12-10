// The lamp knob on the desk: drag it and the light (every shadow, highlight
// and sheen) swings with it. Its position is kept in window fractions.

export function initLamp(at: [number, number], onMove: (pos: [number, number]) => void, onDrop: (pos: [number, number]) => void) {
  const el = document.getElementById('lamp') as HTMLDivElement
  let pos = at
  const place = () => {
    // keep the whole knob on screen
    const x = Math.min(innerWidth - 18, Math.max(18, pos[0] * innerWidth))
    const y = Math.min(innerHeight - 18, Math.max(18, pos[1] * innerHeight))
    el.style.transform = `translate(${x - 15}px, ${y - 15}px)`
  }
  let drag: { id: number; dx: number; dy: number } | null = null
  el.addEventListener('pointerdown', (e) => {
    const r = el.getBoundingClientRect()
    drag = { id: e.pointerId, dx: e.clientX - (r.x + r.width / 2), dy: e.clientY - (r.y + r.height / 2) }
    el.classList.add('held')
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // synthetic pointers (self-test)
    }
    e.stopPropagation()
  })
  el.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return
    pos = [Math.min(1, Math.max(0, (e.clientX - drag.dx) / innerWidth)), Math.min(1, Math.max(0, (e.clientY - drag.dy) / innerHeight))]
    place()
    onMove(pos)
  })
  const end = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return
    drag = null
    el.classList.remove('held')
    onDrop(pos)
  }
  el.addEventListener('pointerup', end)
  el.addEventListener('pointercancel', end)
  addEventListener('resize', place)
  place()
  return {
    el,
    place(p: [number, number]) {
      pos = p
      place()
    },
    /** the knob's glow follows the ambient light */
    glow(color: string) {
      el.style.setProperty('--glow', color)
    },
  }
}
