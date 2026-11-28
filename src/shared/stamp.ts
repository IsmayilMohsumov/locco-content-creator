// A position in a video as mm:ss, with hundredths when it isn't a whole second (00:07 or 00:07.43). Input is milliseconds.
export function stamp(ms: number) {
  const whole = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, '0')
  const h = Math.floor(whole / 3600)
  const base = `${h ? `${h}:${two(Math.floor((whole % 3600) / 60))}` : two(Math.floor(whole / 60))}:${two(whole % 60)}`
  const cs = Math.floor((ms % 1000) / 10)
  return ms % 1000 === 0 ? base : `${base}.${two(cs)}`
}
