'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine } from 'recharts'
import { supabase } from '../../lib/supabase'
import { isHttpUrl, holdDuration, formatDateOnly } from '../../lib/tradeReview'
import { toCsv, downloadCsv } from '../../lib/exportTrades'
import { parseR, formatR, validateBacktest, summarize, breakdown, tickerRanking, SMALL_SAMPLE, BACKTEST_CSV_COLUMNS } from '../../lib/backtestStats.mjs'

const TABLE = 'options_backtest_trades'

const EMPTY = { ticker: '', position_side: 'long', option_type: 'call', entry_date: '', exit_date: '', planned_r: '', result_r: '', forecast_url: '', entry_url: '', exit_url: '', notes: '' }

const INPUT = 'w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400'
const BUTTON = 'px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors text-sm'
const PRIMARY = 'px-5 py-2.5 rounded-lg font-semibold bg-brand-600 hover:bg-brand-500 text-white disabled:bg-zinc-700 disabled:cursor-not-allowed'
const CARD = 'bg-zinc-950 border border-zinc-800 rounded-xl p-5'

const tone = (n) => (n > 0 ? 'text-emerald-400' : n < 0 ? 'text-red-400' : 'text-slate-300')
const longDate = (key) => new Date(key + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })

// Text box to database value: blank becomes null.
const toRow = (form) => {
  const text = (v) => String(v || '').trim() || null
  const result = parseR(form.result_r)
  return {
    ticker: form.ticker.trim().toUpperCase(),
    position_side: form.position_side || null,
    option_type: form.option_type || null,
    entry_date: form.entry_date,
    exit_date: form.exit_date || null,
    planned_r: parseR(form.planned_r),
    result_r: result,
    status: result === null ? 'open' : 'closed',
    forecast_url: text(form.forecast_url),
    entry_url: text(form.entry_url),
    exit_url: text(form.exit_url),
    notes: text(form.notes),
  }
}

const toForm = (row) => Object.fromEntries(Object.keys(EMPTY).map(k => [k, row[k] === null || row[k] === undefined ? '' : String(row[k])]))

const useBacktests = () => {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const reload = useCallback(async () => {
    const { data, error: err } = await supabase.from(TABLE).select('*').order('entry_date', { ascending: false }).order('created_at', { ascending: false }).limit(3000)
    setError(err ? err.message : '')
    setRows(data || [])
    setLoading(false)
  }, [])
  useEffect(() => { reload() }, [reload])
  return { rows, loading, error, reload }
}

const Page = ({ title, onBack, wide, actions, children }) => (
  <div className="min-h-screen bg-black text-slate-100 p-6 md:p-8">
    <div className={`${wide ? 'max-w-6xl' : 'max-w-2xl'} mx-auto`}>
      <button onClick={onBack} className={`${BUTTON} mb-6`}>← Back to Menu</button>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
        <div>
          <p className="text-sm font-semibold text-brand-400">Backtesting · not live trades</p>
          <h1 className="text-3xl font-bold">{title}</h1>
        </div>
        {actions}
      </div>
      {children}
    </div>
  </div>
)

const Field = ({ label, hint, children }) => (
  <label className="block text-sm font-medium text-zinc-400">
    <span className="block mb-2">{label}</span>
    {children}
    {hint && <span className="block mt-1 text-xs font-normal text-slate-500">{hint}</span>}
  </label>
)

const ResultInput = ({ value, onChange }) => (
  <Field label="Result (R)" hint="What you made against 1R of risk. A full loss is -1, break even is 0.">
    <input className={INPUT} inputMode="text" value={value} onChange={e => onChange(e.target.value)} placeholder="e.g. 2.5 or -1" />
    <span className="flex flex-wrap gap-2 mt-2">
      {['-1', '0', '1', '1.5', '2', '3'].map(v => (
        <button key={v} type="button" onClick={() => onChange(v)} aria-pressed={value === v}
          className={`px-3 py-1 rounded-lg border text-xs ${value === v ? 'bg-brand-600 border-brand-500 text-white' : 'border-zinc-700 text-slate-300 hover:border-slate-500'}`}>{formatR(Number(v))}</button>
      ))}
    </span>
  </Field>
)

