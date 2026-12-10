import type { Curl, Rect, Vec } from '../turn/curl'
import type { LightState } from './light'
import { deskFS, deskVS, leafFS, leafVS, pageFS, pageVS, ribbonFS, ribbonVS, slipFS } from './shaders'

export type PageImage = { width: number; height: number; data: Uint8Array } | HTMLCanvasElement

export type Leaf = {
  rect: Rect
  front: WebGLTexture | null
  back: WebGLTexture | null
  backBlank: boolean
  curl: Curl | null
  grime: [number, number] // front, back
  ear: [boolean, boolean, boolean] // corner folded: at all, flap on the front, flap on the back
}

export type Scene = {
  spineX: number
  book: Rect // area covered by the book, for the drop shadow
  pages: { rect: Rect; tex: WebGLTexture | null; grime: number; cut: boolean; flap: boolean }[]
  leaves: Leaf[] // the first one casts the shadow
  /** [left, right]: the top page's rect, stack depth (px), page index of the
   *  sheet below the top page and index step per sheet */
  stacks: { rect: Rect; depth: number; first: number; step: number }[]
  sheetPx: number
  count: number
  fold: number // dog-ear size, px
  crease: number // 0..1
  ribbon: { pts: Vec[]; width: number } | null
  /** note slips: strips from a (under the page) to b (outside it) */
  slips: { a: Vec; b: Vec; width: number }[]
  light: LightState
  tilt: Vec // parallax shear
}

export type Paper = { color: number[]; ink: number[]; fibre: number; bleed: number; gloss: number; age: number }

type Program = { prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }


/** Extent, along the curl axis (measured from the axis point), of the part of
 *  the leaf that is lifted (s >= 0): the shadow fades out beyond it. */
function liftedRange(c: Curl, r: Rect): [number, number] {
  const ax = -c.ny
  const ay = c.nx
  const alphas: number[] = []
  for (const [x, y] of [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]])
    if ((x - c.ax) * c.nx + (y - c.ay) * c.ny >= 0) alphas.push((x - c.ax) * ax + (y - c.ay) * ay)
  // where the axis line itself crosses the leaf
  let t0 = -Infinity
  let t1 = Infinity
  for (const [o, d, lo, hi] of [[c.ax, ax, r.x, r.x + r.w], [c.ay, ay, r.y, r.y + r.h]]) {
    if (Math.abs(d) < 1e-9) {
      if (o < lo || o > hi) t0 = Infinity
      continue
    }
    const a = (lo - o) / d
    const b = (hi - o) / d
    t0 = Math.max(t0, Math.min(a, b))
    t1 = Math.min(t1, Math.max(a, b))
  }
  if (t0 <= t1) alphas.push(t0, t1)
  return alphas.length ? [Math.min(...alphas), Math.max(...alphas)] : [1, -1]
}

