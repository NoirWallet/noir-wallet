import assert from 'node:assert/strict'
import { test } from 'node:test'
import { surface } from '../src/home/pq-waves.ts'
import { SURFACE } from '../src/home/pq-waves-motion.ts'

/** The first screen wide and narrow, the first screen stacked, and the two cards */
const SHAPES = [
  { kind: 0, flat: true, w: 1440, span: 1440 * 0.62, rise: 131, floor: 645 },
  { kind: 0, flat: false, w: 900, span: 900 * 0.62, rise: 135, floor: 758 },
  { kind: 1, flat: false, w: 375, span: 375, rise: 79, floor: 594 },
  { kind: 2, flat: false, w: 463, span: 463, rise: 92, floor: 447 },
  { kind: 2, flat: false, w: 1248, span: 1248, rise: 123, floor: 355 }
]

/** The shader's surface at a time, run here: the two languages share all but a few words */
function moving({ kind, flat, span, rise, floor }, seconds) {
  const code = SURFACE.replace(
    /\bfloat (\w+)\(([^)]*)\)/g,
    (_, name, inputs) => `function ${name}(${inputs.replaceAll('float ', '')})`
  )
    .replace(/\bfloat /g, 'let ')
    .replace(/\b(exp|sin|cos|min|max)\(/g, 'Math.$1(')
  const inputs = { PI: Math.PI, uKind: kind, uFlat: flat, uSpan: span, uRise: rise, uFloor: floor }
  return new Function(...Object.keys(inputs), 'uTime', `${code}\nreturn surface`)(
    ...Object.values(inputs),
    seconds
  )
}

/** Every place looked at: along the width, on three strands of each sheet */
function* places({ w }) {
  for (let x = 0; x <= w; x += w / 60)
    for (const t of [0, 0.5, 1]) for (const k of [0, 1, 2]) yield [x, t, k]
}

test('the moving waves start from the still picture', () => {
  for (const shape of SHAPES) {
    const start = moving(shape, 0)
    for (const at of places(shape)) {
      assert.ok(Math.abs(start(...at) - surface(shape, ...at)) < 1e-6, `kind ${shape.kind}: ${at}`)
    }
  }
})

test('the moving waves never climb into the words above them', () => {
  for (const shape of SHAPES) {
    const highest = height => Math.min(...[...places(shape)].map(at => height(...at)))
    const still = highest((...at) => surface(shape, ...at))
    for (let seconds = 2; seconds <= 600; seconds += 2) {
      const climb = still - highest(moving(shape, seconds))
      assert.ok(climb < 14, `kind ${shape.kind}, ${seconds} s: ${climb.toFixed(1)}px`)
    }
  }
})
