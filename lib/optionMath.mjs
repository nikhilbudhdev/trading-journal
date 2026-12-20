// Single source of truth for every options estimate in the journal.
// Every calculator (New Trade, Options Analyzer, Trailing Stops, and the
// inline calculator panel) must go through estimateLeg() so the same contract
// always produces the same numbers.
//
// Model: second-order Taylor expansion of the option price around the current
// stock price, plus linear theta (per day) and vega (per IV point) drift.
//   dOption = delta*dS + 0.5*gamma*dS^2
// An option can never be worth less than $0, so every price is floored at 0,
// which also caps a long option's loss at the premium paid.

export const DEFAULT_HOLD_DAYS = 1 // days of theta shown by default, in every section
export const CONTRACT_MULTIPLIER = 100

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export function estimateLeg({ premium: P, delta: d, gamma: g, theta, vega, spot: S, target, contracts: n = 1, holdDays = 0, ivChange = 0 }) {
  const dStock = target - S
  // The parabola turns back on itself past dS = -delta/gamma (an adverse move);
  // beyond that point the estimate would wrongly start rising again, so hold it
  // at the turning point and flag it. Callers should show a warning.
  const beyondModel = g > 0 && d !== 0 && (d + g * dStock) * d < 0
  const dEff = beyondModel ? -d / g : dStock
  const rawDOption = d * dEff + 0.5 * g * dEff * dEff
  const rawPrice = P + rawDOption

  const estPrice = Math.max(0, rawPrice)
  const dOption = estPrice - P
  const totalDollar = dOption * n * CONTRACT_MULTIPLIER // price move only
  const pctChange = P !== 0 ? (dOption / P) * 100 : null

  const thetaPerShare = num(theta) * holdDays
  const vegaPerShare = num(vega) * ivChange
  const allInPrice = Math.max(0, rawPrice + thetaPerShare + vegaPerShare)
  const allInDollar = (allInPrice - P) * n * CONTRACT_MULTIPLIER

  return {
    dStock, estPrice, dOption, pctChange, totalDollar,
    floored: rawPrice < 0, beyondModel,
    holdDays, ivChange,
    thetaDollar: thetaPerShare * n * CONTRACT_MULTIPLIER,
    ivDollar: vegaPerShare * n * CONTRACT_MULTIPLIER,
    allInPrice, allInDollar,
    allInPct: P !== 0 ? ((allInPrice - P) / P) * 100 : null,
  }
}

// Price-only estimate (no time/IV drift). Same numbers as estimateLeg().totalDollar.
export const calcOptionLeg = (P, d, g, targetStock, S, n) =>
  estimateLeg({ premium: P, delta: d, gamma: g, spot: S, target: targetStock, contracts: n })

// R:R from two legs' all-in dollars. Null unless both exist and risk != 0.
export const riskReward = (slAllIn, tpAllIn) =>
  slAllIn != null && tpAllIn != null && slAllIn !== 0 ? Math.abs(tpAllIn / slAllIn) : null

// Stock price at which the option loses `budgetDollar` (price move only), found
// by bisection on the same model. Searches only inside the model's valid range.
// Returns null if there is no stop to find (zero budget, or the budget is at
// least the whole premium so the option would be worth $0 first).
export function solveStopLevel({ premium: P, delta: d, gamma: g, spot: S, contracts: n, budgetDollar }) {
  if (!(budgetDollar > 0) || d === 0) return null
  if (budgetDollar >= P * n * CONTRACT_MULTIPLIER) return { dS: null, stopStockPrice: null, premiumCapped: true, isCall: d > 0 }
  const perShare = budgetDollar / (n * CONTRACT_MULTIPLIER)
  const dir = d > 0 ? -1 : 1
  const hi0 = g > 0 ? Math.abs(d) / g : 1000 // vertex of the parabola
  let lo = 0, hi = Math.min(hi0, 1000)
  const loss = x => Math.abs(d * dir * x + 0.5 * g * x * x)
  if (loss(hi) < perShare) return null // budget bigger than the model can express
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2
    if (loss(mid) < perShare) lo = mid
    else hi = mid
  }
  const m = (lo + hi) / 2
  return { dS: dir * m, stopStockPrice: S + dir * m, premiumCapped: false, isCall: d > 0 }
}