const TradeFields = ({ form, set }) => {
  const input = (key, props) => <input className={INPUT} value={form[key]} onChange={e => set(key, e.target.value)} {...props} />
  const select = (key, options) => (
    <select className={INPUT} value={form[key]} onChange={e => set(key, e.target.value)}>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  )
  return (
    <>
      <Field label="Ticker Symbol">{input('ticker', { placeholder: 'e.g., AAPL' })}</Field>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="Option Type">{select('option_type', [['call', 'Call'], ['put', 'Put']])}</Field>
        <Field label="Position">{select('position_side', [['long', 'Long (Buy)'], ['short', 'Short (Sell)']])}</Field>
        <Field label="Entry date (on the chart)">{input('entry_date', { type: 'date' })}</Field>
        <Field label="Planned reward (R, optional)" hint="Your target against 1R of risk.">{input('planned_r', { inputMode: 'decimal', placeholder: 'e.g. 3' })}</Field>
      </div>
      <Field label="Higher timeframe snapshot, TradingView URL (Optional)">{input('forecast_url', { type: 'url', placeholder: 'https://tradingview.com/chart/...' })}</Field>
      <Field label="Trade timeframe snapshot, TradingView URL (Optional)">{input('entry_url', { type: 'url', placeholder: 'https://tradingview.com/chart/...' })}</Field>
      <Field label="Notes (Optional)">
        <textarea className={INPUT} rows={4} value={form.notes} onChange={e => set('notes', e.target.value)} placeholder="Trade setup, reasons, strategy..." />
      </Field>
    </>
  )
}

const ExitFields = ({ form, set }) => (
  <>
    <ResultInput value={form.result_r} onChange={v => set('result_r', v)} />
    <div className="grid sm:grid-cols-2 gap-4">
      <Field label="Exit date (on the chart)">
        <input className={INPUT} type="date" value={form.exit_date} min={form.entry_date || undefined} onChange={e => set('exit_date', e.target.value)} />
      </Field>
      <Field label="Exit TradingView URL (Optional)">
        <input className={INPUT} type="url" value={form.exit_url} onChange={e => set('exit_url', e.target.value)} placeholder="https://tradingview.com/chart/..." />
      </Field>
    </div>
  </>
)

export const BacktestNewView = ({ onBack, onViewTrades }) => {
  const [form, setForm] = useState(EMPTY)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState(null)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const submit = async (e) => {
    e.preventDefault()
    const problem = validateBacktest(form)
    if (problem) return setMessage({ bad: true, text: problem })
    setSaving(true)
    setMessage(null)
    const { error } = await supabase.from(TABLE).insert([toRow(form)])
    setSaving(false)
    if (error) return setMessage({ bad: true, text: `Not saved: ${error.message}` })
    // Keep the date so a run through one period of the chart needs less typing.
    setMessage({ text: `${form.ticker.trim().toUpperCase()} saved${parseR(form.result_r) === null ? ' as open' : ` at ${formatR(parseR(form.result_r))}`}. Ready for the next one.` })
    setForm({ ...EMPTY, entry_date: form.entry_date })
    window.scrollTo({ top: 0 })
  }

  return (
    <Page title="Log Backtest Trade" onBack={onBack} actions={<button onClick={onViewTrades} className={BUTTON}>View backtest trades</button>}>
      {message && !message.bad && <p role="status" className="mb-5 p-3 rounded-lg border bg-emerald-900/20 text-emerald-300 border-emerald-800 text-sm">{message.text}</p>}
      <form onSubmit={submit} noValidate className="space-y-5 bg-zinc-900 border border-zinc-800 p-6 rounded-lg">
        <TradeFields form={form} set={set} />
        <fieldset className="border-t border-zinc-800 pt-5 space-y-4">
          <legend className="text-sm font-semibold text-slate-200 pr-2">Outcome</legend>
          <p className="text-xs text-slate-500">Fill these in if you already know how it ended. Leave them empty to close it later.</p>
          <ExitFields form={form} set={set} />
        </fieldset>
        {message?.bad && <p role="alert" className="text-sm text-red-400">{message.text}</p>}
        <button type="submit" disabled={saving} className={`${PRIMARY} w-full`}>{saving ? 'Saving…' : 'Save backtest trade'}</button>
      </form>
    </Page>
  )
}

const Link = ({ url, label }) => {
  const value = String(url || '').trim()
  if (!value) return <span className="text-slate-600">No {label.toLowerCase()} link</span>
  if (!isHttpUrl(value)) return <span className="text-slate-500">{value} (not a valid link)</span>
  return <a href={value} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 underline">{label} chart</a>
}

