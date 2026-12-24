import assert from 'node:assert/strict'
import { premiumAtRisk, sizeCheck, isLongOption } from './sizing.mjs'

assert.equal(premiumAtRisk('2.5', '3'), 750)
assert.equal(premiumAtRisk('', '3'), null)
assert.equal(premiumAtRisk(2.5, 0), null)

// $20,000 account: cap $1,000
assert.deepEqual(sizeCheck(10, 1, 20000), { cost: 1000, cap: 1000, pct: 5, over: false, maxContracts: 1 })
assert.equal(sizeCheck(10.01, 1, 20000).over, true)
assert.equal(sizeCheck(10.01, 1, 20000).maxContracts, 0)
assert.equal(sizeCheck(2.5, 5, 20000).maxContracts, 4)
assert.equal(sizeCheck(2.5, 5, 20000).over, true)
// floating point: 0.29 * 100 is 28.999999999999996
assert.equal(sizeCheck(0.29, 1, 580).maxContracts, 1)
// unknown balance: nothing to compare against
assert.equal(sizeCheck(10, 1, 0).over, false)
assert.equal(sizeCheck(10, 1, 0).cap, null)

assert.equal(isLongOption('long'), true)
assert.equal(isLongOption(''), true)
assert.equal(isLongOption('short'), false)
console.log('sizing tests passed')
