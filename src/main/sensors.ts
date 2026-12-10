// Accelerometer for tilt parallax. iio-sensor-proxy only reports coarse
// orientation ("normal", "left-up"), so the raw values are read from the
// kernel's IIO sysfs files, which any user may read.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const IIO = '/sys/bus/iio/devices'
const POLL_MS = 50 // the HID sensor hub updates at about 10 Hz
const MIN_CHANGE = 0.004 // in g; smaller changes are sensor noise

function findAccel(): string | null {
  if (!existsSync(IIO)) return null
  const devs = readdirSync(IIO).map((d) => join(IIO, d)).filter((d) => existsSync(join(d, 'in_accel_x_raw')))
  // a convertible may have one in the lid and one in the base: prefer the display's
  const display = devs.find((d) => /display|lid/i.test(read(join(d, 'label')) + read(join(d, 'location'))))
  return display ?? devs[0] ?? null
}

function read(path: string) {
  try {
    return readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

/** Calls 'onSample' with gravity in g along the device axes (x right, y up,
 *  z out of the screen) whenever it changes noticeably. Returns false if
 *  there is no accelerometer. */
export function watchAccelerometer(onSample: (g: [number, number, number]) => void): boolean {
  const dev = findAccel()
  console.log(dev ? `tilt: accelerometer ${dev}` : 'tilt: no accelerometer, the mouse leans the view')
  if (!dev) return false
  const scale = Number(read(join(dev, 'in_accel_scale')) || 1) / 9.80665
  const offset = Number(read(join(dev, 'in_accel_offset')) || 0)
  let last = [0, 0, 0]
  setInterval(() => {
    const g = ['x', 'y', 'z'].map((a) => (Number(read(join(dev, `in_accel_${a}_raw`))) + offset) * scale) as [number, number, number]
    if (g.some((v) => !Number.isFinite(v))) return
    if (Math.max(...g.map((v, i) => Math.abs(v - last[i]))) < MIN_CHANGE) return
    last = g
    onSample(g)
  }, POLL_MS)
  return true
}
