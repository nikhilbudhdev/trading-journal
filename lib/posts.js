// Builds the public posts (Telegram and X) from journal data. Pure functions:
// the journal previews exactly this text before anything is sent.

export const DISCLAIMER_FORECAST =
  "My personal chart notes for the week, not trade signals or investment advice. I'm not a registered advisor. Options can lose 100% of their value. Do your own research."
export const DISCLAIMER_REVIEW =
  "A look back at my own journal. Not a trade signal and not investment advice; I'm not a registered advisor. Past results don't predict future results."

const BIAS = { bullish: '🟢 Bullish', bearish: '🔴 Bearish', neutral: '⚪ Neutral' }
const BIAS_X = { bullish: 'bullish', bearish: 'bearish', neutral: 'neutral' }
const X_LIMIT = 280
const X_URL_LEN = 23 // X counts every link as 23 characters

const px = n => (n === null || n === undefined || n === '' || Number.isNaN(Number(n)) ? null : `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`)

export const usd = (n, plus = false) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return 'n/a'
  const body = `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return v < 0 ? `-${body}` : plus && v > 0 ? `+${body}` : body
}

export function weekRangeLabel(weekStart) {
  const mon = new Date(`${weekStart}T00:00:00`)
  const fri = new Date(mon)
  fri.setDate(mon.getDate() + 4)
  const f = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${f(mon)} – ${f(fri)}`
}

// X length: links count as 23 chars regardless of their real length.
export function xLength(text) {
  return text.replace(/https?:\/\/\S+/g, 'x'.repeat(X_URL_LEN)).length
}

