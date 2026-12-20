import assert from 'node:assert/strict'
import { estimateLeg, calcOptionLeg, riskReward, solveStopLevel, DEFAULT_HOLD_DAYS } from './optionMath.mjs'

const c = { premium: 5, delta: 0.5, gamma: 0.04, theta: -0.1, vega: 0.2, spot: 100, contracts: 2 }
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`)

// price-only is identical through every entry point
const a = estimateLeg({ ...c, target: 98 })
const b = calcOptionLeg(5, 0.5, 0.04, 98, 100, 2)
close(a.totalDollar, b.totalDollar); close(a.estPrice, b.estPrice)
close(a.estPrice, 5 + 0.5 * -2 + 0.5 * 0.04 * 4) // 4.08
// drift is applied the same way regardless of caller
const x = estimateLeg({ ...c, target: 98, holdDays: DEFAULT_HOLD_DAYS })
close(x.thetaDollar, -0.1 * 1 * 2 * 100)
close(x.allInDollar, (4.08 - 0.1 - 5) * 200)
// loss capped at premium paid
const far = estimateLeg({ ...c, target: 50 }) // far past the model's range
assert.ok(far.beyondModel); close(far.estPrice, 5 - 0.25 / 0.08) // held at the parabola's turning point, NOT rising again
assert.ok(far.estPrice < 5)
// monotone: a bigger adverse move never looks better than a smaller one
assert.ok(estimateLeg({ ...c, target: 40 }).totalDollar <= estimateLeg({ ...c, target: 90 }).totalDollar)
// premium-capped loss
const cheap = estimateLeg({ ...c, premium: 0.3, target: 97 })
assert.equal(cheap.estPrice, 0); assert.ok(cheap.floored); close(cheap.totalDollar, -0.3 * 200)
// theta can't push a long option below zero either
close(estimateLeg({ ...c, premium: 0.05, target: 100, holdDays: 5 }).allInPrice, 0)
// R:R
close(riskReward(-100, 250), 2.5); assert.equal(riskReward(0, 5), null); assert.equal(riskReward(null, 5), null)
// stop solver round-trips through estimateLeg
const s = solveStopLevel({ premium: 5, delta: 0.5, gamma: 0.04, spot: 100, contracts: 2, budgetDollar: 300 })
const back = estimateLeg({ ...c, target: s.stopStockPrice })
assert.ok(Math.abs(back.totalDollar + 300) < 0.01, `round trip ${back.totalDollar}`)
// puts
const put = solveStopLevel({ premium: 5, delta: -0.5, gamma: 0.04, spot: 100, contracts: 1, budgetDollar: 200 })
assert.ok(put.stopStockPrice > 100)
assert.ok(solveStopLevel({ premium: 5, delta: 0.5, gamma: 0.04, spot: 100, contracts: 1, budgetDollar: 600 }).premiumCapped)
console.log('optionMath: all tests passed')
