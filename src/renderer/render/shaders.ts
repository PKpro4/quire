// GLSL for the book. Book space = CSS px, x right, y down, z toward the viewer.
// The projection maps the z = 0 plane 1:1 onto the canvas so flat pages are
// pixel-exact; lifted geometry gets mild perspective from a camera at uCamD.

const common = /* glsl */ `#version 300 es
precision highp float;
const float PI = 3.14159265;
uniform vec4 uView;      // canvas centre x,y and half size (CSS px)
uniform float uCamD;     // camera distance
uniform float uSpineX;
uniform vec2 uGutter;    // dip width, dip depth
uniform vec3 uLight;     // unit vector toward the light
// Curl state of the turning leaf (uCurlOn = 0 when nothing is turning)
uniform float uCurlOn;
uniform vec4 uLeaf;      // leaf rect
uniform vec2 uAxis;
uniform vec2 uN;
uniform float uR;
uniform vec2 uAxisRange;  // extent of the lifted part along the axis (from uAxis)
uniform vec2 uTilt;       // parallax: the view leans, so height z shifts by z * uTilt

vec4 project(vec3 p) {
  p.xy += p.z * uTilt;
  float w = 1.0 - p.z / uCamD;
  return vec4((p.x - uView.x) / uView.z, -(p.y - uView.y) / uView.w, -p.z / 4000.0, w);
}

// Pages sink slightly toward the spine, like a bound book lying open.
float dip(float x) {
  float g = max(0.0, 1.0 - abs(x - uSpineX) / uGutter.x);
  return -uGutter.y * g * g;
}
vec3 dipNormal(float x) {
  float d = x - uSpineX;
  float g = max(0.0, 1.0 - abs(d) / uGutter.x);
  return normalize(vec3(-2.0 * uGutter.y * g / uGutter.x * sign(d), 0.0, 1.0));
}
`

