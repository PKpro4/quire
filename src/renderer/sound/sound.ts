// Paper and room sounds, synthesized with WebAudio: no recordings. Paper is
// noise through band-pass filters with a jittery envelope; the rustle of a
// turning page follows how fast the page actually moves. Ambience loops are
// filtered noise with random events (raindrops, crackles) scheduled on top.

export type Ambience = 'none' | 'rain' | 'fire' | 'room'
export type SoundSettings = { pages: boolean; volume: number; ambience: Ambience; ambVolume: number }
export const DEFAULT_SOUND: SoundSettings = { pages: true, volume: 0.6, ambience: 'none', ambVolume: 0.4 }

export class Sound {
  private ctx: AudioContext
  private sfx: GainNode // page and book sounds
  private amb: GainNode // ambience
  private out: GainNode // master (muted in self-tests; the analyser listens before it)
  private analyser: AnalyserNode
  private white: AudioBuffer
  private pink: AudioBuffer
  private brown: AudioBuffer
  private rustleGain: GainNode
  private rustleFilter: BiquadFilterNode
  private rustleLevel = 0
  private ambNodes: AudioNode[] = []
  private ambTimer = 0
  settings: SoundSettings = { ...DEFAULT_SOUND }

  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' })
    const c = this.ctx
    this.out = c.createGain()
    this.out.connect(c.destination)
    this.analyser = c.createAnalyser()
    this.analyser.fftSize = 2048
    this.analyser.connect(this.out)
    this.sfx = c.createGain()
    this.sfx.connect(this.analyser)
    this.amb = c.createGain()
    this.amb.connect(this.analyser)
    this.white = this.noise('white')
    this.pink = this.noise('pink')
    this.brown = this.noise('brown')

