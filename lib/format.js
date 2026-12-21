// One money formatter for the whole journal: thousands separators, two decimals,
// a real minus sign. Pass plus=true to show "+" on gains (P&L displays).
export const money = (n, plus = false) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return '—'
  const body = `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  return v < 0 ? `−${body}` : plus && v > 0 ? `+${body}` : body
}