const fragCommon = /* glsl */ `
uniform sampler2D uNoise; // 256x256 random values, bilinear + repeat
float vnoise(vec2 p) { return texture(uNoise, p / 256.0).r; }
// Paper preset
uniform vec3 uPaper;   // paper colour
uniform vec3 uInk;     // tint of the ink (colour temperature)
uniform float uFibre;  // visible fibres and specks
uniform float uBleed;  // ink bleed radius, texels
uniform float uGloss;  // coated paper: stronger, sharper highlight
uniform float uAge;    // yellowing toward the edges, mottling
uniform float uFold;   // dog-ear size, px
uniform float uCrease; // wear: spine crease of the open spread, 0..1
// The lamp
uniform vec3 uLightColor; // colour x exposure (ambient mode, candle flicker)
uniform vec3 uLamp;       // the point under the lamp (x, y) and its height
uniform float uLampRef;   // squared lamp distance of the book centre
uniform float uPool;      // 0: even light; more: brighter near the lamp
uniform float uShadowK;   // shadow strength
uniform float uSoft;      // penumbra width

// Light reaching a point of the desk or the book: its colour, brighter near the lamp.
vec3 lightAt(vec2 X) {
  vec2 d = X - uLamp.xy;
  return uLightColor * pow(uLampRef / (uLamp.z * uLamp.z + dot(d, d)), uPool);
}

// Paper with grain and fibres; 'local' is page-local CSS px, 'size' the page size.
vec3 paper(vec2 local, vec2 size) {
  float n = vnoise(local * 0.07) * 0.6 + vnoise(local * 0.7) * 0.4;
  vec3 c = uPaper * (0.985 + 0.03 * n);
  if (uFibre > 0.0) {
    // fibres: noise stretched along two slanted directions; dark specks
    float f1 = vnoise(vec2(local.x * 0.6 + local.y * 0.2, local.y * 0.12 - local.x * 0.04) + 17.0);
    float f2 = vnoise(vec2(local.y * 0.55 - local.x * 0.25, local.x * 0.11 + local.y * 0.03) + 61.0);
    float fib = smoothstep(0.75, 0.97, f1) + smoothstep(0.77, 0.98, f2);
    float speck = smoothstep(0.93, 1.0, vnoise(local * 0.9 + 91.0) * vnoise(local * 0.23 + 13.0) * 1.5);
    c *= 1.0 - uFibre * (0.02 * fib + 0.16 * speck * uFibre);
  }
  if (uAge > 0.0) {
    vec2 d = min(local, size - local);
    float edge = exp(-min(d.x, d.y) / 22.0);
    float mott = vnoise(local * 0.011 + 5.0) * vnoise(local * 0.031 + 40.0);
    c *= mix(vec3(1.0), vec3(0.94, 0.86, 0.70), uAge * clamp(0.75 * edge + 0.6 * mott, 0.0, 1.0));
  }
  return c;
}
// Page image with a little ink bleed.
vec3 ink(sampler2D t, vec2 uv) {
  vec3 c = texture(t, uv).rgb;
  if (uBleed > 0.0) {
    vec2 px = uBleed / vec2(textureSize(t, 0));
    vec3 m = min(min(texture(t, uv + vec2(px.x, 0.0)).rgb, texture(t, uv - vec2(px.x, 0.0)).rgb),
                 min(texture(t, uv + vec2(0.0, px.y)).rgb, texture(t, uv - vec2(0.0, px.y)).rgb));
    c = mix(c, min(c, m), 0.4);
  }
  return c;
}
float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }
// Ink printed on paper; dark ink takes the preset's tint.
vec3 printed(vec3 pap, vec3 tex) { return pap * tex * mix(uInk, vec3(1.0), lum(tex)); }

// Wear: finger grime toward the outer edge, worst at the lower corner.
vec3 grime(vec2 local, vec2 size, float outerRight, float g) {
  if (g <= 0.0) return vec3(1.0);
  float dx = outerRight > 0.5 ? size.x - local.x : local.x;
  float band = exp(-dx / (0.04 * size.x));
  float corner = exp(-length(vec2(dx, size.y - local.y)) / (0.14 * size.x));
  float blot = 0.5 + vnoise(local * 0.06) * vnoise(local * 0.013 + 7.0) * 1.6;
  return mix(vec3(1.0), vec3(0.72, 0.65, 0.56), clamp(g * (0.3 * band + 0.42 * corner) * blot, 0.0, 1.0));
}
// Wear: a crease line along the spine of a book often opened here.
float crease(float x) {
  if (uCrease <= 0.0) return 1.0;
  float d = abs(x - uSpineX);
  return 1.0 - uCrease * (0.32 * exp(-d / 1.3) - 0.07 * exp(-(d - 3.5) * (d - 3.5) / 3.0));
}
// Dog-ear coordinates: distance from the top outer corner inward and down.
// The fold line is a + b = uFold; the folded flap covers a + b > uFold, a, b < uFold.
vec2 ear(vec2 local, vec2 size, float outerRight) {
  return vec2(outerRight > 0.5 ? size.x - local.x : local.x, local.y);
}
float inFlap(vec2 e, float soft) {
  return smoothstep(-soft, soft, uFold - max(e.x, e.y)) * smoothstep(-soft, soft, e.x + e.y - uFold);
}
// Shadow the flap casts on the page next to it (light from the upper left).
float flapShadow(vec2 e, float outerRight) {
  vec2 sh = -uLight.xy / uLight.z * 4.0; // the flap lies about 4 px above the page
  vec2 o = vec2(outerRight > 0.5 ? sh.x : -sh.x, -sh.y);
  return 0.3 * uShadowK * inFlap(e + o, 2.5 * uSoft);
}
// The folded corner: the back of the sheet, a little lit, darker along the fold.
vec3 flapColor(vec2 local, vec2 size, vec2 e) {
  return paper(size - local, size) * (1.03 - 0.1 * exp(-(e.x + e.y - uFold) / 3.0));
}

// Diffuse + specular + a broad sheen, normalised so a flat page seen straight
// on is exactly 1. The eye leans with the parallax tilt and looks at each
// point from its own angle, so highlights and sheen shift as the view moves.
float shade(vec3 N, vec2 X) {
  float flatD = 0.35 + 0.65 * uLight.z;
  float diff = 0.35 + 0.65 * max(dot(N, uLight), 0.0);
  vec3 eye = vec3(uView.xy - uTilt * uCamD, uCamD);
  vec3 V = normalize(eye - vec3(X, 0.0));
  vec3 H = normalize(uLight + V);
  vec3 H0 = normalize(uLight + vec3(0.0, 0.0, 1.0));
  float e = 40.0 + 60.0 * uGloss;
  // the sharp highlight shows only where the paper bends (flat matte paper has none)
  float spec = pow(max(dot(N, H), 0.0), e) - pow(max(H.z, 0.0), e);
  float sheen = (0.04 + 0.12 * uGloss) * (pow(max(dot(N, H), 0.0), 6.0) - pow(H0.z, 6.0));
  return diff / flatD + max(spec, 0.0) * (0.22 + 0.55 * uGloss) + sheen;
}

// >0 inside rect r, softened over 'soft' px at the edges.
float rectSoft(vec2 p, vec4 r, float soft) {
  vec2 d = min(p - r.xy, r.xy + r.zw - p);
  return smoothstep(-soft, soft, min(d.x, d.y));
}

// Shadows are worked out per cross-section: every line perpendicular to the
// curl axis cuts the leaf into flat part, arc and folded-back flap. Paper at
// leaf distance s' (from the axis) and height z casts onto the ground at
// s' - k·z along n, with k = (light along n) / (light height). The cross-section
// is one connected curve, so its shadow on that line is a single interval.

// Where the leaf lies along the line F + t·n (t from the axis); empty if y < x.
vec2 leafSpan(vec2 F) {
  vec2 n = vec2(abs(uN.x) < 1e-4 ? 1e-4 : uN.x, abs(uN.y) < 1e-4 ? 1e-4 : uN.y);
  vec2 t1 = (uLeaf.xy - F) / n;
  vec2 t2 = (uLeaf.xy + uLeaf.zw - F) / n;
  vec2 lo = min(t1, t2), hi = max(t1, t2);
  return vec2(max(lo.x, lo.y), min(hi.x, hi.y));
}

// Ground position (along n) of the shadow of curled paper point s' >= 0.
float castAt(float sp, float k) {
  if (sp < PI * uR) {
    float th = sp / uR;
    return uR * sin(th) - k * uR * (1.0 - cos(th));
  }
  return -(sp - PI * uR) - 2.0 * uR * k;
}

// Shadow interval along n cast by the curled paper on the line through F.
vec2 castSpan(vec2 F, float k) {
  vec2 sp = leafSpan(F);
  float a = max(sp.x, 0.0);
  float b = sp.y;
  if (b <= a) return vec2(1.0, -1.0); // no lifted paper on this line
  float c0 = castAt(a, k), c1 = castAt(b, k);
  vec2 r = vec2(min(c0, c1), max(c0, c1));
  // interior extremes: the arc's furthest cast point, and where arc meets flap
  float sStar = uR * (0.5 * PI - atan(k));
  if (sStar > a && sStar < b) { float c = castAt(sStar, k); r = vec2(min(r.x, c), max(r.y, c)); }
  float sPi = PI * uR;
  if (sPi > a && sPi < b) { float c = castAt(sPi, k); r = vec2(min(r.x, c), max(r.y, c)); }
  return r;
}

// Shadow (0..1) the curling leaf casts on a surface point X lying flat at z = 0.
float curlShadow(vec2 X) {
  if (uCurlOn < 0.5) return 0.0;
  vec2 ax = vec2(-uN.y, uN.x);
  float k = dot(uLight.xy, uN) / uLight.z;
  float s = dot(X - uAxis, uN);
  // Shadows also slide along the axis with height; use mid height.
  float alpha = dot(X - uAxis, ax) + dot(uLight.xy, ax) / uLight.z * uR;
  float soft = (2.0 + 0.15 * uR) * uSoft; // penumbra widens with height
  // fade out smoothly past the ends of the lifted part of the leaf
  float presence = smoothstep(uAxisRange.x - soft, uAxisRange.x + soft, alpha)
                 * (1.0 - smoothstep(uAxisRange.y - soft, uAxisRange.y + soft, alpha));
  if (presence <= 0.0) return 0.0;
  vec2 r = castSpan(uAxis + ax * clamp(alpha, uAxisRange.x + 0.5, uAxisRange.y - 0.5), k);
  if (r.y < r.x) return 0.0;
  float inside = smoothstep(r.x - soft, r.x + soft, s) * (1.0 - smoothstep(r.y - soft, r.y + soft, s));
  // faint ambient occlusion just around the shadow
  float near = 0.35 * exp(-max(max(r.x - s, s - r.y), 0.0) / (4.0 + 0.3 * uR));
  return max(inside, near) * presence * 0.42 * uShadowK;
}
`

