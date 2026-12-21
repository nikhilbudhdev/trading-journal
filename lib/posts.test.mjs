import assert from 'node:assert/strict'
import { formatForecastTelegram, formatForecastX, buildReview, formatReviewTelegram, formatReviewX, xLength, DISCLAIMER_FORECAST } from './posts.js'

const ideas = [
  { ticker: 'QQQ', bias: 'bullish', option_idea: 'QQQ 640C Dec 24', entry_price: 612.4, tp_price: 625, sl_price: 606.1, commentary: 'Holding the 20-day, momentum improving.', tradingview_url: 'https://www.tradingview.com/chart/abc/' },
  { ticker: 'SPY', bias: 'neutral', commentary: '' },
]

const tg = formatForecastTelegram('2026-12-21', ideas)
assert.equal(tg.length, 1)
assert.ok(tg[0].includes('QQQ') && tg[0].includes('$612.40') && tg[0].includes(DISCLAIMER_FORECAST))
assert.ok(tg[0].includes('DEC 21'))

// every X post fits, links counted as 23
const x = formatForecastX('2026-12-21', [{ ...ideas[0], commentary: 'long '.repeat(120) }, ideas[1]])
for (const p of x) assert.ok(xLength(p) <= 280, `${xLength(p)}: ${p}`)
assert.ok(x[1].includes('tradingview.com')) // link survives truncation
assert.ok(x[x.length - 1].toLowerCase().includes('not a trade signal'))

// big weeks split into several Telegram messages, none over the limit, disclaimer once at the end
const many = Array.from({ length: 12 }, (_, i) => ({ ticker: 'T' + i, bias: 'bullish', commentary: 'x'.repeat(500) }))
const parts = formatForecastTelegram('2026-12-21', many)
assert.ok(parts.length > 1)
parts.forEach(p => assert.ok(p.length <= 4096))
assert.equal(parts.join('').split(DISCLAIMER_FORECAST).length - 1, 1)

const r = buildReview({
  weekLabel: 'Dec 14 – Dec 18',
  trades: [
    { ticker: 'AAPL', pnl: 400, forecast_id: 'f1' },
    { ticker: 'IREN', pnl: -150, forecast_id: 'f2' },
    { ticker: 'SPY', pnl: 250 },
    { ticker: 'XYZ', pnl: 10, forecast_id: 'f4' }, // linked to a DRAFT idea: must not count
  ],
  forecasts: [{ id: 'f1', status: 'approved' }, { id: 'f2', status: 'approved' }, { id: 'f3', status: 'approved' }, { id: 'f4', status: 'draft' }],
  missedCount: 2,
})
assert.equal(r.n, 4)
assert.equal(r.wins, 3)
assert.equal(r.wins + r.losses + r.breakeven, r.n)
assert.equal(r.net, 510)
assert.equal(r.forecastCount, 3)
assert.equal(r.forecastTaken, 2)
assert.equal(r.forecastWins, 1)
const t = formatReviewTelegram(r)
assert.ok(t.includes('+$510.00') && t.includes('75%') && t.includes('2 of 3') && t.includes('missed: 2'))
formatReviewX(r).forEach(p => assert.ok(xLength(p) <= 280, p))
assert.ok(formatReviewTelegram(buildReview({ weekLabel: 'w', trades: [] })).includes('No closed trades'))
const be = buildReview({ weekLabel: 'w', trades: [{ ticker: 'A', pnl: 5 }, { ticker: 'B', pnl: 0 }, { ticker: 'C', pnl: -5 }] })
assert.ok(formatReviewTelegram(be).includes('1W / 1L / 1 breakeven'))
assert.ok(formatReviewX(be)[0].includes('1W/1L/1 breakeven'))
console.log('posts: all tests passed')
