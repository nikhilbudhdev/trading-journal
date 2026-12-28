import assert from 'node:assert/strict'
import { estimateLeg, calcOptionLeg, riskReward, premiumRiskReward, solveStopLevel, DEFAULT_HOLD_DAYS } from './optionMath.mjs'

const c = { premium: 5, delta: 0.5, gamma: 0.04, theta: -0.1, vega: 0.2, spot: 100, contracts: 2 }
const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`)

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
// Black-Scholes path
import { bsContext } from './optionMath.mjs'
const ctx = bsContext({ spot: 100, strike: 100, daysToExpiry: 30, premium: 4, optionType: 'call' })
assert.ok(ctx && ctx.sigma > 0)
const bsIn = { premium: 4, delta: 0.5, gamma: 0.05, theta: -0.1, vega: 0, spot: 100, contracts: 2, bs: ctx }
const atEntry = estimateLeg({ ...bsIn, target: 100 })
assert.equal(atEntry.model, 'black-scholes'); close(atEntry.totalDollar, 0, 0.5) // priced back at the premium
assert.ok(estimateLeg({ ...bsIn, target: 100, holdDays: 5 }).thetaDollar < 0) // time costs money
close(estimateLeg({ ...bsIn, target: 100, holdDays: 5 }).allInDollar, estimateLeg({ ...bsIn, target: 100, holdDays: 5 }).totalDollar + estimateLeg({ ...bsIn, target: 100, holdDays: 5 }).thetaDollar + estimateLeg({ ...bsIn, target: 100, holdDays: 5 }).ivDollar)
assert.ok(estimateLeg({ ...bsIn, target: 100, holdDays: 5, ivChange: 5 }).ivDollar > 0) // IV up helps a long option
// loss capped at the premium on a crash, never beyond-model
const crash = estimateLeg({ ...bsIn, target: 60, holdDays: 1 }); close(crash.allInDollar, -4 * 200, 5); assert.ok(!crash.beyondModel)
// big up move: BS never explodes the way the parabola can
assert.ok(estimateLeg({ ...bsIn, target: 130 }).estPrice < estimateLeg({ ...c, premium: 4, delta: 0.5, gamma: 0.05, target: 130 }).estPrice + 1e-9)
// put pricing and missing inputs
assert.ok(bsContext({ spot: 100, strike: 105, daysToExpiry: 20, premium: 6, optionType: 'put' }))
assert.equal(bsContext({ spot: 100, strike: '', daysToExpiry: 20, premium: 6, optionType: 'put' }), null)
assert.equal(estimateLeg({ ...c, target: 98 }).model, 'delta-gamma')
// Black-Scholes stop solver round-trips through the same estimator
const sb = solveStopLevel({ premium: 4, delta: 0.5, gamma: 0.05, spot: 100, contracts: 2, budgetDollar: 300, bs: ctx })
const backB = estimateLeg({ ...bsIn, target: sb.stopStockPrice })
assert.ok(Math.abs(backB.totalDollar + 300) < 0.05, `bs round trip ${backB.totalDollar}`)
assert.ok(sb.stopStockPrice < 100)
// full-premium R:R: $600 profit on 2 contracts at $5 ($1,000 paid)
close(premiumRiskReward(600, 5, 2), 0.6)
close(premiumRiskReward(600, '5', '2'), 0.6) // form fields arrive as strings
assert.ok(premiumRiskReward(-50, 5, 2) < 0) // a losing target stays negative
assert.equal(premiumRiskReward(null, 5, 2), null)
assert.equal(premiumRiskReward(600, '', 2), null)
console.log('optionMath: all tests passed')