export const deskVS = /* glsl */ `#version 300 es
in vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.9999, 1.0); } // behind everything
`

export const deskFS = common + fragCommon + /* glsl */ `
uniform vec4 uBook;      // rect covered by the book (pages and stacks)
uniform float uDpr;
// Page stacks under the open pages: [0] left, [1] right. Each sheet below the
// top page is offset a little outward and down, so their edges show as layers.
uniform vec4 uStackRect[2]; // top page of each side
uniform vec2 uStackT;       // stack thickness, px
uniform vec2 uStackFirst;   // page index of the sheet right under the top page
uniform vec2 uStackStep;    // page index change per sheet down
uniform float uSheetPx;     // thickness of one sheet
uniform float uCount;       // pages in the book
uniform sampler2D uInfo;    // per page: r = grime, g = dog-ear
out vec4 outColor;
float boxDist(vec2 p, vec4 r) {
  vec2 q = abs(p - (r.xy + r.zw * 0.5)) - r.zw * 0.5;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
}
// Lower sheets lie deeper, so the parallax tilt slides them against the top page.
vec2 stackDir(int i) { return vec2(i == 0 ? -0.55 : 0.55, 0.8) - uTilt; }
// Depth (px) of the topmost sheet whose edge covers X, or -1.
float stackDepth(vec2 X, int i) {
  vec4 r = uStackRect[i];
  vec2 d = stackDir(i);
  vec2 t1 = (X - r.xy) / d;
  vec2 t2 = (X - r.xy - r.zw) / d;
  vec2 lo = min(t1, t2), hi = max(t1, t2);
  float a = max(max(lo.x, lo.y), 0.0);
  float b = min(min(hi.x, hi.y), uStackT[i]);
  return a <= b && a > 0.0 ? a : -1.0;
}
vec4 info(float page) {
  int p = int(page);
  return texelFetch(uInfo, ivec2(p % 2048, p / 2048), 0);
}
vec3 stackColor(vec2 X, int i, float t) {
  vec4 r = uStackRect[i];
  vec2 d = stackDir(i);
  vec2 q = X - t * d; // the point on that sheet's edge
  float outerX = i == 0 ? r.x : r.x + r.z;
  bool bottom = abs(q.y - (r.y + r.w)) < abs(q.x - outerX);
  // edges facing away from the lamp are darker
  vec2 edgeN = bottom ? vec2(0.0, 1.0) : vec2(i == 0 ? -1.0 : 1.0, 0.0);
  float lit = clamp(0.86 + 0.4 * dot(edgeN, uLight.xy), 0.62, 1.04);
  float along = bottom ? q.x : q.y;
  // fine layered lines along the edge, uneven like real sheets
  float layers = 0.8 + 0.3 * vnoise(vec2(t * 3.0, along * 0.008)) - 0.1 * smoothstep(0.4, 1.0, fract(t * 0.8 + 0.3 * vnoise(vec2(t, along * 0.02))));
  vec3 c = uPaper * vec3(0.97, 0.95, 0.92) * lit * layers;
  c *= 0.82 + 0.18 * smoothstep(0.0, 1.5, t); // contact shadow right under the top page
  c *= 1.0 - 0.18 * smoothstep(0.0, max(uStackT[i], 1.0), t); // lower sheets get less light
  // which sheets this pixel shows (at least about a pixel's worth)
  float j0 = floor(max(t - 0.7, 0.0) / uSheetPx);
  float j1 = floor((t + 0.7) / uSheetPx);
  float g = 0.0;
  float notch = 0.0;
  for (int k = 0; k < 12; k++) {
    float j = j0 + float(k);
    if (j > j1) break;
    float page = uStackFirst[i] + uStackStep[i] * j;
    if (page < 0.0 || page >= uCount) continue;
    vec4 v = info(page);
    g = max(g, v.r);
    notch = max(notch, v.g);
  }
  c *= mix(vec3(1.0), vec3(0.7, 0.62, 0.52), g * 0.7);
  // a dog-eared sheet: its folded corner leaves a dark notch near the top
  if (!bottom && notch > 0.5 && q.y - r.y < uFold * 0.9) c *= 0.5;
  return c;
}
void main() {
  vec2 X = vec2(gl_FragCoord.x, 2.0 * uView.w * uDpr - gl_FragCoord.y) / uDpr;
  float sh = curlShadow(X);
  float tl = stackDepth(X, 0);
  float tr = stackDepth(X, 1);
  if (tl >= 0.0 || tr >= 0.0) {
    int i = tr >= 0.0 && (tl < 0.0 || tr < tl) ? 1 : 0;
    outColor = vec4(stackColor(X, i, i == 1 ? tr : tl) * (1.0 - sh) * lightAt(X), 1.0);
    return;
  }
  vec2 c = (X - uView.xy) / uView.zw;
  vec3 desk = vec3(0.155, 0.135, 0.12) * (1.0 - 0.35 * dot(c, c) * 0.5);
  desk *= 0.96 + 0.04 * vnoise(X * 0.5);
  // the book stands ~10 px above the desk: its shadow falls away from the lamp
  // and slides under it with the parallax tilt
  vec2 off = -uLight.xy / uLight.z * 10.0 + vec2(0.0, 3.0) - uTilt * 10.0;
  float d = boxDist(X - off, uBook);
  float bookShadow = (1.0 - smoothstep(-6.0 * uSoft, 26.0 * uSoft, d)) * 0.6 * min(uShadowK, 1.0);
  outColor = vec4(desk * (1.0 - max(bookShadow, sh)) * lightAt(X), 1.0);
}
`