    // the rustle of a moving page: noise, band-passed, with a crackly envelope
    // (a slow random signal modulates the gain, so it isn't a steady hiss)
    const src = this.loop(this.white)
    this.rustleFilter = c.createBiquadFilter()
    this.rustleFilter.type = 'bandpass'
    this.rustleFilter.Q.value = 0.6
    const hp = c.createBiquadFilter()
    hp.type = 'highpass'
    hp.frequency.value = 500
    const crackle = c.createGain()
    crackle.gain.value = 0.5
    const mod = this.loop(this.white, 0.37)
    const modLp = c.createBiquadFilter()
    modLp.type = 'lowpass'
    modLp.frequency.value = 40
    const modDepth = c.createGain()
    modDepth.gain.value = 3
    mod.connect(modLp).connect(modDepth).connect(crackle.gain)
    this.rustleGain = c.createGain()
    this.rustleGain.gain.value = 0
    src.connect(this.rustleFilter).connect(hp).connect(crackle).connect(this.rustleGain).connect(this.sfx)
    this.apply()
    // browsers start audio suspended until the first gesture
    const resume = () => void this.ctx.resume()
    window.addEventListener('pointerdown', resume, { capture: true })
    window.addEventListener('keydown', resume, { capture: true })
  }

  /** Self-test: silent, but still measurable. */
  mute() {
    this.out.gain.value = 0
    void this.ctx.resume()
  }

  set(s: Partial<SoundSettings>) {
    const amb = this.settings.ambience
    this.settings = { ...this.settings, ...s }
    this.apply(amb !== this.settings.ambience)
  }

  private apply(ambChanged = true) {
    const t = this.ctx.currentTime
    this.sfx.gain.setTargetAtTime(this.settings.pages ? this.settings.volume : 0, t, 0.05)
    this.amb.gain.setTargetAtTime(this.settings.ambVolume, t, 0.3)
    if (ambChanged) this.startAmbience(this.settings.ambience)
  }

  /** Loudness now (RMS of what is playing, before the master volume). */
  level() {
    const d = new Float32Array(this.analyser.fftSize)
    this.analyser.getFloatTimeDomainData(d)
    let s = 0
    for (const v of d) s += v * v
    return Math.sqrt(s / d.length)
  }

  // ---------------------------------------------------------------- paper

  /** Every frame: how fast pages are moving, in page widths per second. */
  rustle(speed: number) {
    if (!this.settings.pages || this.ctx.state !== 'running') return
    const level = Math.min(1, Math.pow(speed / 5, 0.8)) * 0.6
    if (Math.abs(level - this.rustleLevel) < 0.005) return
    this.rustleLevel = level
    const t = this.ctx.currentTime
    this.rustleGain.gain.setTargetAtTime(level, t, level > 0 ? 0.02 : 0.06)
    // faster = brighter
    this.rustleFilter.frequency.setTargetAtTime(1300 + 3200 * Math.min(1, speed / 6), t, 0.03)
  }

  /** A page is lifted off the stack. */
  lift() {
    this.burst({ type: 'highpass', freq: 2600, dur: 0.05, gain: 0.22, attack: 0.004 })
  }

  /** A page lands; impact in page widths per second. */
  land(impact: number) {
    const k = Math.min(1, impact / 4)
    if (k < 0.05) return
    this.burst({ type: 'lowpass', freq: 700, dur: 0.08, gain: 0.5 * k, attack: 0.002 })
    this.burst({ type: 'bandpass', freq: 2200, q: 0.8, dur: 0.06, gain: 0.18 * k, attack: 0.001 })
  }

  /** One leaf flicking past (riffling, flipping to a far page). */
  leaf() {
    this.burst({ type: 'bandpass', freq: 2400 + Math.random() * 1200, q: 0.9, dur: 0.07, gain: 0.3, attack: 0.008 })
    this.burst({ type: 'lowpass', freq: 500, dur: 0.04, gain: 0.15, attack: 0.002, delay: 0.05 })
  }

  /** A corner folded or unfolded: a few dry crackles. */
  fold() {
    for (let i = 0; i < 6; i++)
      this.burst({ type: 'highpass', freq: 2000 + Math.random() * 3000, dur: 0.008 + Math.random() * 0.012, gain: 0.25 + Math.random() * 0.2, attack: 0.001, delay: Math.random() * 0.16 })
  }

  /** A book slides out of the row, or back in (with a soft knock at the end). */
  slide(out: boolean) {
    this.burst({ type: 'bandpass', freq: out ? 800 : 650, q: 0.7, dur: out ? 0.35 : 0.25, gain: 0.25, attack: 0.08, source: this.pink })
    if (!out) this.burst({ type: 'lowpass', freq: 180, dur: 0.07, gain: 0.5, attack: 0.002, delay: 0.22, source: this.brown })
  }

  /** A book is opened: the cover thumps open and pages fan. */
  open() {
    this.burst({ type: 'lowpass', freq: 220, dur: 0.12, gain: 0.55, attack: 0.003, source: this.brown })
    for (let i = 0; i < 4; i++) this.burst({ type: 'bandpass', freq: 2000 + i * 400, q: 0.8, dur: 0.06, gain: 0.12, attack: 0.006, delay: 0.08 + i * 0.045 })
  }

  // ---------------------------------------------------------------- ambience

  private startAmbience(kind: Ambience) {
    for (const n of this.ambNodes) n.disconnect()
    this.ambNodes = []
    clearInterval(this.ambTimer)
    const c = this.ctx
    const bed = (buf: AudioBuffer, type: BiquadFilterType, freq: number, gain: number, rate = 1) => {
      const s = this.loop(buf, rate)
      const f = c.createBiquadFilter()
      f.type = type
      f.frequency.value = freq
      const g = c.createGain()
      g.gain.value = gain
      s.connect(f).connect(g).connect(this.amb)
      this.ambNodes.push(s, f, g)
      return g
    }
    if (kind === 'rain') {
      bed(this.pink, 'lowpass', 2400, 0.35) // the steady hiss
      bed(this.white, 'highpass', 7000, 0.04) // sizzle
      bed(this.brown, 'lowpass', 220, 0.25) // distant rumble
      // drops on the sill: many small ticks
      this.events(25, () => {
        this.burst({ type: 'bandpass', freq: 1500 + Math.random() * 4000, q: 3, dur: 0.012, gain: 0.05 + Math.random() * 0.12, attack: 0.001, target: this.amb })
      })
    } else if (kind === 'fire') {
      const roar = bed(this.brown, 'lowpass', 380, 0.5)
      // it breathes: a slow random swell
      const lfo = this.loop(this.white, 0.05)
      const lp = c.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = 1.5
      const depth = c.createGain()
      depth.gain.value = 0.6
      lfo.connect(lp).connect(depth).connect(roar.gain)
      this.ambNodes.push(lfo, lp, depth)
      // crackles come in little clusters; now and then a pop
      this.events(7, () => {
        const n = 1 + Math.floor(Math.random() * 4)
        for (let i = 0; i < n; i++)
          this.burst({ type: 'highpass', freq: 1200 + Math.random() * 2500, dur: 0.002 + Math.random() * 0.006, gain: 0.15 + Math.random() * 0.35, attack: 0.0005, delay: Math.random() * 0.12, target: this.amb })
        if (Math.random() < 0.08) this.burst({ type: 'bandpass', freq: 700, q: 1.5, dur: 0.03, gain: 0.5, attack: 0.001, target: this.amb })
      })
    } else if (kind === 'room') {
      bed(this.brown, 'lowpass', 160, 0.35)
      bed(this.pink, 'lowpass', 900, 0.03)
    }
  }

  /** Random events at about 'rate' per second, scheduled a little ahead. */
  private events(rate: number, fire: () => void) {
    this.ambTimer = window.setInterval(() => {
      if (this.ctx.state !== 'running') return
      // Poisson: the number of events in this 100 ms
      let n = 0
      for (let L = Math.exp(-rate * 0.1), p = Math.random(); p > L; p *= Math.random()) n++
      for (let i = 0; i < n; i++) setTimeout(fire, Math.random() * 100)
    }, 100)
  }

  // ---------------------------------------------------------------- building blocks

  private burst(o: {
    type: BiquadFilterType
    freq: number
    q?: number
    dur: number
    gain: number
    attack: number
    delay?: number
    source?: AudioBuffer
    target?: AudioNode
  }) {
    const c = this.ctx
    if (c.state !== 'running' || (!o.target && !this.settings.pages)) return
    const t = c.currentTime + (o.delay ?? 0)
    const s = c.createBufferSource()
    s.buffer = o.source ?? this.white
    s.playbackRate.value = 0.9 + Math.random() * 0.2
    const f = c.createBiquadFilter()
    f.type = o.type
    f.frequency.value = o.freq
    if (o.q) f.Q.value = o.q
    const g = c.createGain()
    g.gain.setValueAtTime(0, t)
    g.gain.linearRampToValueAtTime(o.gain, t + o.attack)
    g.gain.exponentialRampToValueAtTime(0.0005, t + o.attack + o.dur)
    s.connect(f).connect(g).connect(o.target ?? this.sfx)
    s.start(t, Math.random() * (s.buffer.duration - 0.5))
    s.stop(t + o.attack + o.dur + 0.02)
  }

  private loop(buf: AudioBuffer, rate = 1) {
    const s = this.ctx.createBufferSource()
    s.buffer = buf
    s.loop = true
    s.playbackRate.value = rate
    s.start(0, Math.random() * buf.duration)
    return s
  }

  /** 3 s of noise: white, pink (-3 dB/oct, Paul Kellet's filter) or brown (integrated). */
  private noise(kind: 'white' | 'pink' | 'brown') {
    const n = this.ctx.sampleRate * 3
    const buf = this.ctx.createBuffer(1, n, this.ctx.sampleRate)
    const d = buf.getChannelData(0)
    let [b0, b1, b2, b3, b4, b5, b6, last] = [0, 0, 0, 0, 0, 0, 0, 0]
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1
      if (kind === 'white') d[i] = w * 0.5
      else if (kind === 'pink') {
        b0 = 0.99886 * b0 + w * 0.0555179
        b1 = 0.99332 * b1 + w * 0.0750759
        b2 = 0.969 * b2 + w * 0.153852
        b3 = 0.8665 * b3 + w * 0.3104856
        b4 = 0.55 * b4 + w * 0.5329522
        b5 = -0.7616 * b5 - w * 0.016898
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
        b6 = w * 0.115926
      } else {
        last = (last + 0.02 * w) / 1.02
        d[i] = last * 3.5
      }
    }
    // level the drift so the loop's end meets its start: no click at the seam
    const drift = d[n - 1] - d[0]
    for (let i = 0; i < n; i++) d[i] -= (drift * i) / (n - 1)
    return buf
  }
}
