// Page-curl geometry (book space: CSS px, x right, y down, z toward the viewer).
//
// The turning page ("leaf") wraps around a cylinder of radius R whose axis is
// a line through A with direction perpendicular to n (n points toward the
// lifted edge). For a leaf point X with s = dot(X - A, n):
//   s <= 0        stays flat
//   0 < s < πR    lies on the cylinder at angle θ = s/R
//   s >= πR       is folded back flat at height 2R, landing at X - (2s - πR)·n
// Choosing n = (P0 - P)/|P0 - P| and s(P0) = (|P0 - P| + πR)/2 puts the grabbed
// point P0 exactly at the finger position P. The vertex shader applies the same
// mapping; this file only solves for A, n and R.

export type Vec = { x: number; y: number }
export type Rect = { x: number; y: number; w: number; h: number }
export type Curl = { ax: number; ay: number; nx: number; ny: number; r: number }

/**
 * @param t turn progress 0..1 (0 = flat in place, 1 = fully turned); the
 *          radius peaks mid-turn and vanishes at both ends so the page lands flat.
 */
export function solveCurl(P0: Vec, P: Vec, leaf: Rect, spineX: number, rMax: number, t: number): Curl | null {
  const dx = P0.x - P.x
  const dy = P0.y - P.y
  const d = Math.hypot(dx, dy)
  if (d < 0.5) return null
  const nx = dx / d
  const ny = dy / d
  const r = Math.max(0.5, rMax * Math.pow(Math.sin(Math.PI * Math.min(1, Math.max(0, t))), 0.7))
  const s0 = (d + Math.PI * r) / 2
  let ax = P0.x - s0 * nx
  let ay = P0.y - s0 * ny
  // The spine edge is bound: neither spine corner may lie in the curled region.
  const sTop = (spineX - ax) * nx + (leaf.y - ay) * ny
  const sBot = (spineX - ax) * nx + (leaf.y + leaf.h - ay) * ny
  const over = Math.max(sTop, sBot)
  if (over > 0) {
    ax += over * nx
    ay += over * ny
  }
  return { ax, ay, nx, ny, r }
}