export const pageVS = common + /* glsl */ `
in vec2 aUV;
uniform vec4 uRect;
out vec2 vUV;
out vec2 vX;
out vec3 vN;
void main() {
  vec2 X = uRect.xy + aUV * uRect.zw;
  vUV = aUV;
  vX = X;
  vN = dipNormal(X.x);
  gl_Position = project(vec3(X, dip(X.x)));
  gl_Position.z = 0.99 * gl_Position.w; // flat pages always lie behind the leaf and the ribbon
}
`

export const pageFS = common + fragCommon + /* glsl */ `
in vec2 vUV;
in vec2 vX;
in vec3 vN;
uniform sampler2D uTex;
uniform vec4 uRect;
uniform float uGrime;  // wear of this page
uniform float uCut;    // this sheet's corner is folded (on either side)
uniform float uFlap;   // ...toward us, so the flap lies on this page
out vec4 outColor;
void main() {
  vec2 size = uRect.zw;
  vec2 local = vUV * size;
  float outer = uRect.x + 0.5 * size.x > uSpineX ? 1.0 : 0.0;
  vec2 e = ear(local, size, outer);
  float f = shade(vN, vX) * (1.0 - 0.2 * exp(-abs(vX.x - uSpineX) / (uGutter.x * 0.3))) * crease(vX.x);
  vec3 col;
  if (uCut > 0.5 && e.x + e.y < uFold) {
    // the missing corner shows the sheet below, shaded by the fold
    col = paper(local, size) * 0.92 * (1.0 - 0.3 * exp(-(uFold - e.x - e.y) / 5.0));
  } else {
    col = printed(paper(local, size), ink(uTex, vUV)) * grime(local, size, outer, uGrime);
    if (uFlap > 0.5) {
      col *= 1.0 - flapShadow(e, outer);
      col = mix(col, flapColor(local, size, e), inFlap(e, 0.5));
    }
  }
  outColor = vec4(col * f * (1.0 - curlShadow(vX)) * lightAt(vX), 1.0);
}
`

