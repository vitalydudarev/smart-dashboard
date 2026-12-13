/** Shared pieces of the hand-drawn SVG charts. */

export interface Tick {
  value: number
  label: string
}

/** Rounds a raw tick step to 1, 2 or 5 times a power of ten. */
function niceStep(raw: number): number {
  const magnitude = 10 ** Math.floor(Math.log10(raw))
  const residual = raw / magnitude
  return (residual > 5 ? 10 : residual > 2 ? 5 : residual > 1 ? 2 : 1) * magnitude
}

/** A round-numbered value axis covering `min` and `max`, with about `count` ticks. */
export function valueTicks(min: number, max: number, count: number): { ticks: Tick[]; low: number; high: number } {
  if (min === max) {
    const pad = Math.abs(min) * 0.01 || 1
    min -= pad
    max += pad
  }

  const step = niceStep((max - min) / count)
  const low = Math.floor(min / step) * step
  const high = Math.ceil(max / step) * step
  const decimals = Math.max(0, -Math.floor(Math.log10(step)))

  const ticks: Tick[] = []
  for (let i = 0; low + i * step <= high + step / 2; i++) {
    const value = low + i * step
    ticks.push({ value, label: value.toFixed(decimals) })
  }

  return { ticks, low, high }
}