function ideaLevels(i) {
  return [['Entry', px(i.entry_price)], ['TP', px(i.tp_price)], ['SL', px(i.sl_price)]]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k} ${v}`)
}

// ---------- Forecast ----------

export function formatForecastTelegram(weekStart, ideas) {
  const blocks = ideas.map(i => {
    const lines = [`📊 ${i.ticker} — ${BIAS[i.bias] || i.bias}`]
    if (i.option_idea) lines.push(`Idea: ${i.option_idea}`)
    const lv = ideaLevels(i)
    if (lv.length) lines.push(`Stock levels: ${lv.join(' | ')}`)
    if (i.commentary) lines.push(i.commentary.trim())
    if (i.tradingview_url) lines.push(`Chart: ${i.tradingview_url}`)
    return lines.join('\n')
  })
  const head = `🗓 WATCHLIST — WEEK OF ${weekRangeLabel(weekStart).toUpperCase()}\nPrices are for the underlying stock.`
  const foot = `⚠️ ${DISCLAIMER_FORECAST}`
  const one = [head, ...blocks, foot].join('\n\n')
  if (one.length <= 3900) return [one]
  // Split across messages without breaking an idea in half.
  const out = []
  let cur = head
  for (const b of blocks) {
    if ((cur + '\n\n' + b).length > 3700) {
      out.push(cur)
      cur = b
    } else {
      cur = cur + '\n\n' + b
    }
  }
  out.push(cur + '\n\n' + foot)
  return out
}

export function formatForecastX(weekStart, ideas) {
  const posts = [`My chart notes for the week of ${weekRangeLabel(weekStart)} 🧵\n\nNot signals or advice. Details in each post.`]
  for (const i of ideas) {
    const lv = ideaLevels(i).join(' | ')
    const head = `$${i.ticker} ${BIAS_X[i.bias] || i.bias}${lv ? `\n${lv}` : ''}`
    const link = i.tradingview_url ? `\n${i.tradingview_url}` : ''
    let why = (i.commentary || '').trim().replace(/\s+/g, ' ')
    let text = why ? `${head}\n${why}${link}` : `${head}${link}`
    if (xLength(text) > X_LIMIT) {
      while (why.length > 0 && xLength(`${head}\n${why}…${link}`) > X_LIMIT) why = why.slice(0, -1).trimEnd()
      text = why ? `${head}\n${why}…${link}` : `${head}${link}`
    }
    posts.push(text)
  }
  posts.push("Not a trade signal or investment advice. I'm not a registered advisor. Options can lose 100%.")
  return posts
}

// ---------- Weekly review ----------

// trades: [{ ticker, pnl (whole-trade P&L incl. partials), forecast_id? }]
// forecasts: [{ id, ticker, status }]   missedCount: number
export function buildReview({ weekLabel, trades, forecasts = [], missedCount = 0 }) {
  const n = trades.length
  const wins = trades.filter(t => t.pnl > 0).length
  const losses = trades.filter(t => t.pnl < 0).length
  const breakeven = n - wins - losses
  const net = trades.reduce((s, t) => s + t.pnl, 0)
  const sorted = [...trades].sort((a, b) => b.pnl - a.pnl)
  const best = n ? sorted[0] : null
  const worst = n ? sorted[sorted.length - 1] : null
  const approved = forecasts.filter(f => f.status === 'approved')
  const approvedIds = new Set(approved.map(f => f.id))
  const takenIds = new Set(trades.map(t => t.forecast_id).filter(id => id && approvedIds.has(id)))
  const forecastWins = trades.filter(t => t.forecast_id && approvedIds.has(t.forecast_id) && t.pnl > 0).length
  return {
    weekLabel, n, wins, losses, breakeven, net,
    winRate: n ? (wins / n) * 100 : null,
    best, worst,
    forecastCount: approved.length, forecastTaken: takenIds.size, forecastWins,
    missedCount,
  }
}

// "2W / 2L / 1 breakeven": the parts always add up to the trade count.
const record = (r, compact = false) =>
  [`${r.wins}W`, `${r.losses}L`, r.breakeven > 0 ? `${r.breakeven} breakeven` : null].filter(Boolean).join(compact ? '/' : ' / ')

export function formatReviewTelegram(r) {
  if (r.n === 0) return `📓 WEEK IN REVIEW — ${r.weekLabel}\n\nNo closed trades this week. Sitting out is a position too.\n\n⚠️ ${DISCLAIMER_REVIEW}`
  const lines = [
    `📓 WEEK IN REVIEW — ${r.weekLabel}`,
    '',
    `Closed trades: ${r.n}  (${record(r)})`,
    `Win rate: ${r.winRate.toFixed(0)}%`,
    `Net P&L: ${usd(r.net, true)}`,
  ]
  if (r.best && r.n > 1) lines.push(`Best: ${r.best.ticker} ${usd(r.best.pnl, true)}`, `Worst: ${r.worst.ticker} ${usd(r.worst.pnl, true)}`)
  else if (r.best) lines.push(`Trade: ${r.best.ticker} ${usd(r.best.pnl, true)}`)
  if (r.forecastCount > 0) lines.push('', `Forecast vs taken: ${r.forecastTaken} of ${r.forecastCount} watchlist ideas traded${r.forecastTaken ? `, ${r.forecastWins} profitable` : ''}`)
  if (r.missedCount > 0) lines.push(`Setups I logged as missed: ${r.missedCount}`)
  lines.push('', `⚠️ ${DISCLAIMER_REVIEW}`)
  return lines.join('\n')
}

export function formatReviewX(r) {
  if (r.n === 0) return [`Week in review (${r.weekLabel}): no closed trades. Sitting out is a position too.\n\nNot advice.`]
  const first = [
    `Week in review (${r.weekLabel})`,
    `${r.n} closed (${record(r, true)}) · win rate ${r.winRate.toFixed(0)}% · net ${usd(r.net, true)}`,
  ]
  if (r.best && r.n > 1) first.push(`Best $${r.best.ticker} ${usd(r.best.pnl, true)}, worst $${r.worst.ticker} ${usd(r.worst.pnl, true)}`)
  if (r.forecastCount > 0) first.push(`Watchlist ideas traded: ${r.forecastTaken}/${r.forecastCount}`)
  return [
    first.join('\n'),
    "My own journal, not signals or advice. I'm not a registered advisor. Past results don't predict future results.",
  ]
}