export const leafVS = common + /* glsl */ `
in vec2 aUV;
out vec2 vUV;
out vec2 vX;
out vec3 vN;
out float vS;
out float vZ;
void main() {
  vec2 X = uLeaf.xy + aUV * uLeaf.zw;
  float s = uCurlOn > 0.5 ? dot(X - uAxis, uN) : -1.0;
  vec3 P;
  vec3 N;
  if (s <= 0.0) {
    P = vec3(X, 0.0);
    N = dipNormal(X.x);
  } else if (s < PI * uR) {
    float th = s / uR;
    vec2 F = X - s * uN;
    P = vec3(F + uR * sin(th) * uN, uR * (1.0 - cos(th)));
    N = vec3(-sin(th) * uN, cos(th));
  } else {
    vec2 F = X - s * uN;
    P = vec3(F - (s - PI * uR) * uN, 2.0 * uR);
    N = vec3(0.0, 0.0, -1.0);
  }
  P.z += dip(X.x);
  vUV = aUV;
  vX = X;
  vN = N;
  vS = s;
  vZ = P.z;
  gl_Position = project(P);
}
`

export const leafFS = common + fragCommon + /* glsl */ `
in vec2 vUV;
in vec2 vX;
in vec3 vN;
in float vS;
in float vZ;
uniform sampler2D uFront;
uniform sampler2D uBack;
uniform float uBackBlank;  // single-page mode: the back of the sheet is blank paper
uniform float uOuter;      // 1 if the leaf's outer edge is on the right
uniform vec2 uGrimeFB;     // wear of the front and back page
uniform vec3 uEar;         // corner folded: cut, flap on the front, flap on the back
out vec4 outColor;
void main() {
  vec2 size = uLeaf.zw;
  vec2 local = vUV * size;
  vec2 e = ear(local, size, uOuter);
  if (uEar.x > 0.5 && e.x + e.y < uFold) discard; // folded-away corner
  vec2 uvB = vec2(1.0 - vUV.x, vUV.y);
  vec3 tf = ink(uFront, vUV);
  vec3 tb = uBackBlank > 0.5 ? vec3(1.0) : ink(uBack, uvB);
  vec3 pap = paper(local, size);
  // Ink from the other side shows through where the sheet is lifted into the
  // light. Not on the part still lying flat: it must look exactly like a page
  // at rest, or ghost text would appear the moment a finger touches the page.
  float lift = clamp(vZ / max(uR, 1.0), 0.0, 1.0);
  vec3 col;
  vec3 N;
  float flap;
  if (gl_FrontFacing) {
    col = printed(pap, tf) * (1.0 - 0.065 * lift * (1.0 - lum(tb)));
    col *= grime(local, size, uOuter, uGrimeFB.x);
    flap = uEar.y;
    N = vN;
  } else {
    float k = uBackBlank > 0.5 ? 0.09 : 0.03;
    col = printed(pap, tb) * (1.0 - (k + 0.04 * lift) * (1.0 - lum(tf)));
    col *= grime(local, size, uOuter, uGrimeFB.y);
    flap = uEar.z;
    N = -vN;
  }
  if (flap > 0.5) {
    col *= 1.0 - flapShadow(e, uOuter);
    col = mix(col, flapColor(local, size, e), inFlap(e, 0.5));
  }
  float f = shade(N, vX);
  if (vS <= 0.0) {
    // Still-flat part: spine shading, the flap's shadow, and occlusion under the roll.
    f *= (1.0 - 0.2 * exp(-abs(vX.x - uSpineX) / (uGutter.x * 0.3))) * crease(vX.x);
    float ao = uCurlOn > 0.5 ? 0.22 * exp(vS / (0.5 * uR + 3.0)) * rectSoft(vX - vS * uN, uLeaf, 4.0) : 0.0;
    f *= 1.0 - max(curlShadow(vX), ao);
  }
  outColor = vec4(col * f * lightAt(vX), 1.0);
}
`