const TradeDetail = ({ trade, onClose, onChanged }) => {
  const [mode, setMode] = useState(trade.status === 'open' ? 'close' : 'view')
  const [form, setForm] = useState(() => toForm(trade))
  const [review, setReview] = useState(trade.journal_notes || '')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null)
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))

  const write = async (values, done) => {
    setBusy(true)
    setMessage(null)
    const { data, error } = await supabase.from(TABLE).update({ ...values, updated_at: new Date().toISOString() }).eq('id', trade.id).select()
    setBusy(false)
    if (error || !data?.length) return setMessage({ bad: true, text: error ? `Not saved: ${error.message}` : 'Nothing was saved. Sign in again and retry.' })
    await onChanged()
    setMessage({ text: done })
    setMode('view')
  }

  const save = (e) => {
    e.preventDefault()
    if (mode === 'close' && parseR(form.result_r) === null) return setMessage({ bad: true, text: 'Enter the result in R to close this trade.' })
    const problem = validateBacktest(form)
    if (problem) return setMessage({ bad: true, text: problem })
    write(toRow(form), mode === 'close' ? 'Trade closed.' : 'Changes saved.')
  }

  const remove = async () => {
    if (!window.confirm(`Delete the ${trade.ticker} backtest trade from ${formatDateOnly(trade.entry_date)}? This cannot be undone.`)) return
    setBusy(true)
    const { data, error } = await supabase.from(TABLE).delete().eq('id', trade.id).select()
    setBusy(false)
    if (error || !data?.length) return setMessage({ bad: true, text: error ? `Not deleted: ${error.message}` : 'Nothing was deleted. Sign in again and retry.' })
    onClose()
    await onChanged()
  }

  const r = parseR(trade.result_r)
  return (
    <section aria-label={`${trade.ticker} backtest trade`} className={`${CARD} mt-5`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="display-md text-2xl text-white">{trade.ticker} <span className={tone(r)}>{trade.status === 'open' ? 'Open' : formatR(r)}</span></h2>
        <button onClick={onClose} className="text-sm text-slate-400 hover:text-white">Close panel</button>
      </div>
      <p className="text-sm text-slate-400 mt-1">
        {[trade.position_side, trade.option_type].filter(Boolean).join(', ')}
        {'. '}Entered {formatDateOnly(trade.entry_date)}
        {trade.exit_date && `, exited ${formatDateOnly(trade.exit_date)} (${holdDuration(trade.entry_date, trade.exit_date + 'T12:00:00')})`}
        {trade.planned_r !== null && `. Planned ${formatR(parseR(trade.planned_r))}`}
      </p>
      <div className="flex flex-wrap gap-4 text-sm mt-3">
        <Link url={trade.forecast_url} label="Higher timeframe" />
        <Link url={trade.entry_url} label="Trade timeframe" />
        <Link url={trade.exit_url} label="Exit" />
      </div>
      {trade.notes && <p className="text-sm text-slate-300 mt-3 whitespace-pre-wrap">{trade.notes}</p>}

      <div className="flex flex-wrap gap-2 mt-4">
        {mode === 'view' ? (
          <>
            <button onClick={() => { setForm(toForm(trade)); setMode('edit') }} className={BUTTON}>Edit trade</button>
            <button onClick={remove} disabled={busy} className={`${BUTTON} text-red-400`}>Delete</button>
          </>
        ) : trade.status === 'open' && mode === 'close' ? (
          <>
            <button onClick={() => setMode('edit')} className={BUTTON}>Edit entry details</button>
            <button onClick={remove} disabled={busy} className={`${BUTTON} text-red-400`}>Delete</button>
          </>
        ) : null}
      </div>

      {mode !== 'view' && (
        <form onSubmit={save} noValidate className="space-y-4 mt-4 border-t border-zinc-800 pt-4">
          <h3 className="font-semibold text-slate-200">{mode === 'close' ? 'Close this trade' : 'Edit trade'}</h3>
          {mode === 'edit' && <TradeFields form={form} set={set} />}
          <ExitFields form={form} set={set} />
          <div className="flex gap-2">
            <button type="submit" disabled={busy} className={PRIMARY}>{busy ? 'Saving…' : mode === 'close' ? 'Close trade' : 'Save changes'}</button>
            {mode === 'edit' && <button type="button" onClick={() => setMode(trade.status === 'open' ? 'close' : 'view')} className={BUTTON}>Cancel</button>}
          </div>
        </form>
      )}
      {message && <p role="status" className={`text-sm mt-3 ${message.bad ? 'text-red-400' : 'text-emerald-400'}`}>{message.text}</p>}

      <div className="mt-5 border-t border-zinc-800 pt-4">
        <Field label="Self-review">
          <textarea className={INPUT} rows={3} value={review} onChange={e => setReview(e.target.value)} placeholder="What did this trade teach you?" />
        </Field>
        <button onClick={() => write({ journal_notes: review.trim() || null, journal_reviewed_at: review.trim() ? new Date().toISOString() : null }, 'Review saved.')}
          disabled={busy || review === (trade.journal_notes || '')} className={`${BUTTON} mt-2 disabled:opacity-40`}>Save review</button>
      </div>
    </section>
  )
}