export class Renderer {
  readonly gl: WebGL2RenderingContext
  readonly gpu: string
  private desk: Program
  private page: Program
  private leaf: Program
  private ribbon: Program
  private slip: Program
  private quad: WebGLVertexArrayObject
  private pageMesh: { vao: WebGLVertexArrayObject; count: number }
  private leafMesh: { vao: WebGLVertexArrayObject; count: number }
  private white: WebGLTexture
  private noise: WebGLTexture
  private info: WebGLTexture
  private aniso: number
  private size = { w: 1, h: 1, dpr: 1 }
  private paper: Paper = { color: [0.965, 0.945, 0.895], ink: [1, 1, 1], fibre: 0.25, bleed: 0, gloss: 0, age: 0 }
  private ribbonBuf: { vao: WebGLVertexArrayObject; buf: WebGLBuffer }
  /** Grey lines standing in for text on pages that flip by too fast to load. */
  readonly greeked: WebGLTexture

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, preserveDrawingBuffer: false })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    const dbg = gl.getExtension('WEBGL_debug_renderer_info')
    this.gpu = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'unknown GPU'
    const af = gl.getExtension('EXT_texture_filter_anisotropic')
    this.aniso = af ? Math.min(4, gl.getParameter(af.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 0
    this.desk = this.program(deskVS, deskFS)
    this.page = this.program(pageVS, pageFS)
    this.leaf = this.program(leafVS, leafFS)
    this.ribbon = this.program(ribbonVS, ribbonFS)
    this.slip = this.program(ribbonVS, slipFS)
    this.quad = this.fullscreenQuad()
    this.pageMesh = this.grid(48, 1)
    this.leafMesh = this.grid(96, 96)
    this.white = this.createTexture({ width: 1, height: 1, data: new Uint8Array([255, 255, 255, 255]) })
    this.noise = this.noiseTexture()
    this.info = this.createTexture({ width: 1, height: 1, data: new Uint8Array(4) }, false)
    this.greeked = this.createTexture(greekedPage())
    this.ribbonBuf = this.ribbonVao()
    this.warmUp()
  }

  /** Draw everything once so shader compilation doesn't stall the first turn. */
  private warmUp() {
    const r = { x: 0, y: 0, w: 1, h: 1 }
    const leaf: Leaf = { rect: r, front: null, back: null, backBlank: false, curl: { ax: 0, ay: 0, nx: 1, ny: 0, r: 1 }, grime: [0, 0], ear: [false, false, false] }
    this.draw({
      spineX: 0,
      book: r,
      pages: [{ rect: r, tex: null, grime: 0, cut: false, flap: false }],
      leaves: [leaf],
      stacks: [],
      sheetPx: 1,
      count: 1,
      fold: 1,
      crease: 0,
      ribbon: { pts: [{ x: 0, y: 0 }, { x: 0, y: 1 }], width: 1 },
      slips: [],
      light: { dir: [0, 0, 1], color: [1, 1, 1], lamp: [0, 0, 1], pool: 0.5, shadow: 1, soft: 1 },
      tilt: { x: 0, y: 0 },
    })
    this.gl.finish()
  }

  resize(deviceW: number, deviceH: number, dpr: number) {
    this.canvas.width = deviceW
    this.canvas.height = deviceH
    this.size = { w: deviceW / dpr, h: deviceH / dpr, dpr }
  }

  setPaper(p: Paper) {
    this.paper = p
  }

  /** Per-page data for the stacks: 4 bytes per page (r grime, g dog-ear), 2048 pages a row. */
  setPageInfo(data: Uint8Array) {
    const gl = this.gl
    const w = 2048
    const h = Math.max(1, Math.ceil(data.length / 4 / w))
    const full = new Uint8Array(w * h * 4)
    full.set(data)
    gl.bindTexture(gl.TEXTURE_2D, this.info)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, full)
  }

  createTexture(img: PageImage, smooth = true): WebGLTexture {
    const gl = this.gl
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    if (img instanceof HTMLCanvasElement) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img)
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.width, img.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, img.data)
    if (smooth) gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    if (this.aniso) gl.texParameterf(gl.TEXTURE_2D, 0x84fe /* TEXTURE_MAX_ANISOTROPY_EXT */, this.aniso)
    return tex
  }

  /** Tiling random values; bilinear sampling turns them into value noise
   *  (much cheaper on Intel GPUs than hashing in the shader). */
  private noiseTexture() {
    const gl = this.gl
    const data = new Uint8Array(256 * 256)
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 256
    const tex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, 256, 256, 0, gl.RED, gl.UNSIGNED_BYTE, data)
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT)
    return tex
  }

  deleteTexture(tex: WebGLTexture) {
    this.gl.deleteTexture(tex)
  }

  draw(scene: Scene) {
    const gl = this.gl
    const { w, h, dpr } = this.size
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.disable(gl.CULL_FACE)

    const pageW = scene.leaves[0]?.rect.w ?? scene.pages[0]?.rect.w ?? 600
    const pp = this.paper
    const lt = scene.light
    // squared distance from the lamp to the book's centre: there, the light pool is 1
    const bc = { x: scene.book.x + scene.book.w / 2, y: scene.book.y + scene.book.h / 2 }
    const lampRef = lt.lamp[2] ** 2 + (bc.x - lt.lamp[0]) ** 2 + (bc.y - lt.lamp[1]) ** 2
    /** Uniforms every program shares; 'leaf' is the curled leaf it deforms by or
     *  takes shadows from. */
    const shared = (p: Program, leaf: Leaf | undefined) => {
      gl.useProgram(p.prog)
      gl.uniform4f(p.u.uView, w / 2, h / 2, w / 2, h / 2)
      gl.uniform1f(p.u.uCamD, Math.max(w, h) * 2.2)
      gl.uniform1f(p.u.uSpineX, scene.spineX)
      gl.uniform2f(p.u.uGutter, pageW * 0.12, pageW * 0.018)
      gl.uniform3fv(p.u.uLight, lt.dir)
      gl.uniform3fv(p.u.uLightColor, lt.color)
      gl.uniform3fv(p.u.uLamp, lt.lamp)
      gl.uniform1f(p.u.uLampRef, lampRef)
      gl.uniform1f(p.u.uPool, lt.pool)
      gl.uniform1f(p.u.uShadowK, lt.shadow)
      gl.uniform1f(p.u.uSoft, lt.soft)
      gl.uniform2f(p.u.uTilt, scene.tilt.x, scene.tilt.y)
      gl.uniform1i(p.u.uNoise, 2)
      gl.uniform3fv(p.u.uPaper, pp.color)
      gl.uniform3fv(p.u.uInk, pp.ink)
      gl.uniform1f(p.u.uFibre, pp.fibre)
      gl.uniform1f(p.u.uBleed, pp.bleed)
      gl.uniform1f(p.u.uGloss, pp.gloss)
      gl.uniform1f(p.u.uAge, pp.age)
      gl.uniform1f(p.u.uFold, scene.fold)
      gl.uniform1f(p.u.uCrease, scene.crease)
      const curl = leaf?.curl ?? null
      gl.uniform1f(p.u.uCurlOn, curl ? 1 : 0)
      if (leaf) {
        const r = leaf.rect
        gl.uniform4f(p.u.uLeaf, r.x, r.y, r.w, r.h)
      }
      if (curl && leaf) {
        const range = liftedRange(curl, leaf.rect)
        gl.uniform2f(p.u.uAxis, curl.ax, curl.ay)
        gl.uniform2f(p.u.uN, curl.nx, curl.ny)
        gl.uniform1f(p.u.uR, curl.r)
        gl.uniform2f(p.u.uAxisRange, range[0], range[1])
      }
    }
    const caster = scene.leaves[0]

    // Front to back so hidden pixels are never shaded: leaves first, then the
    // ribbon (depth 0.98), the flat pages (0.99), then the desk (0.9999).
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.activeTexture(gl.TEXTURE2)
    gl.bindTexture(gl.TEXTURE_2D, this.noise)

    // Turning leaves, depth-tested against themselves where the flap folds over.
    gl.depthFunc(gl.LEQUAL)
    gl.bindVertexArray(this.leafMesh.vao)
    for (const leaf of scene.leaves) {
      const u = this.leaf.u
      shared(this.leaf, leaf)
      gl.uniform1i(u.uFront, 0)
      gl.uniform1i(u.uBack, 1)
      gl.uniform1f(u.uBackBlank, leaf.backBlank ? 1 : 0)
      gl.uniform1f(u.uOuter, leaf.rect.x + leaf.rect.w / 2 > scene.spineX ? 1 : 0)
      gl.uniform2f(u.uGrimeFB, leaf.grime[0], leaf.grime[1])
      gl.uniform3f(u.uEar, +leaf.ear[0], +leaf.ear[1], +leaf.ear[2])
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, leaf.front ?? this.white)
      gl.activeTexture(gl.TEXTURE1)
      gl.bindTexture(gl.TEXTURE_2D, leaf.back ?? this.white)
      gl.drawElements(gl.TRIANGLES, this.leafMesh.count, gl.UNSIGNED_SHORT, 0)
    }

    gl.depthFunc(gl.LESS)
    const ribbonLen = scene.ribbon ? this.uploadRibbon(scene.ribbon) : 0
    const drawRibbon = (shadow: boolean) => {
      const u = this.ribbon.u
      shared(this.ribbon, caster)
      gl.uniform1f(u.uShadow, shadow ? 1 : 0)
      gl.uniform1f(u.uDepth, shadow ? 0.985 : 0.98)
      // the ribbon lies ~3 px above the page
      gl.uniform2f(u.uOffset, shadow ? (-lt.dir[0] / lt.dir[2]) * 3 : 0, shadow ? (-lt.dir[1] / lt.dir[2]) * 3 : 0)
      gl.uniform1f(u.uLength, ribbonLen)
      gl.uniform1f(u.uWidth, scene.ribbon!.width)
      gl.bindVertexArray(this.ribbonBuf.vao)
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, scene.ribbon!.pts.length * 2)
    }
    if (scene.ribbon) drawRibbon(false)

    // Pages lying flat
    shared(this.page, caster)
    gl.bindVertexArray(this.pageMesh.vao)
    gl.activeTexture(gl.TEXTURE0)
    gl.uniform1i(this.page.u.uTex, 0)
    for (const p of scene.pages) {
      const u = this.page.u
      gl.uniform4f(u.uRect, p.rect.x, p.rect.y, p.rect.w, p.rect.h)
      gl.uniform1f(u.uGrime, p.grime)
      gl.uniform1f(u.uCut, p.cut ? 1 : 0)
      gl.uniform1f(u.uFlap, p.flap ? 1 : 0)
      gl.bindTexture(gl.TEXTURE_2D, p.tex ?? this.white)
      gl.drawElements(gl.TRIANGLES, this.pageMesh.count, gl.UNSIGNED_SHORT, 0)
    }

    // Note slips lie under the top page: only the part past its edge shows.
    const drawSlips = (shadow: boolean) => {
      const u = this.slip.u
      shared(this.slip, caster)
      gl.uniform1f(u.uShadow, shadow ? 1 : 0)
      gl.uniform1f(u.uDepth, shadow ? 0.9995 : 0.995)
      gl.uniform2f(u.uOffset, shadow ? (-lt.dir[0] / lt.dir[2]) * 2 : 0, shadow ? (-lt.dir[1] / lt.dir[2]) * 2 : 0)
      gl.bindVertexArray(this.ribbonBuf.vao)
      for (const s of scene.slips) {
        gl.uniform1f(u.uLength, this.uploadRibbon({ pts: [s.a, s.b], width: s.width }))
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
      }
    }
    if (scene.slips.length) drawSlips(false)

    // Desk, page stacks and the book's drop shadow, only where nothing else was drawn
    shared(this.desk, caster)
    const u = this.desk.u
    const b = scene.book
    gl.uniform4f(u.uBook, b.x, b.y, b.w, b.h)
    gl.uniform1f(u.uDpr, dpr)
    const st = scene.stacks
    const none = { rect: { x: 0, y: 0, w: 0, h: 0 }, depth: 0, first: 0, step: 0 }
    const [sl, sr] = [st[0] ?? none, st[1] ?? none]
    gl.uniform4fv(u['uStackRect[0]'], [sl.rect.x, sl.rect.y, sl.rect.w, sl.rect.h, sr.rect.x, sr.rect.y, sr.rect.w, sr.rect.h])
    gl.uniform2f(u.uStackT, sl.depth, sr.depth)
    gl.uniform2f(u.uStackFirst, sl.first, sr.first)
    gl.uniform2f(u.uStackStep, sl.step, sr.step)
    gl.uniform1f(u.uSheetPx, scene.sheetPx)
    gl.uniform1f(u.uCount, scene.count)
    gl.activeTexture(gl.TEXTURE3)
    gl.bindTexture(gl.TEXTURE_2D, this.info)
    gl.uniform1i(u.uInfo, 3)
    gl.bindVertexArray(this.quad)
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)

    // The ribbon's shadow multiplies whatever lies under it.
    if (scene.ribbon || scene.slips.length) {
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.DST_COLOR, gl.ZERO)
      gl.depthMask(false)
      if (scene.slips.length) drawSlips(true)
      if (scene.ribbon) drawRibbon(true)
      gl.depthMask(true)
      gl.disable(gl.BLEND)
    }
    gl.bindVertexArray(null)
  }

  /** Builds the ribbon strip (and its shadow offset) from the chain; returns its length. */
  private uploadRibbon(r: { pts: Vec[]; width: number }) {
    const gl = this.gl
    const { pts, width } = r
    const data = new Float32Array(pts.length * 2 * 4)
    let along = 0
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)]
      const b = pts[Math.min(pts.length - 1, i + 1)]
      if (i > 0) along += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
      const l = Math.hypot(b.x - a.x, b.y - a.y) || 1
      const nx = (-(b.y - a.y) / l) * width * 0.5
      const ny = ((b.x - a.x) / l) * width * 0.5
      data.set([pts[i].x + nx, pts[i].y + ny, 0, along, pts[i].x - nx, pts[i].y - ny, 1, along], i * 8)
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribbonBuf.buf)
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW)
    return along
  }

  private ribbonVao() {
    const gl = this.gl
    const vao = gl.createVertexArray()
    const buf = gl.createBuffer()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8)
    gl.bindVertexArray(null)
    return { vao, buf }
  }

  private program(vs: string, fs: string): Program {
    const gl = this.gl
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader error')
      return s
    }
    const prog = gl.createProgram()
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs))
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs))
    gl.bindAttribLocation(prog, 0, 'aUV')
    gl.bindAttribLocation(prog, 0, 'aPos')
    gl.bindAttribLocation(prog, 1, 'aAttr')
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link error')
    const u: Program['u'] = {}
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(prog, i)!.name
      u[name] = gl.getUniformLocation(prog, name)
    }
    return { prog, u: new Proxy(u, { get: (t, k: string) => t[k] ?? null }) }
  }

  private fullscreenQuad() {
    const gl = this.gl
    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    return vao
  }

  private grid(cols: number, rows: number) {
    const gl = this.gl
    const uv: number[] = []
    for (let j = 0; j <= rows; j++) for (let i = 0; i <= cols; i++) uv.push(i / cols, j / rows)
    const idx: number[] = []
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const a = j * (cols + 1) + i
        const b = a + cols + 1
        idx.push(a, b, a + 1, a + 1, b, b + 1)
      }
    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(uv), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(idx), gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    return { vao, count: idx.length }
  }
}

/** A page of grey 'text' lines, for leaves that flip by too fast to load. */
function greekedPage(): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = 340
  c.height = 500
  const g = c.getContext('2d')!
  g.fillStyle = '#fff'
  g.fillRect(0, 0, c.width, c.height)
  g.fillStyle = '#c9c4bc'
  let seed = 7
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
  for (let y = 40; y < 455; y += 13) {
    const last = rnd() < 0.12
    const w = last ? 60 + rnd() * 150 : 282
    for (let x = 29; x < 29 + w; ) {
      const word = 12 + rnd() * 34
      g.fillRect(x, y, Math.min(word, 29 + w - x), 5)
      x += word + 5
    }
    if (last) y += 6
  }
  return c
}