// The ribbon: a strip along the chain, cloth-shaded. Also drawn a second time,
// offset and flat dark, as its own shadow (uShadow = 1).
export const ribbonVS = common + /* glsl */ `
in vec2 aPos;
in vec2 aAttr;   // across (0..1), along (px)
uniform float uDepth;
uniform vec2 uOffset; // the shadow pass: shifted away from the lamp
out vec2 vAttr;
out vec2 vX;
void main() {
  vAttr = aAttr;
  vX = aPos + uOffset;
  gl_Position = project(vec3(vX, 0.0));
  gl_Position.z = uDepth * gl_Position.w;
}
`

export const ribbonFS = common + fragCommon + /* glsl */ `
in vec2 vAttr;
in vec2 vX;
uniform float uShadow;
uniform float uLength;
uniform float uWidth;
out vec4 outColor;
void main() {
  float across = vAttr.x * 2.0 - 1.0;
  // swallowtail cut at the end
  if (uLength - vAttr.y < (1.0 - abs(across)) * uWidth * 0.8) discard;
  if (uShadow > 0.5) {
    float a = 0.32 * uShadowK * (1.0 - smoothstep(0.4, 1.0, abs(across)));
    outColor = vec4(vec3(1.0 - a), 1.0);
    return;
  }
  // grosgrain: fine ribs across, a rounded edge, and a soft sheen
  float rib = 0.93 + 0.07 * sin(vAttr.y * 2.4);
  float edge = 1.0 - 0.35 * pow(abs(across), 4.0);
  float sheen = 0.06 * exp(-pow((across + 0.3) * 2.2, 2.0));
  vec3 col = vec3(0.47, 0.07, 0.09) * rib * edge + sheen;
  outColor = vec4(col * (1.0 - curlShadow(vX)) * lightAt(vX), 1.0);
}
`

/** A note slip tucked between the pages: a strip of note paper from inside
 *  the page (hidden under it) out past its edge. Drawn with ribbonVS. */
export const slipFS = common + fragCommon + /* glsl */ `
in vec2 vAttr;
in vec2 vX;
uniform float uShadow;
uniform float uLength;
out vec4 outColor;
void main() {
  float across = vAttr.x * 2.0 - 1.0;
  if (uShadow > 0.5) {
    float a = 0.22 * uShadowK * (1.0 - smoothstep(0.6, 1.0, abs(across)));
    outColor = vec4(vec3(1.0 - a), 1.0);
    return;
  }
  // pale note paper with two faint rules, a little darker towards its cut end
  vec3 col = vec3(0.97, 0.92, 0.72);
  float rule = smoothstep(0.06, 0.0, abs(abs(across) - 0.35));
  col *= 1.0 - 0.06 * rule;
  col *= 1.0 - 0.08 * smoothstep(uLength - 6.0, uLength, vAttr.y);
  col *= 1.0 - 0.1 * pow(abs(across), 6.0);
  outColor = vec4(col * (1.0 - curlShadow(vX)) * lightAt(vX), 1.0);
}
`
