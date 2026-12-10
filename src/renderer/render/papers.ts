import type { Paper } from './renderer'

export const PAPERS: Record<string, Paper & { label: string }> = {
  cream: { label: 'Fresh cream', color: [0.965, 0.945, 0.895], ink: [1, 1, 1], fibre: 0.25, bleed: 0, gloss: 0, age: 0 },
  paperback: { label: 'Yellowed paperback', color: [0.93, 0.87, 0.725], ink: [0.86, 0.74, 0.62], fibre: 0.55, bleed: 0.7, gloss: 0, age: 1 },
  glossy: { label: 'Glossy', color: [0.975, 0.975, 0.968], ink: [0.82, 0.87, 0.98], fibre: 0, bleed: 0, gloss: 1, age: 0 },
  recycled: { label: 'Recycled', color: [0.885, 0.875, 0.84], ink: [0.95, 0.95, 0.95], fibre: 1, bleed: 1, gloss: 0, age: 0 },
}
