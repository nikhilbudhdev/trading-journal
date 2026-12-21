const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/

export function isHttpUrl(value) {
  if (value === null || value === undefined) return false
  const trimmed = String(value).trim()
  if (!trimmed) return false
  try {
    const url = new URL(trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export function formatDateOnly(value) {
  if (value === null || value === undefined) return null
  const datePart = String(value).slice(0, 10)
  if (!DATE_ONLY_RE.test(datePart)) return null
  const [y, m, d] = datePart.split('-')
  return `${m}/${d}/${y}`
}

export function returnOnPremiumPct(pnl, premium, contracts) {
  const p = parseFloat(premium)
  const c = parseFloat(contracts)
  const n = parseFloat(pnl)
  if (!(p > 0) || !(c > 0) || isNaN(n)) return null
  return (n / (p * c * 100)) * 100
}

export function rMultiple(pnl, riskAtEntry) {
  const r = parseFloat(riskAtEntry)
  const n = parseFloat(pnl)
  if (!(r > 0) || isNaN(n)) return null
  return n / r
}

export function holdDuration(entry, exit) {
  if (entry === null || entry === undefined || exit === null || exit === undefined) return null

  const entryDateObj = new Date(entry)
  const exitDateObj = new Date(exit)
  if (isNaN(entryDateObj.getTime()) || isNaN(exitDateObj.getTime())) return null

  const entryStr = String(entry)
  const datePart = entryStr.slice(0, 10)
  const isBareDate = DATE_ONLY_RE.test(datePart) && entryStr.length === 10
  const isUtcMidnight = entryDateObj.getUTCHours() === 0 && entryDateObj.getUTCMinutes() === 0 &&
    entryDateObj.getUTCSeconds() === 0 && entryDateObj.getUTCMilliseconds() === 0

  if (isBareDate || isUtcMidnight) {
    let entryY, entryM, entryD
    if (isBareDate) {
      const [yy, mm, dd] = datePart.split('-').map(Number)
      entryY = yy
      entryM = mm - 1
      entryD = dd
    } else {
      entryY = entryDateObj.getUTCFullYear()
      entryM = entryDateObj.getUTCMonth()
      entryD = entryDateObj.getUTCDate()
    }

    const exitY = exitDateObj.getFullYear()
    const exitM = exitDateObj.getMonth()
    const exitD = exitDateObj.getDate()

    const days = Math.round((Date.UTC(exitY, exitM, exitD) - Date.UTC(entryY, entryM, entryD)) / 86400000)
    if (days < 0) return null
    if (days === 0) return 'Same day'
    if (days === 1) return '1 day'
    return `${days} days`
  }

  const diffMs = exitDateObj.getTime() - entryDateObj.getTime()
  const totalMinutes = Math.floor(diffMs / 60000)
  if (totalMinutes < 0) return null
  if (totalMinutes < 60) return `${totalMinutes}m`
  if (totalMinutes < 1440) {
    const h = Math.floor(totalMinutes / 60)
    const m = totalMinutes % 60
    return m === 0 ? `${h}h` : `${h}h ${m}m`
  }
  const d = Math.floor(totalMinutes / 1440)
  const h = Math.floor((totalMinutes % 1440) / 60)
  return h === 0 ? `${d}d` : `${d}d ${h}h`
}
