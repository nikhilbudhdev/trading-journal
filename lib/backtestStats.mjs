// Backtests are scored in R only: risk is always 1R, and a closed trade stores what it returned
// (+2.5 = made two and a half times the risk, -1 = full loss, 0 = break even).

export const parseR = (value) => {
  if (value === null || value === undefined || String(value).trim() === '') return null
  const n = Number(String(value).trim().replace(/r$/i, ''))
  return Number.isFinite(n) ? n : null
}

const round = (n) => Math.round(n * 100) / 100

export const formatR = (value) => {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const n = round(value)
  return `${n > 0 ? '+' : ''}${n}R`
}

// Returns the problem as a sentence, or null when the entry can be saved.
export const validateBacktest = ({ ticker, entry_date, exit_date, result_r, planned_r }) => {
  if (!String(ticker || '').trim()) return 'Enter a ticker.'
  if (!entry_date) return 'Enter the entry date from the chart.'
  const hasResult = String(result_r ?? '').trim() !== ''
  if (hasResult && parseR(result_r) === null) return 'Result must be a number of R, such as 2.5 or -1.'
  if (String(planned_r ?? '').trim() !== '' && !(parseR(planned_r) > 0)) return 'Planned reward must be a number above 0.'
  if (hasResult && !exit_date) return 'Enter the exit date for a closed trade.'
  if (!hasResult && exit_date) return 'Enter the result in R, or clear the exit date to leave the trade open.'
  if (exit_date && exit_date < entry_date) return 'The exit date is before the entry date.'
  return null
}

export const closedInOrder = (rows) => rows
  .filter(r => r.status === 'closed' && r.exit_date && parseR(r.result_r) !== null)
  .sort((a, b) => a.exit_date.localeCompare(b.exit_date) || String(a.created_at || '').localeCompare(String(b.created_at || '')))

export const summarize = (rows) => {
  const trades = closedInOrder(rows)
  let total = 0, peak = 0, maxDrawdown = 0, run = 0, bestRun = 0, grossWin = 0, grossLoss = 0, wins = 0, losses = 0
  let streak = 0, streakWin = null
  const byDay = {}
  const curve = trades.map((t, i) => {
    const r = parseR(t.result_r)
    total += r
    peak = Math.max(peak, total)
    maxDrawdown = Math.max(maxDrawdown, peak - total)
    if (r > 0) { wins += 1; grossWin += r; run += 1; bestRun = Math.max(bestRun, run) }
    if (r < 0) { losses += 1; grossLoss -= r; run = 0 }
    // Break-even trades neither extend nor end a streak.
    if (r !== 0) {
      if (streakWin === (r > 0)) streak += 1
      else { streakWin = r > 0; streak = 1 }
    }
    const day = byDay[t.exit_date] || (byDay[t.exit_date] = { r: 0, n: 0, rows: [] })
    day.r += r; day.n += 1; day.rows.push(t)
    return { i: i + 1, total: round(total) }
  })
  const days = Object.entries(byDay).sort((a, b) => a[1].r - b[1].r)
  const n = trades.length
  return {
    n, wins, losses, breakeven: n - wins - losses,
    total: round(total),
    winRate: n ? (wins / n) * 100 : null,
    avgWin: wins ? grossWin / wins : 0,
    avgLoss: losses ? grossLoss / losses : 0,
    expectancy: n ? total / n : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : null),
    maxDrawdown: round(maxDrawdown),
    streak, streakWin, bestRun,
    bestDay: days.length && days[days.length - 1][1].r > 0 ? days[days.length - 1] : null,
    worstDay: days.length && days[0][1].r < 0 ? days[0] : null,
    byDay, curve,
  }
}

export const breakdown = (rows, keyOf) => {
  const groups = {}
  closedInOrder(rows).forEach(t => {
    const name = keyOf(t) || 'Not set'
    const r = parseR(t.result_r)
    const g = groups[name] || (groups[name] = { name, n: 0, wins: 0, r: 0 })
    g.n += 1; g.r += r
    if (r > 0) g.wins += 1
  })
  return Object.values(groups).map(g => ({ ...g, r: round(g.r) })).sort((a, b) => b.r - a.r)
}

export const BACKTEST_CSV_COLUMNS = ['ticker', 'position_side', 'option_type', 'entry_date', 'exit_date', 'status', 'planned_r', 'result_r', 'forecast_url', 'entry_url', 'exit_url', 'notes', 'journal_notes']

// Below this many closed trades a ticker's figures are mostly luck, so the dashboard says so.
export const SMALL_SAMPLE = 10

// One line per ticker, best first. Average R is the default order because it does not
// favour a ticker just for having been tested more often.
export const tickerRanking = (rows, sortBy = 'expectancy') => {
  const names = [...new Set(closedInOrder(rows).map(t => t.ticker))]
  return names.map(ticker => {
    const s = summarize(rows.filter(t => t.ticker === ticker))
    return { ticker, n: s.n, winRate: s.winRate, expectancy: s.expectancy, total: s.total, profitFactor: s.profitFactor, maxDrawdown: s.maxDrawdown, small: s.n < SMALL_SAMPLE }
  }).sort((a, b) => {
    // Less drawdown is better; for everything else bigger is better.
    const diff = sortBy === 'maxDrawdown' ? a.maxDrawdown - b.maxDrawdown : (b[sortBy] ?? -Infinity) - (a[sortBy] ?? -Infinity)
    return (Number.isNaN(diff) ? 0 : diff) || b.n - a.n || a.ticker.localeCompare(b.ticker)
  })
}
