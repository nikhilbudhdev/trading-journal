// The ONE place an option's estimated outcome at a stock price is displayed.
// New Trade, Options Analyzer and Trailing Stops all render this, fed by
// estimateLeg() from lib/optionMath.mjs, so the same contract reads the same
// everywhere.

import { money as fmt } from '../../lib/format'

const money = v => fmt(v, true)
const pct = v => (v == null ? '—' : `${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(1)}%`)
const tint = v => (v >= 0 ? 'text-emerald-400' : 'text-red-400')

const Row = ({ label, children, strong }) => (
  <div className="flex items-baseline justify-between gap-3">
    <span className={`text-xs ${strong ? 'text-slate-300' : 'text-slate-500'}`}>{label}</span>
    <span className={`font-mono tabular-nums ${strong ? 'text-lg font-bold' : 'text-sm'}`}>{children}</span>
  </div>
)

export default function LegResultCard({ title, tone = 'neutral', targetPrice, leg, contracts }) {
  if (!leg) return null
  const border = tone === 'sl' ? 'border-red-500/30' : tone === 'tp' ? 'border-emerald-500/30' : 'border-amber-500/30'
  const head = tone === 'sl' ? 'text-red-400' : tone === 'tp' ? 'text-emerald-400' : 'text-amber-400'
  return (
    <div className={`bg-zinc-950 border ${border} rounded-lg p-4 space-y-2`}>
      <h3 className={`text-sm font-bold uppercase tracking-wide mb-2 ${head}`}>
        {title}{targetPrice != null && !Number.isNaN(targetPrice) ? ` · $${targetPrice}` : ''}
      </h3>
      <Row label="Stock move"><span className={tint(leg.dStock)}>{leg.dStock >= 0 ? '+' : '−'}{Math.abs(leg.dStock).toFixed(2)}</span></Row>
      <Row label="Option price (est.)">
        <span className="text-white">${leg.estPrice.toFixed(2)}</span>
        {leg.floored && <span className="text-xs font-normal text-red-400 ml-1">(worthless)</span>}
      </Row>
      <Row label="Option change"><span className={tint(leg.dOption)}>{pct(leg.pctChange)}</span></Row>
      <Row label="Price-move P&L"><span className={tint(leg.totalDollar)}>{money(leg.totalDollar)}</span></Row>
      {leg.thetaDollar !== 0 && (
        <Row label={`Theta (${leg.holdDays}d)`}><span className={tint(leg.thetaDollar)}>{money(leg.thetaDollar)}</span></Row>
      )}
      {leg.ivDollar !== 0 && (
        <Row label={`IV (${leg.ivChange > 0 ? '+' : ''}${leg.ivChange} pts)`}><span className={tint(leg.ivDollar)}>{money(leg.ivDollar)}</span></Row>
      )}
      <div className="border-t border-zinc-800 pt-2">
        <Row label={`All-in P&L (${contracts}×100)`} strong><span className={tint(leg.allInDollar)}>{money(leg.allInDollar)}</span></Row>
      </div>
      <p className="text-xs text-slate-500">{leg.model === 'black-scholes' ? 'Black-Scholes, IV held at entry level.' : 'Delta/gamma/theta estimate (add strike and expiry for Black-Scholes).'}</p>
      {leg.beyondModel && (
        <p className="text-xs text-amber-400">Move is outside the delta/gamma model&apos;s range. The real loss is likely larger than shown.</p>
      )}
    </div>
  )
}