export const BacktestTradesView = ({ onBack, onNew }) => {
  const { rows, loading, error, reload } = useBacktests()
  const [status, setStatus] = useState('all')
  const [ticker, setTicker] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [selectedId, setSelectedId] = useState(null)

  const shown = rows.filter(r =>
    (status === 'all' || r.status === status) &&
    (!ticker || r.ticker.includes(ticker.trim().toUpperCase())) &&
    (!from || r.entry_date >= from) &&
    (!to || r.entry_date <= to))
  const selected = rows.find(r => r.id === selectedId)
  const stats = summarize(shown)

  return (
    <Page title="Backtest Trades" wide onBack={onBack} actions={
      <div className="flex gap-2">
        <button onClick={() => downloadCsv('backtest-trades.csv', toCsv(shown, BACKTEST_CSV_COLUMNS))} disabled={!shown.length} className={`${BUTTON} disabled:opacity-40`}>Export CSV</button>
        <button onClick={onNew} className={PRIMARY}>+ Log backtest trade</button>
      </div>
    }>
      {error && <p role="alert" className="text-sm text-red-400 mb-4">Could not load backtests: {error}</p>}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <Field label="Status">
          <select className={INPUT} value={status} onChange={e => setStatus(e.target.value)}>
            <option value="all">All</option><option value="open">Open</option><option value="closed">Closed</option>
          </select>
        </Field>
        <Field label="Ticker"><input className={INPUT} value={ticker} onChange={e => setTicker(e.target.value)} placeholder="Any" /></Field>
        <Field label="Entered from"><input className={INPUT} type="date" value={from} onChange={e => setFrom(e.target.value)} /></Field>
        <Field label="Entered to"><input className={INPUT} type="date" value={to} onChange={e => setTo(e.target.value)} /></Field>
      </div>
      <p className="text-sm text-slate-400 mb-3">{shown.length} trades · {stats.n} closed · <span className={tone(stats.total)}>{formatR(stats.total)}</span></p>

      {loading ? <p className="text-slate-400">Loading…</p> : shown.length === 0 ? (
        <p className="text-slate-400">{rows.length ? 'No trades match these filters.' : 'No backtest trades yet. Log your first one.'}</p>
      ) : (
        <div className="overflow-x-auto border border-zinc-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-zinc-950 text-slate-400 text-left">
              <tr>{['Entry date', 'Ticker', 'Type', 'Exit date', 'Planned', 'Result', ''].map((h, i) => <th key={i} className="p-3 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map(t => (
                <tr key={t.id} className={`border-t border-zinc-800 ${t.id === selectedId ? 'bg-zinc-900' : ''}`}>
                  <td className="p-3 whitespace-nowrap">{formatDateOnly(t.entry_date)}</td>
                  <td className="p-3 font-semibold text-white">{t.ticker}</td>
                  <td className="p-3 whitespace-nowrap">{[t.position_side, t.option_type].filter(Boolean).join(' ')}</td>
                  <td className="p-3 whitespace-nowrap">{t.exit_date ? formatDateOnly(t.exit_date) : '—'}</td>
                  <td className="p-3">{t.planned_r === null ? '—' : formatR(parseR(t.planned_r))}</td>
                  <td className={`p-3 font-semibold ${tone(parseR(t.result_r))}`}>{t.status === 'open' ? 'Open' : formatR(parseR(t.result_r))}</td>
                  <td className="p-3 text-right">
                    <button onClick={() => setSelectedId(t.id === selectedId ? null : t.id)} aria-expanded={t.id === selectedId}
                      className="text-brand-400 hover:underline whitespace-nowrap">{t.status === 'open' ? 'Close out' : 'Open details'}</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {selected && <TradeDetail key={selected.id} trade={selected} onClose={() => setSelectedId(null)} onChanged={reload} />}
    </Page>
  )
}

const Stat = ({ label, value, className = 'text-white', sub }) => (
  <div className={CARD}>
    <p className="text-sm text-slate-400">{label}</p>
    <p className={`display-md text-2xl xl:text-3xl mt-1 tabular-nums ${className}`}>{value}</p>
    {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
  </div>
)

const RANK_COLUMNS = [
  ['n', 'Trades'],
  ['winRate', 'Win rate'],
  ['expectancy', 'Average R'],
  ['total', 'Total R'],
  ['profitFactor', 'Profit factor'],
  ['maxDrawdown', 'Drawdown'],
]
const factor = (v) => (v === null ? '—' : v === Infinity ? '∞' : v.toFixed(2))

const TickerRanking = ({ rows, selected, onSelect }) => {
  const [sortBy, setSortBy] = useState('expectancy')
  const ranked = tickerRanking(rows, sortBy)
  return (
    <section aria-label="Ticker ranking" className={CARD}>
      <h2 className="display-md text-2xl text-white">Ticker ranking</h2>
      <p className="text-sm text-slate-400 mt-1">Best first. Press a column to sort by it, or a ticker to show only its results.</p>
      <div className="overflow-x-auto mt-3">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-zinc-800 text-slate-400">
              <th className="py-2 pr-3 text-left font-medium">Ticker</th>
              {RANK_COLUMNS.map(([key, label]) => (
                <th key={key} aria-sort={sortBy === key ? (key === 'maxDrawdown' ? 'ascending' : 'descending') : undefined} className="py-2 pl-3 text-right font-medium whitespace-nowrap">
                  <button onClick={() => setSortBy(key)} className={sortBy === key ? 'text-brand-400 font-semibold' : 'hover:text-white'}>{label}</button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ranked.map(t => (
              <tr key={t.ticker} className={`border-b border-zinc-800 last:border-b-0 ${selected === t.ticker ? 'bg-zinc-900' : ''}`}>
                <td className="py-2.5 pr-3 whitespace-nowrap">
                  <button onClick={() => onSelect(selected === t.ticker ? '' : t.ticker)} aria-pressed={selected === t.ticker} className="font-semibold text-white underline decoration-zinc-700 hover:decoration-current">{t.ticker}</button>
                  {t.small && <span className="ml-2 text-xs text-slate-500">few trades</span>}
                </td>
                <td className="py-2.5 pl-3 text-right tabular-nums">{t.n}</td>
                <td className="py-2.5 pl-3 text-right tabular-nums">{Math.round(t.winRate)}%</td>
                <td className={`py-2.5 pl-3 text-right tabular-nums font-semibold ${tone(t.expectancy)}`}>{formatR(t.expectancy)}</td>
                <td className={`py-2.5 pl-3 text-right tabular-nums ${tone(t.total)}`}>{formatR(t.total)}</td>
                <td className="py-2.5 pl-3 text-right tabular-nums">{factor(t.profitFactor)}</td>
                <td className="py-2.5 pl-3 text-right tabular-nums">{formatR(-t.maxDrawdown)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ranked.some(t => t.small) && <p className="text-xs text-slate-500 mt-2">“Few trades” means under {SMALL_SAMPLE} closed trades. Test those more before relying on them.</p>}
    </section>
  )
}

export const BacktestDashboardView = ({ onBack, onViewTrades }) => {
  const { rows, loading, error } = useBacktests()
  const [cursor, setCursor] = useState(null)
  const [selectedDay, setSelectedDay] = useState(null)
  const [ticker, setTicker] = useState('')

  const tickers = useMemo(() => [...new Set(rows.filter(r => r.status === 'closed').map(r => r.ticker))].sort(), [rows])
  const picked = useMemo(() => (ticker ? rows.filter(r => r.ticker === ticker) : rows), [rows, ticker])
  const stats = useMemo(() => summarize(picked), [picked])
  const chooseTicker = (next) => { setTicker(next); setCursor(null); setSelectedDay(null) }
  // Backtests sit in the past, so open on the month of the latest exit instead of today.
  const latest = Object.keys(stats.byDay).sort().pop()
  const month = cursor || (latest ? new Date(latest + 'T00:00:00') : new Date())
  const y = month.getFullYear(), mo = month.getMonth()
  const prefix = `${y}-${String(mo + 1).padStart(2, '0')}`
  const monthRows = picked.filter(r => r.exit_date?.startsWith(prefix))
  const monthStats = summarize(monthRows)
  const monthName = month.toLocaleString('en-US', { month: 'long', year: 'numeric' })
  const maxAbs = Math.max(1, ...Object.entries(stats.byDay).filter(([k]) => k.startsWith(prefix)).map(([, v]) => Math.abs(v.r)))
  const shade = (r) => {
    const a = (0.12 + 0.38 * Math.min(1, Math.abs(r) / maxAbs)).toFixed(2)
    return r > 0 ? `rgba(45,212,160,${a})` : r < 0 ? `rgba(255,107,122,${a})` : 'rgba(148,163,184,0.18)'
  }
  const cells = [...Array(new Date(y, mo, 1).getDay()).fill(null), ...Array.from({ length: new Date(y, mo + 1, 0).getDate() }, (_, i) => i + 1)]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))
  const keyOf = (day) => `${prefix}-${String(day).padStart(2, '0')}`
  const move = (delta) => { setCursor(new Date(y, mo + delta, 1)); setSelectedDay(null) }
  const groups = breakdown(picked, t => [t.position_side, t.option_type].filter(Boolean).join(' '))
  const groupMax = Math.max(1, ...groups.map(g => Math.abs(g.r)))
  const open = picked.filter(r => r.status === 'open').length

  return (
    <Page title="Backtest Dashboard" wide onBack={onBack} actions={<button onClick={onViewTrades} className={BUTTON}>View backtest trades{open ? ` (${open} open)` : ''}</button>}>
      {error && <p role="alert" className="text-sm text-red-400 mb-4">Could not load backtests: {error}</p>}
      {loading ? <p className="text-slate-400">Loading…</p> : stats.n === 0 ? (
        <p className="text-slate-400">Close a backtest trade and your results appear here.</p>
      ) : (
        <div className="space-y-5">
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-sm text-slate-400">
              <span className="block mb-1">Show results for</span>
              <select value={ticker} onChange={e => chooseTicker(e.target.value)} className="bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-slate-100 min-w-48">
                <option value="">All tickers</option>
                {tickers.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
            {ticker && <button onClick={() => chooseTicker('')} className={BUTTON}>Show all tickers</button>}
          </div>

          <TickerRanking rows={rows} selected={ticker} onSelect={chooseTicker} />

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Total" value={formatR(stats.total)} className={tone(stats.total)} sub={`${stats.n} closed trades`} />
            <Stat label="Expectancy per trade" value={formatR(stats.expectancy)} className={tone(stats.expectancy)} sub="Average result of one trade" />
            <Stat label="Win rate" value={`${stats.winRate.toFixed(1)}%`} sub={`${stats.wins} wins, ${stats.losses} losses, ${stats.breakeven} break even`} />
            <Stat label="Profit factor" value={stats.profitFactor === null ? '—' : stats.profitFactor === Infinity ? '∞' : stats.profitFactor.toFixed(2)} />
            <Stat label="Average win / loss" value={`${formatR(stats.avgWin)} / ${formatR(-stats.avgLoss)}`} />
            <Stat label="Max drawdown" value={formatR(-stats.maxDrawdown)} className={stats.maxDrawdown ? 'text-red-400' : 'text-white'} sub="Biggest fall from a peak" />
            <Stat label="Current streak" value={stats.streak ? `${stats.streak} ${stats.streakWin ? 'W' : 'L'}` : '—'} sub={`Best win streak: ${stats.bestRun}`} />
            <Stat label="Best / worst day" value={`${formatR(stats.bestDay?.[1].r)} / ${formatR(stats.worstDay?.[1].r)}`} />
          </div>

          <section aria-label="Results calendar" className={CARD}>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 className="display-md text-2xl text-white">{monthName} <span className={tone(monthStats.total)}>{formatR(monthStats.total)}</span></h2>
              <div className="flex gap-2 items-center">
                <button aria-label="Previous month" onClick={() => move(-1)} className={BUTTON}>←</button>
                <input type="month" aria-label="Jump to month" value={prefix} onChange={e => { if (e.target.value) { setCursor(new Date(e.target.value + '-01T00:00:00')); setSelectedDay(null) } }}
                  className="bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-sm text-slate-100" />
                <button aria-label="Next month" onClick={() => move(1)} className={BUTTON}>→</button>
              </div>
            </div>
            <div className="grid grid-cols-8 gap-1 text-sm text-slate-400 mb-1">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Week'].map(d => <div key={d} className="px-1">{d}</div>)}
            </div>
            <div className="space-y-1">
              {weeks.map((w, wi) => {
                const wk = w.filter(Boolean).reduce((a, day) => { const v = stats.byDay[keyOf(day)]; return v ? { r: a.r + v.r, n: a.n + v.n } : a }, { r: 0, n: 0 })
                return (
                  <div key={wi} className="grid grid-cols-8 gap-1">
                    {w.map((day, di) => {
                      const v = day && stats.byDay[keyOf(day)]
                      if (!v) return <div key={di} className="h-[72px] rounded-lg p-1.5 text-xs text-slate-500">{day}</div>
                      const k = keyOf(day)
                      return (
                        <button key={di} type="button" onClick={() => setSelectedDay(selectedDay === k ? null : k)} aria-pressed={selectedDay === k}
                          aria-label={`${k}: ${v.n} trades, ${formatR(v.r)}`} style={{ background: shade(v.r) }}
                          className={`min-w-0 overflow-hidden h-[72px] rounded-lg p-1.5 text-left flex flex-col justify-between hover:brightness-110 ${selectedDay === k ? 'ring-2 ring-brand-400' : ''}`}>
                          <span className="text-xs text-slate-400">{day}</span>
                          <span className="display-md text-base sm:text-lg text-white whitespace-nowrap">{formatR(v.r)}</span>
                        </button>
                      )
                    })}
                    <div className="min-w-0 overflow-hidden h-[72px] rounded-lg p-1.5 border border-zinc-800 flex flex-col justify-end">
                      {wk.n > 0 && <><p className={`display-md text-base ${tone(wk.r)}`}>{formatR(wk.r)}</p><p className="text-[11px] text-slate-400">{wk.n} {wk.n === 1 ? 'trade' : 'trades'}</p></>}
                    </div>
                  </div>
                )
              })}
            </div>
            {selectedDay && stats.byDay[selectedDay] && (
              <div className="mt-4 border-t border-zinc-800 pt-3">
                <h3 className="font-semibold text-slate-200 mb-2">{longDate(selectedDay)}</h3>
                <ul>
                  {stats.byDay[selectedDay].rows.map(t => (
                    <li key={t.id} className="flex flex-wrap justify-between gap-2 py-2 text-sm border-t border-zinc-800 first:border-t-0">
                      <span>{t.ticker} <span className="text-slate-500">{[t.position_side, t.option_type].filter(Boolean).join(' ')}</span></span>
                      <span className="flex gap-4">
                        <Link url={t.forecast_url} label="Higher timeframe" /><Link url={t.entry_url} label="Trade timeframe" /><Link url={t.exit_url} label="Exit" />
                        <span className={tone(parseR(t.result_r))}>{formatR(parseR(t.result_r))}</span>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          <section className={CARD}>
            <h2 className="display-md text-2xl text-white">Cumulative R</h2>
            <div className="h-64 mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={[{ i: 0, total: 0 }, ...stats.curve]} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                  <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                  <XAxis dataKey="i" tick={{ fill: 'var(--chart-text)', fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: 'var(--chart-text)', fontSize: 12 }} axisLine={false} tickLine={false} tickFormatter={v => `${v}R`} width={50} />
                  <ReferenceLine y={0} stroke="var(--chart-axis)" />
                  <Tooltip contentStyle={{ background: 'var(--chart-tip)', border: '1px solid var(--chart-border)', borderRadius: 4 }} labelFormatter={v => `Trade ${v}`} formatter={v => [formatR(v), 'Total']} />
                  <Line type="monotone" dataKey="total" stroke="var(--chart-line)" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className={CARD}>
            <h2 className="display-md text-2xl text-white">Calls and puts</h2>
            <div className="grid grid-cols-[120px_1fr_56px_72px_72px] gap-3 text-xs text-slate-500 pb-2 mt-4 border-b border-zinc-800">
              <span>Position</span><span /><span className="text-right">Trades</span><span className="text-right">Win rate</span><span className="text-right">Total</span>
            </div>
            <ul className="ruled">
              {groups.map(g => (
                <li key={g.name} className="grid grid-cols-[120px_1fr_56px_72px_72px] gap-3 items-center py-2.5 text-sm">
                  <span className="font-semibold text-white truncate capitalize">{g.name}</span>
                  <span className="h-2 bg-zinc-900 rounded overflow-hidden" aria-hidden="true">
                    <span className={`block h-full rounded ${g.r >= 0 ? 'bg-emerald-500' : 'bg-red-500'}`} style={{ width: `${Math.max(3, (Math.abs(g.r) / groupMax) * 100)}%` }} />
                  </span>
                  <span className="text-right text-slate-300">{g.n}</span>
                  <span className="text-right text-slate-300">{Math.round((g.wins / g.n) * 100)}%</span>
                  <span className={`text-right font-semibold ${tone(g.r)}`}>{formatR(g.r)}</span>
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </Page>
  )
}

const LESSONS_TABLE = 'options_backtest_lessons'
const LESSON_VIEWS = [['todo', 'To implement'], ['done', 'Implemented']]
const shortDate = (value) => new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export const BacktestLessonsView = ({ onBack }) => {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState('')
  const [view, setView] = useState('todo')
  const [editing, setEditing] = useState(null) // { id, text }

  const load = useCallback(async () => {
    const { data, error: err } = await supabase.from(LESSONS_TABLE).select('*').order('created_at', { ascending: false }).limit(1000)
    if (err) setError(`Could not load your lessons: ${err.message}`)
    else setRows(data || [])
    setLoading(false)
  }, [])
  useEffect(() => { load() }, [load])

  // Every write asks for the affected row back, so a silent no-op is reported instead of looking saved.
  const run = async (query) => {
    setBusy(true)
    setError('')
    const { data, error: err } = await query.select()
    setBusy(false)
    if (err || !data?.length) {
      setError(err ? `Not saved: ${err.message}` : 'Nothing was saved. Sign in again and retry.')
      return false
    }
    await load()
    return true
  }
  const table = () => supabase.from(LESSONS_TABLE)
  const change = (id, values) => run(table().update({ ...values, updated_at: new Date().toISOString() }).eq('id', id))

  const add = async (e) => {
    e.preventDefault()
    if (!draft.trim()) return
    if (await run(table().insert([{ lesson: draft.trim() }]))) { setDraft(''); setView('todo') }
  }
  const saveEdit = async (e) => {
    e.preventDefault()
    if (!editing.text.trim()) return
    if (await change(editing.id, { lesson: editing.text.trim() })) setEditing(null)
  }
  const remove = (row) => {
    if (window.confirm(`Delete this lesson? This cannot be undone.\n\n${row.lesson.slice(0, 200)}`)) run(table().delete().eq('id', row.id))
  }

  const counts = { todo: rows.filter(r => !r.implemented_at).length, done: rows.filter(r => r.implemented_at).length }
  const shown = rows.filter(r => (view === 'done') === Boolean(r.implemented_at))

  return (
    <Page title="Backtest Lessons" onBack={onBack}>
      <form onSubmit={add} className="bg-zinc-900 border border-zinc-800 p-5 rounded-lg mb-6">
        <Field label="What did you learn, or what should you change?">
          <textarea className={INPUT} rows={3} value={draft} onChange={e => setDraft(e.target.value)} placeholder="e.g. Pullback entries do better after the first correction." />
        </Field>
        <button type="submit" disabled={busy || !draft.trim()} className={`${PRIMARY} mt-3`}>Add to list</button>
      </form>

      {error && <p role="alert" className="text-sm text-red-400 mb-4">{error}</p>}

      <div className="flex gap-1 text-sm mb-3" role="group" aria-label="Which lessons to show">
        {LESSON_VIEWS.map(([key, label]) => (
          <button key={key} onClick={() => { setView(key); setEditing(null) }} aria-pressed={view === key}
            className={`px-3 py-1.5 rounded-lg border ${view === key ? 'bg-brand-600 border-brand-500 text-white' : 'border-zinc-800 text-slate-400 hover:text-white'}`}>{label} ({counts[key]})</button>
        ))}
      </div>

      {loading ? <p className="text-slate-400">Loading…</p> : shown.length === 0 ? (
        <p className="text-slate-400">{view === 'todo' ? 'Nothing waiting. Add what your next backtest shows you.' : 'Nothing marked as implemented yet.'}</p>
      ) : (
        <ul className="space-y-3">
          {shown.map(row => (
            <li key={row.id} className={CARD}>
              {editing?.id === row.id ? (
                <form onSubmit={saveEdit}>
                  <textarea aria-label="Edit lesson" autoFocus className={INPUT} rows={4} value={editing.text} onChange={e => setEditing({ id: row.id, text: e.target.value })} />
                  <div className="flex gap-2 mt-2">
                    <button type="submit" disabled={busy || !editing.text.trim()} className={PRIMARY}>Save</button>
                    <button type="button" onClick={() => setEditing(null)} className={BUTTON}>Cancel</button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="text-slate-100 whitespace-pre-wrap break-words">{row.lesson}</p>
                  <p className="text-xs text-slate-500 mt-2">Added {shortDate(row.created_at)}{row.implemented_at && `, implemented ${shortDate(row.implemented_at)}`}</p>
                  <div className="flex flex-wrap gap-2 mt-3">
                    <button disabled={busy} onClick={() => change(row.id, { implemented_at: row.implemented_at ? null : new Date().toISOString() })} className={BUTTON}>
                      {row.implemented_at ? 'Move back to list' : 'Mark implemented'}
                    </button>
                    <button onClick={() => setEditing({ id: row.id, text: row.lesson })} className={BUTTON}>Edit</button>
                    <button disabled={busy} onClick={() => remove(row)} className={`${BUTTON} text-red-400`}>Delete</button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </Page>
  )
}
