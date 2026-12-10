// Draws the bookcase: walnut boards, a back panel, and books as boxes with a
// spine, covers and page edges. One lamp (the reading room's) lights it and
// casts shadows (a depth map from the lamp's direction, sampled with PCF).
// Same projection as the book: z = 0 maps 1:1 onto the canvas, mild perspective.
import { GILT } from './art'
import type { Box } from './layout'

export type Light = { dir: number[]; color: number[]; pool: number; lamp: [number, number]; shadow: number; flicker: number }
export type Item = {
  model: Float32Array // unit cube -> world
  rot: Float32Array // mat3: normals
  size: [number, number, number]
  kind: 0 | 1 | 2 | 3 // wood along x, wood along y, back panel, book
  cloth?: number[]
  spine?: WebGLTexture | null
  cover?: WebGLTexture | null
  seed?: number
}
export type Frame = { pan: number; tilt: { x: number; y: number }; light: Light; items: Item[]; depth: number }

// ---------------------------------------------------------------- matrices

export function modelOf(pos: number[], size: number[], yaw: number, pitch: number) {
  const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)]
  // R = Rx(pitch) * Ry(yaw): turn about y, then lean about x
  const ry = (v: number[]) => [v[0] * cy + v[2] * sy, v[1], -v[0] * sy + v[2] * cy]
  const rx = (v: number[]) => [v[0], v[1] * cp - v[2] * sp, v[1] * sp + v[2] * cp]
  const col = (v: number[]) => rx(ry(v))
  const c0 = col([1, 0, 0])
  const c1 = col([0, 1, 0])
  const c2 = col([0, 0, 1])
  const rot = new Float32Array([...c0, ...c1, ...c2])
  const model = new Float32Array([
    ...c0.map((v) => v * size[0]), 0,
    ...c1.map((v) => v * size[1]), 0,
    ...c2.map((v) => v * size[2]), 0,
    pos[0], pos[1], pos[2], 1,
  ])
  return { model, rot }
}

export const boxModel = (b: Box) => modelOf([b.x, b.y, b.z], [b.w, b.h, b.d], 0, 0)

// ---------------------------------------------------------------- shaders

const project = /* glsl */ `
uniform vec4 uView;   // canvas centre and half size (CSS px)
uniform float uPan;   // world x at the canvas's left edge
uniform float uCamD;
uniform vec2 uTilt;
vec4 project(vec3 p) {
  p.x -= uPan;
  p.xy += p.z * uTilt;
  float w = 1.0 - p.z / uCamD;
  return vec4((p.x - uView.x) / uView.z, -(p.y - uView.y) / uView.w, -p.z / (2.0 * uCamD), w);
}`

const VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in float aFace;
uniform mat4 uModel;
uniform mat3 uRot;
uniform mat4 uShadowMat;
${project}
out vec3 vWorld;
out vec3 vNormal;
out vec3 vUnit;
flat out int vFace;
out vec4 vShadow;
void main() {
  vec4 w = uModel * vec4(aPos, 1.0);
  vWorld = w.xyz;
  vNormal = uRot * aNormal;
  vUnit = aPos;
  vFace = int(aFace);
  vShadow = uShadowMat * w;
  gl_Position = project(w.xyz);
}`

const FS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DShadow;
in vec3 vWorld;
in vec3 vNormal;
in vec3 vUnit;
flat in int vFace;
in vec4 vShadow;
uniform int uKind;
uniform vec3 uSize;
uniform vec3 uCloth;
uniform float uSeed;
uniform sampler2D uSpine;
uniform sampler2D uCover;
uniform float uHasSpine;
uniform float uHasCover;
uniform sampler2D uNoise;
uniform sampler2DShadow uShadowMap;
uniform vec3 uL;          // toward the light
uniform vec3 uLightColor;
uniform vec3 uLamp;       // lamp point on screen (x, y) and the pool strength
uniform float uShadowK;
uniform float uDepth;     // shelf depth
uniform vec3 uEye;        // camera position (world)
uniform vec2 uViewSize;
uniform float uPanX;
out vec4 outColor;

float n2(vec2 p) { return texture(uNoise, p / 256.0).r; }

vec3 walnut(vec2 p) {
  // long grain: stretched noise bent by a slower noise, cut into rings
  float bend = n2(p * vec2(0.004, 0.02)) * 9.0;
  float g = n2(vec2(p.x * 0.012, p.y * 0.55 + bend));
  float rings = fract(g * 5.0 + bend * 0.3);
  float fine = n2(p * vec2(0.08, 2.4));
  vec3 dark = vec3(0.13, 0.075, 0.042);
  vec3 light = vec3(0.30, 0.18, 0.10);
  return mix(dark, light, 0.55 * smoothstep(0.1, 0.9, rings) + 0.3 * g) * (0.9 + 0.2 * fine);
}

float shadow() {
  vec3 s = vShadow.xyz / vShadow.w * 0.5 + 0.5;
  if (any(lessThan(s.xy, vec2(0.0))) || any(greaterThan(s.xy, vec2(1.0)))) return 1.0;
  vec2 texel = 1.0 / vec2(textureSize(uShadowMap, 0));
  float bias = 0.0015;
  float sum = 0.0;
  for (int i = -1; i <= 1; i++)
    for (int j = -1; j <= 1; j++)
      sum += texture(uShadowMap, vec3(s.xy + vec2(i, j) * texel * 1.5, s.z - bias));
  return sum / 9.0;
}

void main() {
  vec3 n = normalize(vNormal);
  vec3 base;
  float gilt = 0.0;
  float gloss = 0.0;
  vec3 local = vUnit * uSize; // px from the box centre, in the box's own axes
  float ao = 1.0;
  if (uKind == 0 || uKind == 1) {
    vec2 p = uKind == 0 ? vec2(vWorld.x, vWorld.y + vWorld.z * 0.7) : vec2(vWorld.y, vWorld.x * 3.0 + vWorld.z * 0.7);
    base = walnut(p);
    gloss = 0.25;
  } else if (uKind == 2) {
    // the back panel: vertical boards, darker, a seam every so often
    base = walnut(vec2(vWorld.y, vWorld.x * 2.0)) * 0.8;
    float seam = abs(fract(vWorld.x / 160.0) - 0.5) * 160.0;
    base *= 0.75 + 0.25 * smoothstep(0.0, 1.5, 80.0 - seam);
  } else {
    // a book: T x H x W = local x, y, z
    float weave = 0.94 + 0.08 * n2(local.xy * 2.0 + uSeed * 97.0) + 0.04 * n2(local.yz * 3.1);
    vec3 cloth = uCloth * weave;
    vec3 paper = vec3(0.90, 0.86, 0.77) * (0.97 + 0.05 * uSeed);
    float board = 1.6; // cover board thickness, px
    if (vFace == 0) { // spine
      vec4 t = uHasSpine > 0.5 ? texture(uSpine, vUnit.xy + 0.5) : vec4(uCloth, 1.0);
      base = t.rgb * weave;
      gilt = clamp((1.0 - t.a) / (1.0 - ${GILT.toFixed(2)}), 0.0, 1.0);
    } else if (vFace == 2) { // front cover
      vec4 t = uHasCover > 0.5 ? texture(uCover, vec2(0.5 - vUnit.z, vUnit.y + 0.5)) : vec4(uCloth, 1.0);
      base = t.rgb * (uHasCover > 0.5 ? 1.0 : weave);
      gilt = clamp((1.0 - t.a) / (1.0 - ${GILT.toFixed(2)}), 0.0, 1.0);
      gloss = 0.35;
    } else if (vFace == 3) { // back cover
      base = cloth;
    } else {
      // page edges: fore-edge (-z) or head and tail (top, bottom), framed by the boards
      bool edge = abs(local.x) > uSize.x * 0.5 - board || (vFace != 1 && local.z > uSize.z * 0.5 - board * 2.0);
      float leaves = 0.93 + 0.07 * n2(vec2(local.x * 7.0, vFace == 1 ? local.y * 0.02 : local.z * 0.02));
      base = edge ? cloth * 0.8 : paper * leaves;
      if (vFace == 1) ao *= 0.8;
    }
    // sitting on the shelf: darker at the foot
    ao *= 0.75 + 0.25 * smoothstep(0.0, 16.0, uSize.y * 0.5 - local.y);
  }
  // deep in the shelf less light reaches
  ao *= 0.62 + 0.38 * smoothstep(-uDepth, 0.0, vWorld.z);

  vec3 V = normalize(uEye - vWorld);
  vec3 H = normalize(uL + V);
  float diff = max(dot(n, uL), 0.0);
  float sh = mix(1.0, shadow(), uShadowK);
  // the lamp's pool of light on the screen
  vec2 sp = vec2(vWorld.x - uPanX, vWorld.y) / uViewSize;
  float pool = 1.0 + uLamp.z * (0.45 - length(sp - uLamp.xy) * 0.8);
  float spec = gilt * pow(max(dot(n, H), 0.0), 40.0) * 2.2 + gloss * pow(max(dot(n, H), 0.0), 60.0) * 0.35;
  vec3 giltCol = vec3(1.0, 0.82, 0.48);
  vec3 col = base * (0.42 * ao + 0.8 * diff * sh) * pool;
  col += (gilt > 0.0 ? giltCol : vec3(1.0)) * spec * sh * diff * pool;
  outColor = vec4(col * uLightColor, 1.0);
}`

