// Position sizing for long calls and puts: the most a trade can lose is the
// premium paid, and that has to fit inside a fixed share of the account.
// Fees are recorded at exit, so they are not included here.

export const RISK_CAP = 0.05
const MULTIPLIER = 100

const positive = v => {
  const n = parseFloat(v)
  return Number.isFinite(n) && n > 0 ? n : null
}

export const isLongOption = direction => direction !== 'short'

export function premiumAtRisk(premium, contracts) {
  const p = positive(premium), c = positive(contracts)
  return p && c ? Math.round(p * c * MULTIPLIER * 100) / 100 : null
}

export function sizeCheck(premium, contracts, balance) {
  const b = positive(balance), p = positive(premium)
  const cost = premiumAtRisk(premium, contracts)
  const cap = b ? Math.round(b * RISK_CAP * 100) / 100 : null
  return {
    cost,
    cap,
    pct: cost && b ? (cost / b) * 100 : null,
    over: cost !== null && cap !== null && cost > cap,
    maxContracts: cap && p ? Math.floor(cap / (p * MULTIPLIER) + 1e-9) : null,
  }
}
