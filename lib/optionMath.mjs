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

import { solveIV, optionValueAt } from './blackScholes.js'

// Engine choice. When the strike and expiry are known, estimateLeg() prices the
// option with Black-Scholes (IV solved from the entry premium and held constant),
// which stays accurate on big moves and near expiry. Without them it falls back
// to the delta/gamma/theta approximation above. Both report `model` so the UI
// can say which one produced the number.
export function bsContext({ spot, strike, daysToExpiry, premium, optionType }) {
  const S = parseFloat(spot), K = parseFloat(strike), dte = parseFloat(daysToExpiry), P = parseFloat(premium)
  if (!(S > 0 && K > 0 && dte > 0 && P > 0) || (optionType !== 'call' && optionType !== 'put')) return null
  const sigma = solveIV({ S, K, T: dte / 365, premium: P, optionType })
  return sigma > 0 ? { sigma, K, dte, optionType } : null
}

export const DEFAULT_HOLD_DAYS = 1 // days of theta shown by default, in every section
export const CONTRACT_MULTIPLIER = 100

const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

export function estimateLeg({ premium: P, delta: d, gamma: g, theta, vega, spot: S, target, contracts: n = 1, holdDays = 0, ivChange = 0, bs = null }) {
  if (bs) return estimateLegBS({ premium: P, spot: S, target, contracts: n, holdDays, ivChange, bs })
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
    model: 'delta-gamma',
  }
}

// Same result shape as the delta/gamma path, priced with Black-Scholes.
//   price move  = value at the target now (no time, no IV change) - premium
//   theta       = extra value lost by holding `holdDays` days at today's IV
//   IV          = extra value from IV moving `ivChange` points over that time
function estimateLegBS({ premium: P, spot: S, target, contracts: n, holdDays, ivChange, bs }) {
  const val = (px, days, sigma) => optionValueAt({ S: px, daysElapsed: days, sigma, K: bs.K, daysToExpiry: bs.dte, optionType: bs.optionType })
  const sigmaNew = Math.max(0.01, bs.sigma + num(ivChange) / 100)
  const now = val(target, 0, bs.sigma)
  const held = val(target, holdDays, bs.sigma)
  const allInPrice = val(target, holdDays, sigmaNew)
  const mult = n * CONTRACT_MULTIPLIER
  return {
    dStock: target - S,
    estPrice: now, dOption: now - P, totalDollar: (now - P) * mult,
    pctChange: P !== 0 ? ((now - P) / P) * 100 : null,
    floored: now <= 0.005, beyondModel: false,
    holdDays, ivChange,
    thetaDollar: (held - now) * mult,
    ivDollar: (allInPrice - held) * mult,
    allInPrice, allInDollar: (allInPrice - P) * mult,
    allInPct: P !== 0 ? ((allInPrice - P) / P) * 100 : null,
    model: 'black-scholes',
  }
}

// Price-only estimate (no time/IV drift). Same numbers as estimateLeg().totalDollar.
export const calcOptionLeg = (P, d, g, targetStock, S, n) =>
  estimateLeg({ premium: P, delta: d, gamma: g, spot: S, target: targetStock, contracts: n })

// R:R from two legs' all-in dollars. Null unless both exist and risk != 0.
export const riskReward = (slAllIn, tpAllIn) =>
  slAllIn != null && tpAllIn != null && slAllIn !== 0 ? Math.abs(tpAllIn / slAllIn) : null

// Reward per $1 risked if a bought option expires worthless: profit at target
// over the whole premium. Negative when the target itself loses money.
export const premiumRiskReward = (tpAllIn, premium, contracts) => {
  const cost = parseFloat(premium) * parseFloat(contracts) * CONTRACT_MULTIPLIER
  return tpAllIn != null && cost > 0 ? tpAllIn / cost : null
}

// Stock price at which the option loses `budgetDollar` (price move only), found
// by bisection on the same model. Searches only inside the model's valid range.
// Returns null if there is no stop to find (zero budget, or the budget is at
// least the whole premium so the option would be worth $0 first).
export function solveStopLevel({ premium: P, delta: d, gamma: g, spot: S, contracts: n, budgetDollar, bs = null }) {
  if (!(budgetDollar > 0) || d === 0) return null
  if (budgetDollar >= P * n * CONTRACT_MULTIPLIER) return { dS: null, stopStockPrice: null, premiumCapped: true, isCall: d > 0 }
  if (bs) {
    // Black-Scholes: bisect on the stock price using the same estimator the result cards use.
    const isCallBs = bs.optionType === 'call'
    const dirBs = isCallBs ? -1 : 1
    const lossBs = x => -estimateLeg({ premium: P, spot: S, target: S + dirBs * x, contracts: n, holdDays: 0, bs }).totalDollar
    let lo = 0, hi = isCallBs ? S * 0.99 : S
    if (lossBs(hi) < budgetDollar) return null
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2
      if (lossBs(mid) < budgetDollar) lo = mid; else hi = mid
    }
    const m = (lo + hi) / 2
    return { dS: dirBs * m, stopStockPrice: S + dirBs * m, premiumCapped: false, isCall: isCallBs }
  }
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