const SHADOW_VS = /* glsl */ `#version 300 es
layout(location = 0) in vec3 aPos;
uniform mat4 uModel;
uniform mat4 uShadowMat;
void main() { gl_Position = uShadowMat * (uModel * vec4(aPos, 1.0)); }`
const SHADOW_FS = /* glsl */ `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(1.0); }`

// ---------------------------------------------------------------- renderer

type Program = { prog: WebGLProgram; u: Record<string, WebGLUniformLocation | null> }
const SHADOW_SIZE = 2048

export class ShelfGL {
  readonly gl: WebGL2RenderingContext
  private main: Program
  private depthProg: Program
  private vao: WebGLVertexArrayObject
  private noise: WebGLTexture
  private shadowTex: WebGLTexture
  private shadowFbo: WebGLFramebuffer
  private size = { w: 1, h: 1, dpr: 1 }

  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' })
    if (!gl) throw new Error('WebGL2 is not available')
    this.gl = gl
    this.main = this.program(VS, FS)
    this.depthProg = this.program(SHADOW_VS, SHADOW_FS)
    this.vao = this.cube()
    this.noise = this.noiseTexture()
    // the lamp's depth map
    this.shadowTex = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, SHADOW_SIZE, SHADOW_SIZE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.shadowFbo = gl.createFramebuffer()!
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0)
    gl.drawBuffers([gl.NONE])
    gl.readBuffer(gl.NONE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
  }

  resize(cssW: number, cssH: number, dpr: number) {
    this.size = { w: cssW, h: cssH, dpr }
    this.canvas.width = Math.round(cssW * dpr)
    this.canvas.height = Math.round(cssH * dpr)
  }

  texture(c: HTMLCanvasElement): WebGLTexture {
    const gl = this.gl
    const t = gl.createTexture()!
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c)
    gl.generateMipmap(gl.TEXTURE_2D)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    return t
  }
  deleteTexture(t: WebGLTexture) {
    this.gl.deleteTexture(t)
  }

  /** Light-space matrix: orthographic along the light, fitted to the visible part of the case. */
  private shadowMatrix(f: Frame) {
    const L = f.light.dir
    // basis: r and u across the light, L along it
    const up = Math.abs(L[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]
    const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    const norm = (a: number[]) => {
      const l = Math.hypot(...a)
      return a.map((v) => v / l)
    }
    const r = norm(cross(up, L))
    const u = cross(L, r)
    const { w, h } = this.size
    const lo = [Infinity, Infinity, Infinity]
    const hi = [-Infinity, -Infinity, -Infinity]
    for (const x of [f.pan - w * 0.2, f.pan + w * 1.2])
      for (const y of [-20, h + 20])
        for (const z of [-f.depth - 10, h * 0.6]) {
          const p = [x, y, z]
          const q = [r, u, L].map((a) => a[0] * p[0] + a[1] * p[1] + a[2] * p[2])
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k], q[k])
            hi[k] = Math.max(hi[k], q[k])
          }
        }
    const s = [0, 1, 2].map((k) => 2 / (hi[k] - lo[k]))
    const o = [0, 1, 2].map((k) => -(hi[k] + lo[k]) / (hi[k] - lo[k]))
    // depth: nearer the light = smaller, so flip the L axis
    return new Float32Array([
      r[0] * s[0], u[0] * s[1], -L[0] * s[2], 0,
      r[1] * s[0], u[1] * s[1], -L[1] * s[2], 0,
      r[2] * s[0], u[2] * s[1], -L[2] * s[2], 0,
      o[0], o[1], -o[2], 1,
    ])
  }

  draw(f: Frame) {
    const gl = this.gl
    const { w, h } = this.size
    const shadowMat = this.shadowMatrix(f)
    gl.enable(gl.DEPTH_TEST)
    gl.depthFunc(gl.LEQUAL)
    gl.enable(gl.CULL_FACE)
    gl.cullFace(gl.BACK)
    gl.bindVertexArray(this.vao)

    // 1. depth from the lamp
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo)
    gl.viewport(0, 0, SHADOW_SIZE, SHADOW_SIZE)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.disable(gl.CULL_FACE) // thin boxes: both faces, or light leaks at grazing angles
    const d = this.depthProg
    gl.useProgram(d.prog)
    gl.uniformMatrix4fv(d.u.uShadowMat, false, shadowMat)
    for (const it of f.items) {
      if (it.kind === 2) continue // the back panel only receives
      gl.uniformMatrix4fv(d.u.uModel, false, it.model)
      gl.drawArrays(gl.TRIANGLES, 0, 36)
    }
    gl.enable(gl.CULL_FACE)

    // 2. the scene
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0.07, 0.05, 0.04, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    const p = this.main
    const U = p.u
    gl.useProgram(p.prog)
    const camD = Math.max(w, h) * 2.2
    gl.uniform4f(U.uView, w / 2, h / 2, w / 2, h / 2)
    gl.uniform1f(U.uPan, f.pan)
    gl.uniform1f(U.uPanX, f.pan)
    gl.uniform1f(U.uCamD, camD)
    gl.uniform2f(U.uTilt, f.tilt.x, f.tilt.y)
    gl.uniformMatrix4fv(U.uShadowMat, false, shadowMat)
    gl.uniform3fv(U.uL, f.light.dir)
    gl.uniform3fv(U.uLightColor, f.light.color)
    gl.uniform3f(U.uLamp, f.light.lamp[0], f.light.lamp[1], f.light.pool)
    gl.uniform1f(U.uShadowK, Math.min(1, 0.85 * f.light.shadow))
    gl.uniform1f(U.uDepth, f.depth)
    gl.uniform3f(U.uEye, f.pan + w / 2, h / 2, camD)
    gl.uniform2f(U.uViewSize, w, h)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.noise)
    gl.uniform1i(U.uNoise, 0)
    gl.activeTexture(gl.TEXTURE1)
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex)
    gl.uniform1i(U.uShadowMap, 1)
    gl.uniform1i(U.uSpine, 2)
    gl.uniform1i(U.uCover, 3)
    for (const it of f.items) {
      gl.uniformMatrix4fv(U.uModel, false, it.model)
      gl.uniformMatrix3fv(U.uRot, false, it.rot)
      gl.uniform3fv(U.uSize, it.size)
      gl.uniform1i(U.uKind, it.kind)
      if (it.kind === 3) {
        gl.uniform3fv(U.uCloth, it.cloth ?? [0.3, 0.1, 0.1])
        gl.uniform1f(U.uSeed, it.seed ?? 0)
        gl.uniform1f(U.uHasSpine, it.spine ? 1 : 0)
        gl.uniform1f(U.uHasCover, it.cover ? 1 : 0)
        gl.activeTexture(gl.TEXTURE2)
        gl.bindTexture(gl.TEXTURE_2D, it.spine ?? null)
        gl.activeTexture(gl.TEXTURE3)
        gl.bindTexture(gl.TEXTURE_2D, it.cover ?? null)
      }
      gl.drawArrays(gl.TRIANGLES, 0, 36)
    }
    gl.bindVertexArray(null)
  }

  /** A unit cube: position, normal, face id (0 +z spine, 1 -z fore-edge, 2 +x front, 3 -x back, 4 top, 5 bottom). */
  private cube() {
    const gl = this.gl
    const faces: [number[], number[], number[], number][] = [
      // normal, u axis, v axis, id (u x v = normal, so the winding faces out)
      [[0, 0, 1], [1, 0, 0], [0, 1, 0], 0],
      [[0, 0, -1], [-1, 0, 0], [0, 1, 0], 1],
      [[1, 0, 0], [0, 0, -1], [0, 1, 0], 2],
      [[-1, 0, 0], [0, 0, 1], [0, 1, 0], 3],
      [[0, -1, 0], [1, 0, 0], [0, 0, 1], 4],
      [[0, 1, 0], [1, 0, 0], [0, 0, -1], 5],
    ]
    const data: number[] = []
    for (const [n, u, v, id] of faces) {
      const corner = (a: number, b: number) => [0, 1, 2].map((k) => n[k] * 0.5 + u[k] * a + v[k] * b)
      // u x v = n, and the projection flips y: outside faces are counter-clockwise on screen
      const quad = [corner(-0.5, -0.5), corner(-0.5, 0.5), corner(0.5, -0.5), corner(0.5, -0.5), corner(-0.5, 0.5), corner(0.5, 0.5)]
      for (const p of quad) data.push(...p, ...n, id)
    }
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    const buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, buf)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0)
    gl.enableVertexAttribArray(1)
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12)
    gl.enableVertexAttribArray(2)
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24)
    gl.bindVertexArray(null)
    return vao
  }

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

  private program(vs: string, fs: string): Program {
    const gl = this.gl
    const compile = (type: number, src: string) => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs))
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs))
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link')
    const u: Program['u'] = {}
    const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number
    for (let i = 0; i < n; i++) {
      const name = gl.getActiveUniform(prog, i)!.name
      u[name] = gl.getUniformLocation(prog, name)
    }
    return { prog, u }
  }
}
