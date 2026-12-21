'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { authedFetch } from '../lib/authedFetch'
import { estimateLeg, calcOptionLeg, riskReward, solveStopLevel, DEFAULT_HOLD_DAYS } from '../lib/optionMath.mjs'
import LegResultCard from './components/LegResultCard'
import { solveIV, optionValueAt, forecastEntryPremium as bsForecastPremium, breakEvenStockAt } from '../lib/blackScholes'
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceLine, Legend } from 'recharts'
import { buildExportRows, toCsv, downloadCsv, formatDateLocal } from '../lib/exportTrades'
import { isHttpUrl, holdDuration, returnOnPremiumPct, rMultiple, formatDateOnly } from '../lib/tradeReview'
import { saveSelfReview } from '../lib/selfReview'

const MenuButton = ({ onClick, children, className = '' }) => (
  <button
    onClick={onClick}
    className={`w-full max-w-md p-6 text-xl font-semibold rounded-lg border-2 transition-all hover:scale-105 ${className}`}
  >
    {children}
  </button>
)

const InputField = ({ label, type = 'text', value, onChange, placeholder, required = false, step }) => (
  <div className="mb-4">
    <label className="block text-sm font-medium mb-2 text-zinc-400">
      {label} {required && <span className="text-white">*</span>}
    </label>
    <input
      type={type}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      step={step}
      autoComplete="off"
      className="w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-white focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500/30 placeholder-zinc-600"
    />
  </div>
)

const SelectField = ({ label, value, onChange, options, required = false }) => (
  <div className="mb-4">
    <label className="block text-sm font-medium mb-2 text-zinc-400">
      {label} {required && <span className="text-white">*</span>}
    </label>
    <select
      value={value}
      onChange={onChange}
      className="w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-white focus:border-zinc-500 focus:outline-none focus:ring-1 focus:ring-zinc-500/30"
    >
      {options.map(option => (
        <option key={option.value} value={option.value} className="bg-zinc-950 text-white">
          {option.label}
        </option>
      ))}
    </select>
  </div>
)

const LONG_SHORT_OPTIONS = [
  { value: 'long', label: 'Long (Buy)' },
  { value: 'short', label: 'Short (Sell)' }
]

const getWeekBounds = (offset = 0) => {
  const today = new Date()
  const day = today.getDay() // 0=Sun, 1=Mon … 6=Sat
  const daysToLastMon = day === 0 ? 13 : day + 6
  const mon = new Date(today)
  mon.setDate(today.getDate() - daysToLastMon + offset * 7)
  mon.setHours(0, 0, 0, 0)
  const fri = new Date(mon)
  fri.setDate(mon.getDate() + 4)
  fri.setHours(23, 59, 59, 999)
  return { from: mon, to: fri }
}
const getLastWeekBounds = () => getWeekBounds(0)

const TRADE_CHECKLIST_SECTIONS = [
  {
    id: 'section1',
    title: 'SECTION 1 — FORECASTING & CONTEXT',
    items: [
      {
        id: 'forecastedToday',
        question: 'Did I forecast this pair today using TLFS?',
        type: 'boolean',
        reminderTitle: 'TLFS Reminder (Traffic Light Forecasting System):',
        reminderPoints: [
          'Green: Ideal, highest-probability scenario.',
          'Amber: Still good, alternate path.',
          'Red: Worst-case or least-likely scenario.',
          'Each scenario must include an override ("If price does X instead...").'
        ],
        note: "If you did not forecast it today, you are not allowed to trade it."
      },
      {
        id: 'scenarioPlayingOut',
        question: 'Is price currently playing out one of my forecasted scenarios?',
        type: 'boolean',
        note: 'Not "something vaguely close." It must be one of the exact Green or Amber scenarios.'
      },
      {
        id: 'topSetup',
        question: 'Is this one of my top 10 go-to setups?',
        type: 'boolean',
        note: "If not, you are improvising."
      }
    ]
  },
  {
    id: 'section2',
    title: 'SECTION 2 — LOCATION CHECK (RO3 + ZONES)',
    items: [
      {
        id: 'ro3Match',
        question: 'Does the approach match RO3?',
        type: 'boolean',
        reminderTitle: 'RO3 Reminder (Rule of Three — Nature of Approach):',
        reminderPoints: [
          'Impulsive approach: Strong, fast push into structure. Action: Avoid raw entries. Wait for impulse away + first correction.',
          'Corrective approach: Slow grind into level. Action: Still avoid raw edges. Wait for impulse away + first correction.',
          'Structural approach: Clean channel into level, sometimes piercing. Action: Most attractive for entries (risk entry OR retrace entry).'
        ],
        note: "If the approach does not match your plan, skip the trade."
      },
      {
        id: 'zone',
        question: 'What zone is price currently in (Green / Amber / Red)?',
        type: 'zone',
        note: 'Default rule: No new trades in Red Zone. If zone is not supportive and your ego still wants to enter, stop.'
      }
    ]
  },
  {
    id: 'section3',
    title: 'SECTION 3 — SETUP QUALITY (VALID / HP / INVALID)',
    items: [
      {
        id: 'isHighQuality',
        question: 'Is this trade at least a GOOD VALID, preferably HP?',
        type: 'boolean',
        reminderTitle: 'Validity Reminder:',
        reminderPoints: [
          'HP (High Probability): Many strong confluences, few negatives.',
          'Valid: Positives roughly equal negatives but still meets criteria.',
          'Invalid: Fails Falcon entry criteria and cannot be taken.'
        ],
        note: 'If it is barely Valid or you are trying to force it into HP, stop.'
      },
      {
        id: 'structureAlignment',
        question: 'Does the setup align with BOTH HTF and LTF structure?',
        type: 'boolean',
        note: 'No conflict. The story must be clean across timeframes.'
      },
      {
        id: 'playbookPattern',
        question: "Does the entry pattern fit Falcon's playbook?",
        type: 'boolean',
        note: 'Flags, channels, wedges, patterns-within-patterns. Not randomness, not vibes.'
      }
    ]
  },
  {
    id: 'section4',
    title: 'SECTION 4 — RISK, TARGETS & EXECUTION',
    items: [
      {
        id: 'riskCalculated',
        question: 'Have I calculated risk precisely at 1%?',
        type: 'boolean',
        note: "If you are fudging this, you are not a trader — you are a gambler."
      },
      {
        id: 'riskReward',
        question: 'Does this trade allow RR ≥ 3:1?',
        type: 'boolean',
        note: 'And does the market have room to actually travel that distance?'
      },
      {
        id: 'stopLossLogic',
        question: 'Is my stop loss placed logically (not tightened emotionally)?',
        type: 'boolean',
        note: 'Safe, justified, and placed relative to structure — not fear.'
      },
      {
        id: 'breakevenPlan',
        question: 'Can I reasonably move to breakeven before the next major inflection?',
        type: 'boolean',
        note: "If not, you are exposing yourself to stupid losses."
      },
      {
        id: 'spreadsAcceptable',
        question: 'Are spreads acceptable and not in a bad session (e.g. rollover)?',
        type: 'boolean',
        note: 'If not, you are feeding the broker.'
      },
      {
        id: 'ownAnalysis',
        question: 'Is this my own analysis?',
        type: 'boolean',
        note: "If it is influenced by someone else's idea, you have already broken the system."
      },
      {
        id: 'acceptedLoss',
        question: 'Have I fully accepted that this might be a loss, even if it is perfect?',
        type: 'boolean',
        note: 'If you emotionally need this trade to work, you are not ready to take it.'
      }
    ]
  }
]

const DEFAULT_CHECKLIST_LOG_COLUMNS = {
  id: 'id',
  tradeId: 'trade_id',
  answers: 'answers',
  zone: 'zone',
  status: 'status',
  createdAt: 'created_at'
}

const DEFAULT_CHECKLIST_ATTEMPT_COLUMNS = {
  id: 'id',
  answers: 'snapshot',
  status: 'status',
  failureReason: 'failure_reason',
  createdAt: 'created_at'
}

const FalconFXChecklist = ({ onBack, onUnlock, onLogAttempt }) => {
  const [checked, setChecked] = useState({})
  const [ruleOfThree, setRuleOfThree] = useState('')
  const [zone, setZone] = useState('')
  const [activeTab, setActiveTab] = useState('checklist')
  const [unlocking, setUnlocking] = useState(false)
  const [feedback, setFeedback] = useState('')

  const steps = [
    { num: 1, section: 'Foundation', question: 'Have I forecasted this trade?', hint: 'Did you complete top-down (HTF → LTF) analysis on this pair before this setup appeared? No last-minute chart-jumping.' },
    { num: 2, section: 'Foundation', question: 'Is this setup in my Trading Plan?', hint: "Does this match one of your pre-defined go-to setups? Not someone else's trade. Not a setup type you've never traded before." },
    { num: 3, section: 'Multi-Timeframe Analysis', question: 'Have I checked the full HTF structure?', hint: 'Monthly → Weekly → Daily → 4H → 1H → 15M. Know where price sits in the bigger picture before zooming in.' },
    { num: 4, section: 'Rule of Three', question: 'How is price approaching structure?', hint: 'Identify the approach type. This determines your entry method.', isRuleOfThree: true,
      options: [
        { value: 'Impulsive', title: 'Impulsive', desc: 'Strong, fast push into structure' },
        { value: 'Corrective', title: 'Corrective', desc: 'Slow grind into level' },
        { value: 'Structural', title: 'Structural', desc: 'Clean channel into level' }
      ]
    },
    { num: 5, section: 'Zone Check', question: 'Which zone is price in?', hint: 'Red zone = no trade.', isZone: true,
      zones: [
        { value: 'Green', label: 'Green Zone' },
        { value: 'Amber', label: 'Amber Zone' },
        { value: 'Red', label: 'Red Zone — No Trade' }
      ]
    },
    { num: 6, section: 'Price Action', question: 'Is the price action confirming?', hint: 'Are you seeing actual confirmation via candles, structure, or patterns? Or are you forcing it?' },
    { num: 7, section: 'Risk Management', question: 'Have I sized position correctly at 1% risk?', hint: 'Your position size should risk exactly 1% of your account balance based on your stop loss distance.' },
    { num: 8, section: 'Risk Management', question: 'Do I know my invalidation point?', hint: 'Where is your stop loss? Is it logical or emotional? Can you accept the loss if hit?' },
    { num: 9, section: 'Risk/Reward', question: 'Is my R:R minimum 1.5:1?', hint: 'Does this trade offer at least 1.5R reward for the 1R risk? And does the market have room to travel that distance?' },
    { num: 10, section: 'Final Check', question: 'Have I documented everything?', hint: 'Screenshots, forecast, entry logic, stop, target. Is everything ready to journal post-trade?' }
  ]

  const booleanSteps = steps.filter(s => !s.isRuleOfThree && !s.isZone).map(s => s.num)
  const allBooleanChecked = booleanSteps.every(n => checked[n])
  const canProceed = allBooleanChecked && ruleOfThree !== '' && zone !== '' && zone !== 'Red'

  const createSnapshot = () => ({
    recordedAt: new Date().toISOString(),
    step1_forecasted: !!checked[1],
    step2_in_plan: !!checked[2],
    step3_htf_checked: !!checked[3],
    step4_rule_of_three: ruleOfThree || null,
    step5_zone: zone || null,
    step6_confirmation: !!checked[6],
    step7_position_sized: !!checked[7],
    step8_invalidation_known: !!checked[8],
    step9_rr_checked: !!checked[9],
    step10_documented: !!checked[10],
    blocking_messages: [],
    completed: canProceed
  })

  const handleProceed = async () => {
    if (!canProceed || !onUnlock) return
    setUnlocking(true)
    setFeedback('')
    try {
      await onUnlock(createSnapshot())
    } catch (err) {
      setFeedback(err?.message ? `Error: ${err.message}` : 'Unable to proceed.')
      setUnlocking(false)
    }
  }

  const handleReset = () => {
    setChecked({})
    setRuleOfThree('')
    setZone('')
    setFeedback('')
  }

  const completedCount = booleanSteps.filter(n => checked[n]).length + (ruleOfThree ? 1 : 0) + (zone && zone !== 'Red' ? 1 : 0)
  const totalCount = steps.length
  const progress = Math.round((completedCount / totalCount) * 100)

  return (
    <div className="min-h-screen bg-black text-slate-100">
      {/* Navigation */}
      <nav className="bg-zinc-950/95 border-b border-zinc-900 px-4 py-3 sticky top-0 z-50 backdrop-blur-sm">
        <div className="max-w-2xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-lg font-bold text-white">Falcon FX</h1>
            <p className="text-xs text-slate-400 uppercase tracking-wider">Pre-Trade Checklist</p>
          </div>
          <div className="flex gap-2">
            <button onClick={() => setActiveTab('checklist')} className={`px-3 py-2 text-sm font-medium rounded transition-colors ${activeTab === 'checklist' ? 'text-white bg-white/10' : 'text-slate-400 hover:text-slate-200'}`}>Checklist</button>
            <button onClick={() => setActiveTab('reference')} className={`px-3 py-2 text-sm font-medium rounded transition-colors ${activeTab === 'reference' ? 'text-white bg-white/10' : 'text-slate-400 hover:text-slate-200'}`}>Reference</button>
          </div>
        </div>
      </nav>

      {/* Checklist Tab */}
      {activeTab === 'checklist' && (
        <div className="max-w-2xl mx-auto px-4 py-6 pb-24">
          <button onClick={onBack} className="mb-5 px-4 py-2 bg-zinc-900 hover:bg-zinc-800 text-white rounded border border-zinc-800 transition-colors text-sm">
            ← Back to Menu
          </button>

          {/* Progress */}
          <div className="mb-6">
            <div className="flex justify-between text-xs text-slate-400 mb-1">
              <span>Progress</span>
              <span>{completedCount}/{totalCount} complete</span>
            </div>
            <div className="bg-zinc-900 rounded-full h-2 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-zinc-400 to-emerald-500 rounded-full transition-all duration-300" style={{ width: `${progress}%` }} />
            </div>
          </div>

          {/* Steps */}
          <div className="space-y-3">
            {steps.map(step => {
              const isComplete = step.isRuleOfThree ? !!ruleOfThree : step.isZone ? (!!zone && zone !== 'Red') : !!checked[step.num]
              return (
                <div
                  key={step.num}
                  onClick={!step.isRuleOfThree && !step.isZone ? () => setChecked(prev => ({ ...prev, [step.num]: !prev[step.num] })) : undefined}
                  className={`bg-zinc-950 border rounded-lg p-4 transition-colors ${isComplete ? 'border-emerald-700/50' : 'border-zinc-900'} ${!step.isRuleOfThree && !step.isZone ? 'cursor-pointer' : ''}`}
                >
                  <div className="flex items-start gap-3">
                    {/* Checkbox / completion indicator */}
                    {!step.isRuleOfThree && !step.isZone && (
                      <div className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded border-2 flex items-center justify-center transition-colors ${
                        checked[step.num] ? 'bg-brand-600 border-brand-500' : 'border-zinc-700'
                      }`}>
                        {checked[step.num] && <span className="text-white text-xs font-bold">✓</span>}
                      </div>
                    )}
                    {(step.isRuleOfThree || step.isZone) && (
                      <div className={`mt-0.5 flex-shrink-0 w-5 h-5 rounded border-2 flex items-center justify-center ${isComplete ? 'bg-brand-600 border-brand-500' : 'border-zinc-700'}`}>
                        {isComplete && <span className="text-white text-xs font-bold">✓</span>}
                      </div>
                    )}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-xs font-bold text-zinc-400 w-5">{step.num}.</span>
                        <span className="text-xs uppercase tracking-wide text-slate-500">{step.section}</span>
                      </div>
                      <p className={`text-sm font-medium mb-1 ${isComplete ? 'text-slate-300' : 'text-white'}`}>{step.question}</p>
                      <p className="text-xs text-slate-500 leading-relaxed">{step.hint}</p>

                      {/* Rule of Three radio buttons */}
                      {step.isRuleOfThree && (
                        <div className="flex flex-wrap gap-2 mt-3">
                          {step.options.map(opt => (
                            <button
                              key={opt.value}
                              onClick={() => setRuleOfThree(opt.value)}
                              className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                                ruleOfThree === opt.value
                                  ? 'bg-white/10 border-white text-white'
                                  : 'bg-zinc-900 border-zinc-800 text-slate-300 hover:border-slate-500'
                              }`}
                            >
                              {opt.title}
                            </button>
                          ))}
                        </div>
                      )}

                      {/* Zone radio buttons */}
                      {step.isZone && (
                        <div className="flex flex-wrap gap-2 mt-3">
                          {step.zones.map(z => (
                            <button
                              key={z.value}
                              onClick={() => setZone(z.value)}
                              className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                                zone === z.value
                                  ? z.value === 'Green' ? 'bg-emerald-600 border-emerald-500 text-white'
                                    : z.value === 'Amber' ? 'bg-amber-600 border-amber-500 text-white'
                                    : 'bg-red-700 border-red-600 text-white'
                                  : 'bg-zinc-900 border-zinc-800 text-slate-300 hover:border-slate-500'
                              }`}
                            >
                              {z.label}
                            </button>
                          ))}
                        </div>
                      )}
                      {step.isZone && zone === 'Red' && (
                        <p className="text-xs text-red-400 mt-2 font-medium">Red Zone = NO TRADE. Wait for price to reach Green or Amber.</p>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          {/* Feedback */}
          {feedback && (
            <div className="mt-4 p-3 rounded-lg border bg-red-900/20 text-red-300 border-red-800 text-sm">{feedback}</div>
          )}

          {/* Action Buttons */}
          <div className="flex gap-3 mt-6">
            <button type="button" onClick={handleReset} className="px-4 py-3 rounded-lg border border-zinc-800 text-slate-300 hover:bg-zinc-900 transition-colors text-sm font-medium">
              Reset
            </button>
            <button
              type="button"
              disabled={!canProceed || unlocking}
              onClick={handleProceed}
              className={`flex-1 px-6 py-3 rounded-lg font-bold transition-all text-sm ${
                canProceed && !unlocking
                  ? 'bg-brand-600 hover:bg-brand-500 text-white font-semibold'
                  : 'bg-zinc-800 text-slate-400 cursor-not-allowed'
              }`}
            >
              {unlocking ? 'Opening...' : canProceed ? 'Confirm & Log Trade →' : `Complete all steps to proceed`}
            </button>
          </div>
        </div>
      )}

      {/* Reference Tab */}
      {activeTab === 'reference' && (
        <div className="max-w-4xl mx-auto px-4 py-8">
          <div className="bg-zinc-950 border border-zinc-900 rounded-xl p-6 mb-8">
            <h2 className="text-2xl font-bold text-white mb-4">Quick Reference</h2>
            <p className="text-slate-400 text-sm">
              Use these resources while completing your checklist. Understanding these concepts helps you make better decisions.
            </p>
          </div>

          {/* Key Concepts */}
          <div className="mb-8">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-4 pb-2 border-b border-zinc-900">
              Key Concepts
            </h3>
            <div className="bg-zinc-950 border border-zinc-900 rounded-lg overflow-hidden">
              <table className="w-full text-sm">
                <tbody className="divide-y divide-slate-800">
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400 w-40">RO3</td>
                    <td className="px-4 py-3 text-slate-300">Rule of Three — Nature of approach: Impulsive, Corrective, or Structural</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">TLFS</td>
                    <td className="px-4 py-3 text-slate-300">Traffic Light Forecasting System — Green (ideal), Amber (alternate), Red (worst-case)</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">HP</td>
                    <td className="px-4 py-3 text-slate-300">High Probability — Many confluences, few negatives, meets all criteria</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">Valid</td>
                    <td className="px-4 py-3 text-slate-300">Valid trade — Meets criteria but not HP. Still tradeable.</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">HTF</td>
                    <td className="px-4 py-3 text-slate-300">Higher Time Frame — Monthly, Weekly, Daily, 4H</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">LTF</td>
                    <td className="px-4 py-3 text-slate-300">Lower Time Frame — 1H, 15M, 5M for entry timing</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-semibold text-blue-400">R:R</td>
                    <td className="px-4 py-3 text-slate-300">Risk:Reward ratio — Minimum 1.5:1, ideally 3:1+</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>

          {/* Zone Meanings */}
          <div className="mb-8">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-4 pb-2 border-b border-zinc-900">
              Zone System
            </h3>
            <div className="grid gap-3">
              <div className="bg-emerald-900/20 border border-emerald-700 rounded-lg p-4">
                <h4 className="font-bold text-emerald-400 mb-2">Green Zone</h4>
                <p className="text-xs text-slate-300">
                  High-probability area. Price is where you want it. Structure supports the idea. Take trades confidently.
                </p>
              </div>
              <div className="bg-amber-900/20 border border-amber-700 rounded-lg p-4">
                <h4 className="font-bold text-amber-400 mb-2">Amber Zone</h4>
                <p className="text-xs text-slate-300">
                  Acceptable but not ideal. Still tradeable but requires more caution. Reduce size if needed.
                </p>
              </div>
              <div className="bg-red-900/20 border border-red-700 rounded-lg p-4">
                <h4 className="font-bold text-red-400 mb-2">Red Zone</h4>
                <p className="text-xs text-slate-300">
                  NO TRADES ALLOWED. Price is in a bad location. Walk away. You&apos;re not missing out — you&apos;re preserving capital.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

const ChecklistAnswersList = ({ snapshot }) => {
  if (!snapshot) return null

  // Check if this is new format (10-step flowchart) or old format (section-based)
  const isNewFormat = snapshot.step1_forecasted !== undefined || snapshot.completed !== undefined

  if (isNewFormat) {
    // New Falcon FX Flowchart format
    const steps = [
      { num: 1, question: 'Have I forecasted this trade?', field: 'step1_forecasted' },
      { num: 2, question: 'Is this setup in my Trading Plan?', field: 'step2_in_plan' },
      { num: 3, question: 'Have I checked the full HTF structure?', field: 'step3_htf_checked' },
      { num: 4, question: 'How is price approaching structure?', field: 'step4_rule_of_three', isSpecial: true },
      { num: 5, question: 'Which zone is price in?', field: 'step5_zone', isZone: true },
      { num: 6, question: 'Is the price action confirming?', field: 'step6_confirmation' },
      { num: 7, question: 'Have I sized position correctly at 1% risk?', field: 'step7_position_sized' },
      { num: 8, question: 'Do I know my invalidation point?', field: 'step8_invalidation_known' },
      { num: 9, question: 'Is my R:R minimum 1.5:1?', field: 'step9_rr_checked' },
      { num: 10, question: 'Have I documented everything?', field: 'step10_documented' }
    ]

    return (
      <div className="space-y-4">
        {/* Overall Status Badge */}
        <div className="flex items-center gap-3 mb-4">
          <div className={`px-4 py-2 rounded-lg border font-semibold text-sm ${
            snapshot.completed
              ? 'bg-emerald-600/20 text-emerald-200 border-emerald-500/50'
              : 'bg-amber-500/20 text-amber-200 border-amber-400/50'
          }`}>
            {snapshot.completed ? '✓ Checklist Completed' : '⚠ Checklist Incomplete'}
          </div>
          {snapshot.step5_zone && (
            <div className={`px-4 py-2 rounded-lg border font-semibold text-sm ${
              snapshot.step5_zone === 'Green'
                ? 'bg-emerald-600/30 text-emerald-200 border-emerald-500/50'
                : snapshot.step5_zone === 'Amber'
                ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                : 'bg-red-600/30 text-red-200 border-red-500/50'
            }`}>
              {snapshot.step5_zone} Zone
            </div>
          )}
        </div>

        {/* 10 Steps Display */}
        <div className="grid gap-2">
          {steps.map(step => {
            const value = snapshot[step.field]
            let display, badgeClasses

            if (step.isZone) {
              display = value || '—'
              badgeClasses = value === 'Green'
                ? 'bg-emerald-600/30 text-emerald-200 border-emerald-500/50'
                : value === 'Amber'
                ? 'bg-amber-500/20 text-amber-200 border-amber-400/50'
                : value === 'Red'
                ? 'bg-red-600/30 text-red-200 border-red-500/50'
                : 'bg-zinc-900 text-slate-300 border-zinc-800'
            } else if (step.isSpecial) {
              display = value || '—'
              badgeClasses = value
                ? 'bg-blue-600/20 text-blue-200 border-blue-400/50'
                : 'bg-zinc-900 text-slate-300 border-zinc-800'
            } else {
              display = value === true ? 'YES' : value === false ? 'NO' : '—'
              badgeClasses = value === true
                ? 'bg-emerald-600/20 text-emerald-200 border-emerald-400/50'
                : value === false
                ? 'bg-red-600/20 text-red-200 border-red-400/50'
                : 'bg-zinc-900 text-slate-300 border-zinc-800'
            }

            return (
              <div key={step.num} className="flex items-center justify-between gap-3 bg-zinc-950/40 border border-zinc-900 rounded-lg p-3">
                <div className="flex items-center gap-3 flex-1">
                  <div className="flex items-center justify-center w-6 h-6 bg-blue-900/50 border border-blue-700 text-blue-300 text-xs font-bold rounded-full flex-shrink-0">
                    {step.num}
                  </div>
                  <p className="text-slate-100 text-sm">{step.question}</p>
                </div>
                <span className={`px-3 py-1 rounded text-xs font-semibold tracking-wide border ${badgeClasses} flex-shrink-0`}>
                  {display}
                </span>
              </div>
            )
          })}
        </div>

        {/* Blocking Messages */}
        {snapshot.blocking_messages && Array.isArray(snapshot.blocking_messages) && snapshot.blocking_messages.length > 0 && (
          <div className="bg-red-900/20 border border-red-700 rounded-lg p-4 mt-4">
            <p className="text-red-400 text-sm font-semibold mb-2">Blocking Messages Encountered:</p>
            <ul className="space-y-2">
              {snapshot.blocking_messages.map((block, idx) => (
                <li key={idx} className="text-xs text-slate-300">
                  <span className="text-red-400 font-semibold">{block.step}:</span> {block.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {/* Timestamp */}
        <p className="text-xs text-slate-500 mt-4">
          Snapshot recorded at {snapshot.recordedAt ? new Date(snapshot.recordedAt).toLocaleString() : snapshot.completed_at ? new Date(snapshot.completed_at).toLocaleString() : 'N/A'}.
        </p>
      </div>
    )
  }

  // Old format (backward compatibility)
  const responses = snapshot.responses || {}
  return (
    <div className="space-y-6">
      {TRADE_CHECKLIST_SECTIONS.map(section => (
        <div key={section.id} className="space-y-3">
          <p className="text-sm font-semibold text-emerald-200 uppercase">{section.title}</p>
          <div className="space-y-2">
            {section.items.map(item => {
              const value = item.type === 'zone' ? snapshot.zone : responses[item.id]
              const display = value ? value.toString().toUpperCase() : '—'
              const badgeClasses = item.type === 'zone'
                ? value === 'Green'
                  ? 'bg-emerald-600/30 text-emerald-200 border border-emerald-500/50'
                  : value === 'Amber'
                    ? 'bg-amber-500/20 text-amber-200 border border-amber-400/50'
                    : value === 'Red'
                      ? 'bg-red-600/30 text-red-200 border border-red-500/50'
                      : 'bg-zinc-900 text-slate-300 border border-zinc-800'
                : value === 'yes'
                  ? 'bg-emerald-600/20 text-emerald-200 border border-emerald-400/50'
                  : value === 'no'
                    ? 'bg-red-600/20 text-red-200 border border-red-400/50'
                    : 'bg-zinc-900 text-slate-300 border border-zinc-800'
              return (
                <div key={item.id} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 bg-zinc-950/40 border border-zinc-900 rounded-lg p-3">
                  <p className="text-slate-100 text-sm">{item.question}</p>
                  <span className={`px-3 py-1 rounded text-xs font-semibold tracking-wide text-center ${badgeClasses}`}>
                    {display}
                  </span>
                </div>
              )
            })}
          </div>
        </div>
      ))}
      <p className="text-xs text-slate-500">
        Snapshot recorded at {snapshot.recordedAt ? new Date(snapshot.recordedAt).toLocaleString() : 'N/A'}.
      </p>
    </div>
  )
}

const ChecklistAnalyticsCard = ({ config }) => {
  const checklistConfig = config.checklist || {}
  const attemptsTable = checklistConfig.tables?.attempts
  const attemptColumns = checklistConfig.attemptColumns || DEFAULT_CHECKLIST_ATTEMPT_COLUMNS
  const workspaceValue = checklistConfig.workspaceValue || config.key

  const [stats, setStats] = useState({ total: 0, passes: 0, fails: 0, failReasons: {} })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!attemptsTable || !attemptColumns) {
      setStats({ total: 0, passes: 0, fails: 0, failReasons: {} })
      setLoading(false)
      return
    }

    const loadStats = async () => {
      setLoading(true)
      setError('')
      try {
        let query = supabase
          .from(attemptsTable)
          .select('*')
          .order(attemptColumns.createdAt, { ascending: false })
          .limit(200)
        if (attemptColumns.workspace && workspaceValue) {
          query = query.eq(attemptColumns.workspace, workspaceValue)
        }
        const { data, error: queryError } = await query
        if (queryError) throw queryError
        const rows = data || []
        const passCount = rows.filter(row => (row[attemptColumns.status] || '').toLowerCase() === 'passed').length
        const failCount = rows.filter(row => (row[attemptColumns.status] || '').toLowerCase() === 'failed').length
        const failReasons = rows.reduce((acc, row) => {
          const status = (row[attemptColumns.status] || '').toLowerCase()
          if (status !== 'failed') return acc
          const reason = row[attemptColumns.failureReason] || 'Unspecified'
          acc[reason] = (acc[reason] || 0) + 1
          return acc
        }, {})
        setStats({ total: rows.length, passes: passCount, fails: failCount, failReasons })
      } catch (err) {
        setError(err?.message || 'Unable to load checklist analytics.')
      }
      setLoading(false)
    }

    loadStats()
  }, [attemptsTable, attemptColumns, workspaceValue])

  if (!attemptsTable) return null

  const passRate = stats.total ? ((stats.passes / stats.total) * 100).toFixed(1) : '0.0'
  const failRate = stats.total ? ((stats.fails / stats.total) * 100).toFixed(1) : '0.0'
  const topFailure = Object.entries(stats.failReasons || {}).sort((a, b) => b[1] - a[1])[0]

  return (
    <section>
      <div className="flex items-baseline justify-between pb-3 border-b-2 border-brand-600">
        <h2 className="display-md text-2xl text-white">Checklist discipline</h2>
        <span className="text-sm text-slate-400">Last {stats.total} attempts</span>
      </div>
      {error && <p className="text-sm text-red-400 pt-3">{error}</p>}
      {loading ? (
        <p className="text-slate-400 text-sm pt-4">Loading checklist stats…</p>
      ) : (
        <div className="stat-row grid grid-cols-2 md:grid-cols-4 pt-4">
          <div className="pr-6 py-2">
            <p className="text-sm text-slate-400">Pass rate</p>
            <p className="display-md text-4xl text-emerald-400 mt-1">{passRate}%</p>
            <p className="text-xs text-slate-500 mt-1">{stats.passes} passes</p>
          </div>
          <div className="md:px-6 py-2">
            <p className="text-sm text-slate-400">Failures logged</p>
            <p className={`display-md text-4xl mt-1 ${stats.fails ? 'text-red-400' : 'text-white'}`}>{stats.fails}</p>
            <p className="text-xs text-slate-500 mt-1">{failRate}% of attempts</p>
          </div>
          <div className="md:px-6 py-2 md:col-span-2">
            <p className="text-sm text-slate-400">Most common failure</p>
            {topFailure ? (
              <>
                <p className="display-md text-3xl text-amber-400 mt-1">{topFailure[0]}</p>
                <p className="text-xs text-slate-500 mt-1">{topFailure[1]} occurrences</p>
              </>
            ) : (
              <p className="text-slate-300 mt-2">None yet. Every attempt has passed.</p>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

const resolveDefaultAccount = (config, accounts = config.accounts || []) => {
  const wanted = config.defaultAccount
  if (wanted && accounts.some(a => a.value === wanted)) return wanted
  return accounts[0]?.value || ''
}

const MODE_CONFIG = {
  options: {
    key: 'options',
    journalTitle: "Nik's Options Trading Journal",
    environmentTitle: 'Options Trading Workspace',
    environmentDescription: 'Track option contracts, cash flow, and post-trade notes for your call and put strategies.',
    homeButtonLabel: 'Options Trades',
    menuTagline: 'Capture your options trades with full contract details.',
    features: {
      missedTrades: true,
      analytics: false,
      tradingPlan: true
    },
    accounts: [
      { value: 'non-registered', label: 'Non-Registered' },
      { value: 'tfsa', label: 'TFSA (Alpha Generation)' },
      { value: 'rrsp', label: 'RRSP' },
    ],
    defaultAccount: 'rrsp',
    checklist: {
      tables: {
        logs: 'options_checklist_logs',
        attempts: 'options_checklist_attempts'
      },
      workspaceValue: 'options'
    },
    tables: {
      trades: 'options_trades',
      balance: 'options_balance_history',
      missed: 'options_missed_trades',
      partialExits: 'options_partial_exits',
      tagLinks: 'options_trade_tag_links',
      plan: 'options_trading_plan'
    },
    tradeColumns: {
      instrument: 'ticker',
      direction: 'position_side',
      optionType: 'option_type',
      strike: 'strike_price',
      expiry: 'expiry_date',
      contracts: 'contracts',
      premium: 'premium',
      delta: 'delta',
      gamma: 'gamma',
      theta: 'theta',
      vega: 'vega',
      entryStockPrice: 'entry_stock_price',
      slStockPrice: 'sl_stock_price',
      tpStockPrice: 'tp_stock_price',
      forecastUrl: 'forecast_url',
      entryUrl: 'entry_url',
      notes: 'notes',
      status: 'status',
      pnl: 'pnl',
      entryDate: 'entry_date',
      exitDate: 'exit_date',
      exitUrl: 'exit_url',
      id: 'id',
      account: 'account_type',
      playType: 'play_type',
      entryOrderType: 'entry_order_type',
      quotedPremium: 'quoted_premium',
      entryTriggerStockPrice: 'entry_trigger_stock_price',
      assumedDaysToEntry: 'assumed_days_to_entry',
      exitPrice: 'exit_price',
      fees: 'fees',
      riskAtEntry: 'risk_at_entry',
    },
    balanceColumns: {
      id: 'id',
      balance: 'balance',
      changeAmount: 'change_amount',
      reason: 'change_reason',
      tradeId: 'trade_id',
      createdAt: 'created_at',
      currency: 'account_type',
    },
    missedColumns: {
      id: 'id',
      instrument: 'ticker',
      direction: 'direction',
      beforeUrl: 'before_url',
      afterUrl: 'after_url',
      pattern: 'pattern',
      potential: 'potential_return',
      createdAt: 'created_at'
    },
    missedAnalyticsLabels: {
      day: 'By Day of Week',
      instrument: 'By Ticker',
      pattern: 'Top Setups Missed'
    },
    missedPatternOptions: [
      { value: '', label: 'Select a setup...' },
      { value: 'Breakout', label: 'Breakout' },
      { value: 'Bull Flag', label: 'Bull Flag' },
      { value: 'Bear Flag', label: 'Bear Flag' },
      { value: 'Pullback', label: 'Pullback' },
      { value: 'Reversal', label: 'Reversal' }
    ],
    planColumns: {
      id: 'id',
      content: 'content',
      updatedAt: 'updated_at'
    },
    labels: {
      instrument: 'Ticker Symbol',
      instrumentPlaceholder: 'e.g., AAPL',
      balanceTitle: 'Options Account Balance',
      balanceHeroLabel: 'Account Balance:',
      addBalanceButton: 'Add Deposit/Withdrawal',
      addBalanceModalTitle: 'Add Deposit or Withdrawal',
      addBalancePlaceholder: 'e.g., Funding account, Broker fees',
      addBalanceSubmit: 'Add Transaction',
      newBalanceToggleCancel: 'Cancel',
      historyTitle: 'Recent Balance Changes',
      newTradeButton: 'Log Option Trade',
      updateTradeButton: 'Close Existing Option Trade',
      viewDataButton: 'View Option History',
      tradingPlanButton: 'Options Playbook',
      stopSizeLabel: null,
      entryUrlLabel: 'Trade Notes URL (Optional)',
      forecastUrlLabel: 'Forecast TradingView URL (Optional)',
      notesLabel: 'Notes (Optional)',
      pnlLabel: 'P&L ($)',
      planTitle: 'Options Playbook',
      planSave: 'Save Playbook',
      menuBack: '← All Workspaces',
      riskSummaryLabel: 'Account Balance',
      analyticsInstrumentTitle: 'Ticker Performance',
      missedTableInstrument: 'Ticker',
      missedTablePattern: 'Pattern',
      missedPatternPlaceholder: 'Select a pattern...',
      newTradeTitle: 'Log Option Trade',
      balanceToggleLabel: 'Add Deposit/Withdrawal',
      optionTypeLabel: 'Option Type',
      directionLabel: 'Position',
      strikeLabel: 'Strike Price ($)',
      expiryLabel: 'Expiration Date',
      contractsLabel: 'Contracts',
      premiumLabel: 'Premium ($ per contract)',
      entryStockPriceLabel: 'Entry Stock Price ($)',
      deltaLabel: 'Delta',
      gammaLabel: 'Gamma',
      thetaLabel: 'Theta (Θ)',
      slStockPriceLabel: 'SL Stock Price ($)',
      tpStockPriceLabel: 'TP Stock Price ($)',
      greeksCalculatorButton: 'Greeks Calculator',
      editTradeButton: 'Edit Trade Details',
      missedTradeButton: 'Log Missed Option Trade',
      missedDataButton: 'Review Missed Options',
      missedPattern: 'Setup Spotted',
      partialExitButton: 'Log Partial Exit',
      manageTagsButton: 'Manage Tags',
      accountLabel: 'Account',
      playTypeLabel: 'Play Type',
    },
    optionTypeOptions: [
      { value: 'call', label: 'Call' },
      { value: 'put', label: 'Put' }
    ],
    directionOptions: [
      { value: 'long', label: 'Long (Buy)' },
      { value: 'short', label: 'Short (Sell)' }
    ],
    playTypeOptions: [
      { value: 'short-term', label: 'Short Term' },
      { value: 'leap', label: 'LEAP' },
    ],
    formDefaults: {
      instrument: '',
      optionType: 'call',
      direction: 'long',
      strike: '',
      expiry: '',
      contracts: '',
      premium: '',
      quotedPremium: '',
      impliedVolOverride: '',
      entryOrderType: 'market',
      entryTriggerStockPrice: '',
      assumedDaysToEntry: '3',
      assumedDaysToStop: '0',
      entryStockPrice: '',
      slStockPrice: '',
      tpStockPrice: '',
      delta: '',
      gamma: '',
      theta: '',
      vega: '',
      entryUrl: '',
      forecastUrl: '',
      notes: '',
      account: 'rrsp',
      playType: '',
      riskAtEntry: '',
    },
    riskFraction: 0.005,
    stopSizeStep: null,
    uppercaseInstrument: true,
    classes: {
      primaryButton: 'bg-brand-600 hover:bg-brand-500 border-brand-500 text-white font-semibold',
      primaryAction: 'bg-brand-600 hover:bg-brand-500 text-white font-semibold'
    }
  },
  forex: {
    key: 'forex',
    journalTitle: "FTMO Forex Journal",
    environmentTitle: 'Forex Trading Workspace',
    environmentDescription: 'Track FTMO forex trades with lot sizing, risk management, and pre-trade discipline.',
    homeButtonLabel: 'Forex Trades (FTMO)',
    menuTagline: 'Manage your FTMO forex positions with precise lot sizing.',
    features: {
      missedTrades: true,
      analytics: true,
      tradingPlan: true,
      forexTools: true
    },
    accounts: [],
    tables: {
      trades: 'forex_trades',
      balance: 'forex_balance_history',
      missed: 'forex_missed_trades',
      plan: 'forex_trading_plan'
    },
    tradeColumns: {
      instrument: 'instrument',
      direction: 'direction',
      lotSize: 'lot_size',
      entryPrice: 'entry_price',
      stopLossPips: 'stop_loss_pips',
      takeProfitPips: 'take_profit_pips',
      notes: 'notes',
      forecastUrl: 'forecast_url',
      entryUrl: 'entry_url',
      status: 'status',
      pnl: 'pnl',
      entryDate: 'entry_date',
      exitDate: 'exit_date',
      exitUrl: 'exit_url',
      id: 'id'
    },
    balanceColumns: {
      id: 'id',
      balance: 'balance',
      changeAmount: 'change_amount',
      reason: 'change_reason',
      tradeId: 'trade_id',
      createdAt: 'created_at',
      currency: null
    },
    missedColumns: {
      id: 'id',
      instrument: 'instrument',
      direction: 'direction',
      beforeUrl: 'before_url',
      afterUrl: 'after_url',
      pattern: 'pattern',
      potential: 'potential_return',
      createdAt: 'created_at'
    },
    missedAnalyticsLabels: {
      day: 'By Day of Week',
      instrument: 'By Pair',
      pattern: 'Top Setups Missed'
    },
    missedPatternOptions: [
      { value: '', label: 'Select a setup...' },
      { value: 'Breakout', label: 'Breakout' },
      { value: 'Pullback', label: 'Pullback' },
      { value: 'Trend Continuation', label: 'Trend Continuation' },
      { value: 'Reversal', label: 'Reversal' },
      { value: 'Range Fade', label: 'Range Fade' }
    ],
    planColumns: {
      id: 'id',
      content: 'content',
      updatedAt: 'updated_at'
    },
    labels: {
      instrument: 'Currency Pair',
      instrumentPlaceholder: 'e.g., EUR/USD',
      balanceTitle: 'FTMO Account Balance',
      balanceHeroLabel: 'Account Balance:',
      addBalanceButton: 'Add Deposit/Withdrawal',
      addBalanceModalTitle: 'Add Deposit or Withdrawal',
      addBalancePlaceholder: 'e.g., Funding account, Drawdown adjustment',
      addBalanceSubmit: 'Add Transaction',
      newBalanceToggleCancel: 'Cancel',
      historyTitle: 'Recent Balance Changes',
      newTradeButton: 'Log Forex Trade',
      updateTradeButton: 'Close Existing Forex Trade',
      viewDataButton: 'View Forex History',
      tradingPlanButton: 'Forex Playbook',
      entryUrlLabel: 'Entry Chart URL (Optional)',
      forecastUrlLabel: 'Forecast TradingView URL (Optional)',
      notesLabel: 'Notes (Optional)',
      pnlLabel: 'P&L ($)',
      planTitle: 'Forex Playbook',
      planSave: 'Save Playbook',
      menuBack: '← All Workspaces',
      riskSummaryLabel: 'Account Balance',
      analyticsInstrumentTitle: 'Pair Performance',
      newTradeTitle: 'Log Forex Trade',
      balanceToggleLabel: 'Add Deposit/Withdrawal',
      directionLabel: 'Direction',
      lotSizeLabel: 'Lot Size',
      entryPriceLabel: 'Entry Price',
      stopLossPipsLabel: 'Stop Loss (Pips)',
      takeProfitPipsLabel: 'Take Profit (Pips)',
      editTradeButton: 'Edit Trade Details',
      missedTradeButton: 'Log Missed Forex Trade',
      missedDataButton: 'Review Missed Forex',
      missedPattern: 'Setup Spotted',
      missedTableInstrument: 'Pair',
      missedTablePattern: 'Setup',
      missedPatternPlaceholder: 'Select a setup...'
    },
    analyticsLabels: {
      day: 'Day of Week Performance',
      instrument: 'Pair Performance'
    },
    directionOptions: [
      { value: 'long', label: 'Long (Buy)' },
      { value: 'short', label: 'Short (Sell)' }
    ],
    formDefaults: {
      instrument: '',
      direction: 'long',
      lotSize: '',
      entryPrice: '',
      stopLossPips: '',
      takeProfitPips: '',
      forecastUrl: '',
      entryUrl: '',
      notes: ''
    },
    riskFraction: 0.005,
    uppercaseInstrument: false,
    classes: {
      primaryButton: 'bg-brand-600 hover:bg-brand-500 border-brand-500 text-white font-semibold',
      primaryAction: 'bg-brand-600 hover:bg-brand-500 text-white font-semibold'
    }
  }
}

const BalanceManager = ({ config }) => {
  const { tables, balanceColumns, labels, classes, accounts = [] } = config
  const balanceTable = tables.balance
  const createdAtColumn = balanceColumns.createdAt
  const balanceColumn = balanceColumns.balance
  const changeAmountColumn = balanceColumns.changeAmount
  const reasonColumn = balanceColumns.reason
  const idColumn = balanceColumns.id
  const currencyColumn = balanceColumns.currency

  const hasMultipleAccounts = accounts.length > 0 && currencyColumn
  const defaultAccountValue = resolveDefaultAccount(config, accounts)

  const [currentBalance, setCurrentBalance] = useState(0)
  const [currentBalances, setCurrentBalances] = useState({})
  const [balanceHistory, setBalanceHistory] = useState([])
  const [loading, setLoading] = useState(true)
  const [showAddBalance, setShowAddBalance] = useState(false)
  const [newBalance, setNewBalance] = useState({ amount: '', reason: '' })
  const [selectedAccount, setSelectedAccount] = useState(defaultAccountValue)

  useEffect(() => {
    if (accounts.length) {
      setSelectedAccount(defaultAccountValue)
    }
  }, [accounts, defaultAccountValue])

  const loadBalanceData = useCallback(async () => {
    setLoading(true)
    try {
      const { data: history, error } = await supabase
        .from(balanceTable)
        .select('*')
        .order(createdAtColumn, { ascending: false })

      if (error) throw error
      const historyData = history || []
      setBalanceHistory(historyData)

      if (hasMultipleAccounts) {
        const balances = accounts.reduce((acc, account) => {
          const latest = historyData.find(entry => entry[currencyColumn] === account.value)
          acc[account.value] = latest ? parseFloat(latest[balanceColumn]) || 0 : 0
          return acc
        }, {})
        setCurrentBalances(balances)
      } else {
        const latest = historyData[0]
        setCurrentBalance(latest ? parseFloat(latest[balanceColumn]) || 0 : 0)
      }
    } catch (err) {
      console.error('Error loading balance:', err.message)
    }
    setLoading(false)
  }, [accounts, balanceTable, createdAtColumn, balanceColumn, currencyColumn, hasMultipleAccounts])

  useEffect(() => {
    loadBalanceData()
  }, [loadBalanceData])

  const handleAddBalance = async (e) => {
    e.preventDefault()
    if (!newBalance.amount) return

    try {
      const accountValue = hasMultipleAccounts ? (selectedAccount || defaultAccountValue) : null
      if (hasMultipleAccounts && !accountValue) return

      const changeAmount = parseFloat(newBalance.amount)
      if (Number.isNaN(changeAmount)) return
      const baseBalance = hasMultipleAccounts
        ? parseFloat(currentBalances[accountValue] || 0)
        : parseFloat(currentBalance)
      const newBalanceAmount = baseBalance + changeAmount

      const payload = {
        [balanceColumn]: newBalanceAmount,
        [changeAmountColumn]: changeAmount,
        [reasonColumn]: newBalance.reason || (changeAmount > 0 ? 'Deposit' : 'Withdrawal')
      }

      if (hasMultipleAccounts && accountValue) {
        payload[currencyColumn] = accountValue
      }

      const { error } = await supabase
        .from(balanceTable)
        .insert([payload])

      if (error) throw error
      setShowAddBalance(false)
      setNewBalance({ amount: '', reason: '' })
      await loadBalanceData()

    } catch (err) {
      console.error('Error updating balance:', err.message)
    }
  }

  return (
    <div className="mb-8">
      <div className="flex justify-between items-center mb-4">
        <h2 className="text-2xl font-bold text-slate-100">{labels.balanceTitle}</h2>
        <button
          onClick={() => setShowAddBalance(prev => !prev)}
          className={`px-4 py-2 rounded-lg text-sm transition-colors border border-transparent ${classes.primaryAction}`}
        >
          {showAddBalance ? labels.newBalanceToggleCancel : labels.balanceToggleLabel}
        </button>
      </div>

      {hasMultipleAccounts ? (
        <div className="bg-zinc-900 border border-zinc-800 p-6 rounded-lg mb-6">
          <h3 className="text-lg text-slate-400 mb-4">{labels.balanceAccountsTitle}</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            {accounts.map(account => (
              <div key={account.value} className="p-4 bg-zinc-950/60 border border-zinc-800 rounded-lg">
                <p className="text-sm text-slate-400">{account.label}</p>
                <p className="text-3xl font-bold text-emerald-400">
                  ${(currentBalances[account.value] || 0).toFixed(2)}
                </p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="bg-zinc-900 border border-zinc-800 p-6 rounded-lg mb-6">
          <div className="text-center">
            <h3 className="text-lg text-slate-400">{labels.balanceHeroLabel}</h3>
            <p className="text-4xl font-bold text-emerald-400">${currentBalance.toFixed(2)}</p>
          </div>
        </div>
      )}

      {showAddBalance && (
        <form onSubmit={handleAddBalance} className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg mb-6">
          <h3 className="font-semibold mb-4 text-slate-100">{labels.addBalanceModalTitle}</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {hasMultipleAccounts && (
              <SelectField
                label={labels.balanceAccountLabel}
                value={selectedAccount}
                onChange={(e) => setSelectedAccount(e.target.value)}
                options={accounts}
                required
              />
            )}
            <InputField
              label="Amount (use negative for withdrawals)"
              type="number"
              step="0.01"
              value={newBalance.amount}
              onChange={(e) => setNewBalance(prev => ({ ...prev, amount: e.target.value }))}
              placeholder="e.g., 500.00 or -200.00"
              required
            />
            <InputField
              label="Reason"
              value={newBalance.reason}
              onChange={(e) => setNewBalance(prev => ({ ...prev, reason: e.target.value }))}
              placeholder={labels.addBalancePlaceholder}
            />
          </div>
          <div className="flex gap-4 mt-4">
            <button type="submit" className={`px-6 py-2 rounded-lg transition-colors ${classes.primaryAction}`}>
              {labels.addBalanceSubmit}
            </button>
            <button
              type="button"
              onClick={() => setShowAddBalance(false)}
              className="px-6 py-2 bg-zinc-700 hover:bg-zinc-800 text-white rounded-lg transition-colors"
            >
              {labels.newBalanceToggleCancel}
            </button>
          </div>
        </form>
      )}

      <div className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden">
        <h3 className="p-4 font-semibold border-b border-zinc-800 text-slate-100">{labels.historyTitle}</h3>
        <div className="max-h-60 overflow-y-auto">
          {loading ? (
            <div className="p-4 text-slate-400">Loading balance history...</div>
          ) : balanceHistory.length === 0 ? (
            <div className="p-4 text-slate-400">No balance history found.</div>
          ) : (
            balanceHistory.slice(0, 10).map((entry, index) => {
              const changeAmount = parseFloat(entry[changeAmountColumn]) || 0
              const balanceValue = parseFloat(entry[balanceColumn]) || 0
              const createdAt = entry[createdAtColumn]
              const currencyLabel = hasMultipleAccounts ? entry[currencyColumn] : null

              return (
                <div key={entry[idColumn] || index} className="p-4 border-b border-zinc-800 last:border-b-0">
                  <div className="flex justify-between items-center">
                    <div>
                      <p className="font-medium text-slate-100">{entry[reasonColumn]}</p>
                      {currencyLabel && <p className="text-xs text-slate-500">Account: {currencyLabel}</p>}
                      <p className="text-sm text-slate-400">
                        {createdAt ? `${new Date(createdAt).toLocaleDateString()} at ${new Date(createdAt).toLocaleTimeString()}` : '—'}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className={`font-semibold ${changeAmount >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                        {changeAmount >= 0 ? '+' : ''}${changeAmount.toFixed(2)}
                      </p>
                      <p className="text-sm text-slate-400">Balance: ${balanceValue.toFixed(2)}</p>
                    </div>
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>
    </div>
  )
}

const UpdateTradeView = ({ setCurrentView, setMessage, message, isSubmitting, setIsSubmitting, config }) => {
  const { tables, tradeColumns, balanceColumns, labels, classes, accounts = [] } = config
  const tradesTable = tables.trades
  const balanceTable = tables.balance
  const statusColumn = tradeColumns.status
  const entryDateColumn = tradeColumns.entryDate
  const instrumentColumn = tradeColumns.instrument
  const directionColumn = tradeColumns.direction
  const entryTypeColumn = tradeColumns.entryType
  const ruleColumn = tradeColumns.rule
  const zoneColumn = tradeColumns.zone
  const patternColumn = tradeColumns.pattern
  const stopSizeColumn = tradeColumns.stopSize
  const notesColumn = tradeColumns.notes
  const exitUrlColumn = tradeColumns.exitUrl
  const exitDateColumn = tradeColumns.exitDate
  const pnlColumn = tradeColumns.pnl
  const exitPriceColumn = tradeColumns.exitPrice
  const feesColumn = tradeColumns.fees
  const balanceCreatedAt = balanceColumns.createdAt
  const balanceValueColumn = balanceColumns.balance
  const changeAmountColumn = balanceColumns.changeAmount
  const reasonColumn = balanceColumns.reason
  const currencyColumn = balanceColumns.currency
  const accountField = tradeColumns.account
  const hasMultipleAccounts = accounts.length > 0 && currencyColumn
  const partialExitsTable = tables.partialExits

  const [openTrades, setOpenTrades] = useState([])
  const [selectedTrade, setSelectedTrade] = useState(null)
  const [loading, setLoading] = useState(true)
  const [updateData, setUpdateData] = useState({ exitUrl: '', pnl: '', notes: '', exitPrice: '', fees: '' })
  const [pnlTouched, setPnlTouched] = useState(false)
  const [selectedTradePartials, setSelectedTradePartials] = useState([])

  const handleSelectTrade = (trade) => {
    setSelectedTrade(trade)
    setUpdateData({ exitUrl: '', pnl: '', notes: '', exitPrice: '', fees: '' })
    setPnlTouched(false)
    setSelectedTradePartials([])
    if (partialExitsTable) {
      supabase.from(partialExitsTable).select('*').eq('trade_id', trade[tradeColumns.id]).then(({ data }) => {
        setSelectedTradePartials(data || [])
      })
    }
  }

  const handleExitPriceChange = (value) => {
    setUpdateData(prev => {
      const next = { ...prev, exitPrice: value }
      if (!pnlTouched && selectedTrade && exitPriceColumn) {
        const exitVal = parseFloat(value)
        const entryVal = parseFloat(selectedTrade[tradeColumns.premium] ?? 0)
        const totalContracts = parseFloat(selectedTrade[tradeColumns.contracts] ?? 0)
        const exitedContracts = selectedTradePartials.reduce((sum, p) => sum + (parseFloat(p.contracts_exited) || 0), 0)
        const remainingContracts = totalContracts - exitedContracts
        if (!isNaN(exitVal) && !isNaN(entryVal) && remainingContracts > 0) {
          const isShort = selectedTrade[tradeColumns.direction] === 'short'
          const suggested = isShort
            ? (entryVal - exitVal) * remainingContracts * 100
            : (exitVal - entryVal) * remainingContracts * 100
          next.pnl = suggested.toFixed(2)
        }
      }
      return next
    })
  }

  useEffect(() => {
    const loadOpenTrades = async () => {
      setLoading(true)
      try {
        const { data, error } = await supabase
          .from(tradesTable)
          .select('*')
          .eq(statusColumn, 'open')
          .order(entryDateColumn, { ascending: false })

        if (error) throw error
        setOpenTrades(data || [])
      } catch (err) {
        setMessage(`Error: ${err.message}`)
      }
      setLoading(false)
    }
    loadOpenTrades()
  }, [setMessage, tradesTable, statusColumn, entryDateColumn])

  const handleUpdateTrade = async (e) => {
    e.preventDefault()
    if (!selectedTrade) return
    setIsSubmitting(true)
    setMessage('')

    try {
      const pnlAmount = updateData.pnl ? parseFloat(updateData.pnl) : 0

      const updatePayload = {
        [exitDateColumn]: new Date().toISOString(),
        [exitUrlColumn]: updateData.exitUrl || null,
        [pnlColumn]: pnlAmount,
        [notesColumn]: updateData.notes || selectedTrade[notesColumn] || null,
        [statusColumn]: 'closed'
      }
      if (exitPriceColumn) updatePayload[exitPriceColumn] = updateData.exitPrice === '' ? null : parseFloat(updateData.exitPrice)
      if (feesColumn) updatePayload[feesColumn] = updateData.fees === '' ? null : parseFloat(updateData.fees)

      const { error } = await supabase
        .from(tradesTable)
        .update(updatePayload)
        .eq(tradeColumns.id, selectedTrade[tradeColumns.id])

      if (error) throw error

      if (pnlAmount !== 0) {
        const selectedAccount = accountField ? selectedTrade[accountField] : null
        let currentBalanceValue = 0

        if (hasMultipleAccounts && selectedAccount) {
          const { data: balanceHistory, error: balanceError } = await supabase
            .from(balanceTable)
            .select(`${balanceValueColumn}, ${currencyColumn}`)
            .eq(currencyColumn, selectedAccount)
            .order(balanceCreatedAt, { ascending: false })
            .limit(1)

          if (balanceError) throw balanceError
          currentBalanceValue = balanceHistory?.[0]?.[balanceValueColumn] || 0
        } else {
          const { data: balanceHistory, error: balanceError } = await supabase
            .from(balanceTable)
            .select(balanceValueColumn)
            .order(balanceCreatedAt, { ascending: false })
            .limit(1)

          if (balanceError) throw balanceError
          currentBalanceValue = balanceHistory?.[0]?.[balanceValueColumn] || 0
        }

        const newBalance = parseFloat(currentBalanceValue) + pnlAmount

        const balancePayload = {
          [balanceValueColumn]: newBalance,
          [changeAmountColumn]: pnlAmount,
          [reasonColumn]: `Trade P&L: ${selectedTrade[instrumentColumn]} ${selectedTrade[directionColumn] || ''}`,
          [balanceColumns.tradeId]: selectedTrade[tradeColumns.id]
        }

        if (hasMultipleAccounts && selectedAccount) {
          balancePayload[currencyColumn] = selectedAccount
        }

        const { error: balanceInsertError } = await supabase
          .from(balanceTable)
          .insert([balancePayload])

        if (balanceInsertError) throw balanceInsertError
      }

      const reminderKey = `journal_reminder_${selectedTrade[tradeColumns.id]}`
      localStorage.setItem(reminderKey, String(Date.now() + 7 * 24 * 60 * 60 * 1000))
      setMessage('Trade updated successfully! Balance automatically adjusted.')
      setSelectedTrade(null)
      setUpdateData({ exitUrl: '', pnl: '', notes: '', exitPrice: '', fees: '' })
      setPnlTouched(false)

      const { data: updatedTrades } = await supabase
        .from(tradesTable)
        .select('*')
        .eq(statusColumn, 'open')
        .order(entryDateColumn, { ascending: false })

      setOpenTrades(updatedTrades || [])
    } catch (err) {
      setMessage(`Error: ${err.message}`)
    }

    setIsSubmitting(false)
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button
        onClick={() => setCurrentView('menu')}
        className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors"
      >
        ← Back to Menu
      </button>
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">{config.labels.updateTradeButton}</h1>
        {message && (
          <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
            {message}
          </div>
        )}
        {loading ? <p className="text-slate-400">Loading open trades...</p> :
          openTrades.length === 0 ? <p className="text-slate-400">No open trades found.</p> :
          <div className="space-y-6">
            <h2 className="text-xl font-semibold">Open Trades ({openTrades.length})</h2>
            <div className="grid gap-4">
              {openTrades.map(trade => {
                const metaParts = []
                if (entryTypeColumn) metaParts.push(`Type: ${trade[entryTypeColumn] || '-'}`)
                if (ruleColumn) metaParts.push(`Context: ${trade[ruleColumn] || '-'}`)
                if (zoneColumn) metaParts.push(`Zone: ${trade[zoneColumn] || '-'}`)

                const optionParts = []
                if (tradeColumns.optionType) optionParts.push(`Option: ${(trade[tradeColumns.optionType] || '').toString().toUpperCase()}`)
                if (tradeColumns.strike) optionParts.push(`${labels.strikeLabel || 'Strike'}: ${trade[tradeColumns.strike] ?? '-'}`)
                if (tradeColumns.expiry) optionParts.push(`${labels.expiryLabel || 'Expiry'}: ${trade[tradeColumns.expiry] ? new Date(trade[tradeColumns.expiry]).toLocaleDateString() : '-'}`)
                if (tradeColumns.contracts) optionParts.push(`${labels.contractsLabel || 'Contracts'}: ${trade[tradeColumns.contracts] ?? '-'}`)
                if (tradeColumns.premium) optionParts.push(`${labels.premiumLabel || 'Premium'}: ${trade[tradeColumns.premium] ?? '-'}`)

                const futuresParts = []
                if (tradeColumns.entryPrice) futuresParts.push(`${labels.entryPriceLabel || 'Entry'}: ${trade[tradeColumns.entryPrice] ?? '-'}`)
                if (tradeColumns.dollarPerTick) futuresParts.push(`${labels.dollarPerTickLabel || '$/Tick'}: $${trade[tradeColumns.dollarPerTick] ?? '-'}`)
                if (tradeColumns.stopLossTicks) futuresParts.push(`${labels.stopLossTicksLabel || 'SL'}: ${trade[tradeColumns.stopLossTicks] ?? '-'} ticks`)
                if (tradeColumns.targetTicks) futuresParts.push(`${labels.targetTicksLabel || 'Target'}: ${trade[tradeColumns.targetTicks] ?? '-'} ticks`)

                return (
                  <div
                    key={trade[tradeColumns.id]}
                    className={`p-4 border rounded-lg cursor-pointer transition-colors ${selectedTrade?.[tradeColumns.id] === trade[tradeColumns.id] ? 'border-brand-500 bg-brand-900/30' : 'border-zinc-800 hover:border-zinc-700 bg-zinc-900'}`}
                    onClick={() => handleSelectTrade(trade)}
                  >
                    <div className="flex justify-between items-start gap-4">
                      <div className="space-y-1">
                        <h3 className="font-semibold text-lg">
                          {trade[instrumentColumn]}
                          {directionColumn && trade[directionColumn] ? ` - ${(trade[directionColumn] || '').toString().toUpperCase()}` : ''}
                        </h3>
                        <p className="text-slate-400 text-sm">Entry: {trade[entryDateColumn] ? new Date(trade[entryDateColumn]).toLocaleDateString() : '—'}</p>
                        {metaParts.length > 0 && <p className="text-slate-500 text-sm">{metaParts.join(' • ')}</p>}
                        {optionParts.length > 0 && <p className="text-slate-500 text-sm">{optionParts.join(' • ')}</p>}
                        {futuresParts.length > 0 && <p className="text-slate-500 text-sm">{futuresParts.join(' • ')}</p>}
                        {accountField && trade[accountField] && (
                          <p className="text-slate-500 text-sm">Account: {trade[accountField]}</p>
                        )}
                        {patternColumn && trade[patternColumn] && <p className="text-slate-500 text-sm">{config.labels.pattern}: {trade[patternColumn]}</p>}
                      </div>
                      <div className="text-right">
                        {stopSizeColumn && <p className="text-sm text-slate-400">Stop Size: {trade[stopSizeColumn] || '-'}</p>}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>

            {selectedTrade && (
              <div className="mt-8 p-6 bg-zinc-900 border border-zinc-800 rounded-lg">
                <h3 className="text-xl font-semibold mb-4">Close Trade: {selectedTrade[instrumentColumn]} - {(selectedTrade[directionColumn] || '').toString().toUpperCase()}</h3>
                <form onSubmit={handleUpdateTrade} className="space-y-4">
                  <InputField
                    label={config.labels.entryUrlLabel}
                    type="url"
                    value={updateData.exitUrl}
                    onChange={(e) => setUpdateData(prev => ({ ...prev, exitUrl: e.target.value }))}
                    placeholder="https://tradingview.com/chart/..."
                  />
                  {exitPriceColumn && (
                    <InputField
                      label="Exit Price (per contract)"
                      type="number"
                      step="0.01"
                      value={updateData.exitPrice}
                      onChange={(e) => handleExitPriceChange(e.target.value)}
                      placeholder="e.g., 1.20"
                    />
                  )}
                  {feesColumn && (
                    <InputField
                      label="Fees ($)"
                      type="number"
                      step="0.01"
                      value={updateData.fees}
                      onChange={(e) => setUpdateData(prev => ({ ...prev, fees: e.target.value }))}
                      placeholder="Total commissions for this trade"
                    />
                  )}
                  <InputField
                    label={config.labels.pnlLabel}
                    type="number"
                    step="0.01"
                    value={updateData.pnl}
                    onChange={(e) => { setPnlTouched(true); setUpdateData(prev => ({ ...prev, pnl: e.target.value })) }}
                    placeholder="e.g., 150.00 or -75.50"
                    required
                  />
                  <div className="mb-4">
                    <label className="block text-sm font-medium mb-2 text-slate-300">{config.labels.notesLabel}</label>
                    <textarea
                      value={updateData.notes}
                      onChange={(e) => setUpdateData(prev => ({ ...prev, notes: e.target.value }))}
                      placeholder="Exit reasons, lessons learned..."
                      rows="3"
                      className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400"
                    />
                  </div>
                  <div className="flex gap-4">
                    <button
                      type="button"
                      onClick={() => setSelectedTrade(null)}
                      className="px-6 py-2 bg-zinc-700 hover:bg-zinc-800 text-white rounded-lg transition-colors"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      className="px-6 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-semibold transition-colors"
                      disabled={isSubmitting}
                    >
                      {isSubmitting ? 'Closing...' : 'Close Trade'}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        }
      </div>
    </div>
  )
}

const EditTradeView = ({ setCurrentView, config }) => {
  const { tables, tradeColumns, labels, classes, tickPresets = [] } = config
  const tradesTable = tables.trades
  const idColumn = tradeColumns.id
  const instrumentColumn = tradeColumns.instrument
  const directionColumn = tradeColumns.direction
  const statusColumn = tradeColumns.status
  const entryDateColumn = tradeColumns.entryDate

  const [allTrades, setAllTrades] = useState([])
  const [loading, setLoading] = useState(true)
  const [selectedTrade, setSelectedTrade] = useState(null)
  const [editData, setEditData] = useState({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      try {
        const { data, error } = await supabase
          .from(tradesTable)
          .select('*')
          .order(entryDateColumn, { ascending: false })
        if (error) throw error
        setAllTrades(data || [])
      } catch (err) {
        setMessage(`Error loading trades: ${err.message}`)
      }
      setLoading(false)
    }
    load()
  }, [tradesTable, entryDateColumn])

  const handleSelectTrade = (trade) => {
    setSelectedTrade(trade)
    const data = {}
    data.instrument = trade[instrumentColumn] || ''
    if (tradeColumns.direction) data.direction = trade[directionColumn] || ''
    if (tradeColumns.optionType) data.optionType = trade[tradeColumns.optionType] || ''
    if (tradeColumns.strike) data.strike = trade[tradeColumns.strike] ?? ''
    if (tradeColumns.expiry) data.expiry = trade[tradeColumns.expiry] ? trade[tradeColumns.expiry].split('T')[0] : ''
    if (tradeColumns.contracts) data.contracts = trade[tradeColumns.contracts] ?? ''
    if (tradeColumns.premium) data.premium = trade[tradeColumns.premium] ?? ''
    if (tradeColumns.entryStockPrice) data.entryStockPrice = trade[tradeColumns.entryStockPrice] ?? ''
    if (tradeColumns.delta) data.delta = trade[tradeColumns.delta] ?? ''
    if (tradeColumns.gamma) data.gamma = trade[tradeColumns.gamma] ?? ''
    if (tradeColumns.theta) data.theta = trade[tradeColumns.theta] ?? ''
    if (tradeColumns.vega) data.vega = trade[tradeColumns.vega] ?? ''
    if (tradeColumns.slStockPrice) data.slStockPrice = trade[tradeColumns.slStockPrice] ?? ''
    if (tradeColumns.tpStockPrice) data.tpStockPrice = trade[tradeColumns.tpStockPrice] ?? ''
    if (tradeColumns.entryPrice) data.entryPrice = trade[tradeColumns.entryPrice] ?? ''
    if (tradeColumns.lotSize) data.lotSize = trade[tradeColumns.lotSize] ?? ''
    if (tradeColumns.stopLossPips) data.stopLossPips = trade[tradeColumns.stopLossPips] ?? ''
    if (tradeColumns.takeProfitPips) data.takeProfitPips = trade[tradeColumns.takeProfitPips] ?? ''
    if (tradeColumns.dollarPerTick) data.dollarPerTick = trade[tradeColumns.dollarPerTick] ?? ''
    if (tradeColumns.stopLossTicks) data.stopLossTicks = trade[tradeColumns.stopLossTicks] ?? ''
    if (tradeColumns.targetTicks) data.targetTicks = trade[tradeColumns.targetTicks] ?? ''
    if (tradeColumns.forecastUrl) data.forecastUrl = trade[tradeColumns.forecastUrl] || ''
    if (tradeColumns.entryUrl) data.entryUrl = trade[tradeColumns.entryUrl] || ''
    if (tradeColumns.notes) data.notes = trade[tradeColumns.notes] || ''
    if (tradeColumns.entryDate) data.entryDate = trade[entryDateColumn] ? trade[entryDateColumn].split('T')[0] : ''
    if (tradeColumns.exitPrice) data.exitPrice = trade[tradeColumns.exitPrice] ?? ''
    if (tradeColumns.fees) data.fees = trade[tradeColumns.fees] ?? ''
    if (tradeColumns.riskAtEntry) data.riskAtEntry = trade[tradeColumns.riskAtEntry] ?? ''
    setEditData(data)
    setMessage('')
  }

  const handleSave = async (e) => {
    e.preventDefault()
    setIsSubmitting(true)
    setMessage('')
    try {
      const payload = {}
      const set = (col, val) => { if (col) payload[col] = val }
      set(instrumentColumn, config.uppercaseInstrument ? (editData.instrument || '').toUpperCase() : editData.instrument)
      set(tradeColumns.direction, editData.direction || null)
      set(tradeColumns.optionType, editData.optionType || null)
      set(tradeColumns.strike, editData.strike === '' ? null : (editData.strike != null ? parseFloat(editData.strike) : null))
      set(tradeColumns.expiry, editData.expiry || null)
      set(tradeColumns.contracts, editData.contracts === '' ? null : (editData.contracts != null ? parseFloat(editData.contracts) : null))
      set(tradeColumns.premium, editData.premium === '' ? null : (editData.premium != null ? parseFloat(editData.premium) : null))
      set(tradeColumns.entryStockPrice, editData.entryStockPrice === '' ? null : (editData.entryStockPrice != null ? parseFloat(editData.entryStockPrice) : null))
      set(tradeColumns.delta, editData.delta === '' ? null : (editData.delta != null ? parseFloat(editData.delta) : null))
      set(tradeColumns.gamma, editData.gamma === '' ? null : (editData.gamma != null ? parseFloat(editData.gamma) : null))
      set(tradeColumns.theta, editData.theta === '' ? null : (editData.theta != null ? parseFloat(editData.theta) : null))
      set(tradeColumns.vega, editData.vega === '' ? null : (editData.vega != null ? parseFloat(editData.vega) : null))
      set(tradeColumns.slStockPrice, editData.slStockPrice === '' ? null : (editData.slStockPrice != null ? parseFloat(editData.slStockPrice) : null))
      set(tradeColumns.tpStockPrice, editData.tpStockPrice === '' ? null : (editData.tpStockPrice != null ? parseFloat(editData.tpStockPrice) : null))
      set(tradeColumns.entryPrice, editData.entryPrice === '' ? null : (editData.entryPrice != null ? parseFloat(editData.entryPrice) : null))
      set(tradeColumns.lotSize, editData.lotSize === '' ? null : (editData.lotSize != null ? parseFloat(editData.lotSize) : null))
      set(tradeColumns.stopLossPips, editData.stopLossPips === '' ? null : (editData.stopLossPips != null ? parseFloat(editData.stopLossPips) : null))
      set(tradeColumns.takeProfitPips, editData.takeProfitPips === '' ? null : (editData.takeProfitPips != null ? parseFloat(editData.takeProfitPips) : null))
      set(tradeColumns.dollarPerTick, editData.dollarPerTick === '' ? null : (editData.dollarPerTick != null ? parseFloat(editData.dollarPerTick) : null))
      set(tradeColumns.stopLossTicks, editData.stopLossTicks === '' ? null : (editData.stopLossTicks != null ? parseInt(editData.stopLossTicks) : null))
      set(tradeColumns.targetTicks, editData.targetTicks === '' ? null : (editData.targetTicks != null ? parseInt(editData.targetTicks) : null))
      set(tradeColumns.forecastUrl, editData.forecastUrl || null)
      set(tradeColumns.entryUrl, editData.entryUrl || null)
      set(tradeColumns.notes, editData.notes || null)
      if (tradeColumns.entryDate && editData.entryDate) set(tradeColumns.entryDate, editData.entryDate)
      set(tradeColumns.exitPrice, editData.exitPrice === '' ? null : (editData.exitPrice != null ? parseFloat(editData.exitPrice) : null))
      set(tradeColumns.fees, editData.fees === '' ? null : (editData.fees != null ? parseFloat(editData.fees) : null))
      set(tradeColumns.riskAtEntry, editData.riskAtEntry === '' ? null : (editData.riskAtEntry != null ? parseFloat(editData.riskAtEntry) : null))

      const { error } = await supabase.from(tradesTable).update(payload).eq(idColumn, selectedTrade[idColumn])
      if (error) throw error
      setMessage('Trade updated successfully!')
      const updated = allTrades.map(t => t[idColumn] === selectedTrade[idColumn] ? { ...t, ...payload } : t)
      setAllTrades(updated)
      setSelectedTrade(null)
      setEditData({})
    } catch (err) {
      setMessage(`Error: ${err.message}`)
    }
    setIsSubmitting(false)
  }

  const filteredTrades = allTrades.filter(t => {
    if (!searchQuery) return true
    const q = searchQuery.toLowerCase()
    return (t[instrumentColumn] || '').toLowerCase().includes(q)
  })

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">{labels.editTradeButton || 'Edit Trade'}</h1>
        {message && (
          <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
            {message}
          </div>
        )}
        {loading ? <p className="text-slate-400">Loading trades...</p> : (
          <div className="space-y-6">
            {!selectedTrade && (
              <>
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by ticker..."
                  className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-blue-500 focus:outline-none placeholder-slate-400"
                />
                <div className="grid gap-3">
                  {filteredTrades.map(trade => (
                    <div
                      key={trade[idColumn]}
                      onClick={() => handleSelectTrade(trade)}
                      className="p-4 bg-zinc-900 border border-zinc-800 hover:border-slate-500 rounded-lg cursor-pointer transition-colors"
                    >
                      <div className="flex justify-between items-center">
                        <div>
                          <span className="font-semibold text-slate-100">{trade[instrumentColumn]}</span>
                          {directionColumn && <span className="ml-2 text-slate-400 text-sm">{(trade[directionColumn] || '').toUpperCase()}</span>}
                          {tradeColumns.optionType && <span className="ml-2 text-slate-400 text-sm">{(trade[tradeColumns.optionType] || '').toUpperCase()}</span>}
                          {tradeColumns.strike && <span className="ml-2 text-slate-500 text-sm">@{trade[tradeColumns.strike]}</span>}
                          <p className="text-slate-500 text-xs mt-1">{trade[entryDateColumn] ? new Date(trade[entryDateColumn]).toLocaleDateString() : '—'}</p>
                        </div>
                        <div className="text-right">
                          <span className={`text-xs px-2 py-1 rounded-full ${trade[statusColumn] === 'open' ? 'bg-emerald-900/40 text-emerald-400' : 'bg-zinc-800 text-slate-400'}`}>
                            {trade[statusColumn]}
                          </span>
                          {trade[tradeColumns.pnl] != null && (
                            <p className={`text-sm font-semibold mt-1 ${parseFloat(trade[tradeColumns.pnl]) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              ${parseFloat(trade[tradeColumns.pnl]).toFixed(2)}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  ))}
                  {filteredTrades.length === 0 && <p className="text-slate-500">No trades found.</p>}
                </div>
              </>
            )}

            {selectedTrade && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6">
                <div className="flex justify-between items-center mb-6">
                  <h2 className="text-xl font-semibold">Editing: {selectedTrade[instrumentColumn]}</h2>
                  <button onClick={() => { setSelectedTrade(null); setEditData({}) }} className="text-slate-400 hover:text-slate-200 text-sm">← Back to list</button>
                </div>
                <form onSubmit={handleSave} className="space-y-4">
                  <InputField label={labels.instrument || 'Ticker'} value={editData.instrument || ''} onChange={(e) => setEditData(p => ({ ...p, instrument: e.target.value }))} required />
                  {tradeColumns.entryDate && (
                    <InputField label="Entry Date" type="date" value={editData.entryDate || ''} onChange={(e) => setEditData(p => ({ ...p, entryDate: e.target.value }))} />
                  )}
                  {tradeColumns.direction && (
                    <SelectField
                      label={labels.directionLabel || 'Direction'}
                      value={editData.direction || ''}
                      onChange={(e) => setEditData(p => ({ ...p, direction: e.target.value }))}
                      options={config.directionOptions || [{ value: 'long', label: 'Long' }, { value: 'short', label: 'Short' }]}
                    />
                  )}
                  {tradeColumns.optionType && config.optionTypeOptions && (
                    <SelectField
                      label={labels.optionTypeLabel || 'Option Type'}
                      value={editData.optionType || ''}
                      onChange={(e) => setEditData(p => ({ ...p, optionType: e.target.value }))}
                      options={config.optionTypeOptions}
                    />
                  )}
                  {tradeColumns.strike && (
                    <InputField label={labels.strikeLabel || 'Strike Price ($)'} type="number" step="0.01" value={editData.strike ?? ''} onChange={(e) => setEditData(p => ({ ...p, strike: e.target.value }))} />
                  )}
                  {tradeColumns.expiry && (
                    <InputField label={labels.expiryLabel || 'Expiration Date'} type="date" value={editData.expiry || ''} onChange={(e) => setEditData(p => ({ ...p, expiry: e.target.value }))} />
                  )}
                  {tradeColumns.contracts && (
                    <InputField label={labels.contractsLabel || 'Contracts'} type="number" step="1" value={editData.contracts ?? ''} onChange={(e) => setEditData(p => ({ ...p, contracts: e.target.value }))} />
                  )}
                  {tradeColumns.premium && (
                    <InputField label={labels.premiumLabel || 'Premium ($ per contract)'} type="number" step="0.01" value={editData.premium ?? ''} onChange={(e) => setEditData(p => ({ ...p, premium: e.target.value }))} />
                  )}
                  {tradeColumns.entryStockPrice && (
                    <InputField label={labels.entryStockPriceLabel || 'Entry Stock Price ($)'} type="number" step="0.01" value={editData.entryStockPrice ?? ''} onChange={(e) => setEditData(p => ({ ...p, entryStockPrice: e.target.value }))} />
                  )}
                  {tradeColumns.delta && (
                    <InputField label={labels.deltaLabel || 'Delta'} type="number" step="0.001" value={editData.delta ?? ''} onChange={(e) => setEditData(p => ({ ...p, delta: e.target.value }))} />
                  )}
                  {tradeColumns.gamma && (
                    <InputField label={labels.gammaLabel || 'Gamma'} type="number" step="0.001" value={editData.gamma ?? ''} onChange={(e) => setEditData(p => ({ ...p, gamma: e.target.value }))} />
                  )}
                  {tradeColumns.theta && (
                    <InputField label={labels.thetaLabel || 'Theta (Θ)'} type="number" step="0.001" value={editData.theta ?? ''} onChange={(e) => setEditData(p => ({ ...p, theta: e.target.value }))} />
                  )}
                  {tradeColumns.vega && (
                    <InputField label={labels.vegaLabel || 'Vega (V)'} type="number" step="0.001" value={editData.vega ?? ''} onChange={(e) => setEditData(p => ({ ...p, vega: e.target.value }))} />
                  )}
                  {tradeColumns.slStockPrice && (
                    <InputField label={labels.slStockPriceLabel || 'SL Stock Price ($)'} type="number" step="0.01" value={editData.slStockPrice ?? ''} onChange={(e) => setEditData(p => ({ ...p, slStockPrice: e.target.value }))} />
                  )}
                  {tradeColumns.tpStockPrice && (
                    <InputField label={labels.tpStockPriceLabel || 'TP Stock Price ($)'} type="number" step="0.01" value={editData.tpStockPrice ?? ''} onChange={(e) => setEditData(p => ({ ...p, tpStockPrice: e.target.value }))} />
                  )}
                  {tradeColumns.entryPrice && (
                    <InputField label={labels.entryPriceLabel || 'Entry Price'} type="number" step="0.00001" value={editData.entryPrice ?? ''} onChange={(e) => setEditData(p => ({ ...p, entryPrice: e.target.value }))} />
                  )}
                  {tradeColumns.lotSize && (
                    <InputField label={labels.lotSizeLabel || 'Lot Size'} type="number" step="0.01" value={editData.lotSize ?? ''} onChange={(e) => setEditData(p => ({ ...p, lotSize: e.target.value }))} />
                  )}
                  {tradeColumns.stopLossPips && (
                    <InputField label={labels.stopLossPipsLabel || 'Stop Loss (Pips)'} type="number" step="0.1" value={editData.stopLossPips ?? ''} onChange={(e) => setEditData(p => ({ ...p, stopLossPips: e.target.value }))} />
                  )}
                  {tradeColumns.takeProfitPips && (
                    <InputField label={labels.takeProfitPipsLabel || 'Take Profit (Pips)'} type="number" step="0.1" value={editData.takeProfitPips ?? ''} onChange={(e) => setEditData(p => ({ ...p, takeProfitPips: e.target.value }))} />
                  )}
                  {tradeColumns.dollarPerTick && (
                    <div className="mb-4">
                      <label className="block text-sm font-medium mb-2 text-slate-300">{labels.dollarPerTickLabel || 'Dollar per Tick ($)'}</label>
                      {tickPresets.length > 0 && (
                        <div className="flex flex-wrap gap-2 mb-2">
                          {tickPresets.map(preset => (
                            <button key={preset.symbol} type="button" onClick={() => setEditData(p => ({ ...p, dollarPerTick: preset.dollarPerTick.toString() }))}
                              className={`px-2 py-1 rounded text-xs border transition-colors ${editData.dollarPerTick === preset.dollarPerTick.toString() ? 'bg-white text-black border-white' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>
                              {preset.symbol} (${preset.dollarPerTick})
                            </button>
                          ))}
                        </div>
                      )}
                      <input type="number" step="0.01" value={editData.dollarPerTick ?? ''} onChange={(e) => setEditData(p => ({ ...p, dollarPerTick: e.target.value }))} className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400" />
                    </div>
                  )}
                  {tradeColumns.stopLossTicks && (
                    <InputField label={labels.stopLossTicksLabel || 'Stop Loss (Ticks)'} type="number" step="1" value={editData.stopLossTicks ?? ''} onChange={(e) => setEditData(p => ({ ...p, stopLossTicks: e.target.value }))} />
                  )}
                  {tradeColumns.targetTicks && (
                    <InputField label={labels.targetTicksLabel || 'Target (Ticks)'} type="number" step="1" value={editData.targetTicks ?? ''} onChange={(e) => setEditData(p => ({ ...p, targetTicks: e.target.value }))} />
                  )}
                  {tradeColumns.forecastUrl && (
                    <InputField label={labels.forecastUrlLabel || 'Forecast URL'} type="url" value={editData.forecastUrl || ''} onChange={(e) => setEditData(p => ({ ...p, forecastUrl: e.target.value }))} placeholder="https://tradingview.com/chart/..." />
                  )}
                  {tradeColumns.entryUrl && (
                    <InputField label={labels.entryUrlLabel || 'Entry Chart URL'} type="url" value={editData.entryUrl || ''} onChange={(e) => setEditData(p => ({ ...p, entryUrl: e.target.value }))} placeholder="https://tradingview.com/chart/..." />
                  )}
                  {tradeColumns.notes && (
                    <div className="mb-4">
                      <label className="block text-sm font-medium mb-2 text-slate-300">{labels.notesLabel || 'Notes'}</label>
                      <textarea value={editData.notes || ''} onChange={(e) => setEditData(p => ({ ...p, notes: e.target.value }))} rows="3" className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400" />
                    </div>
                  )}
                  {tradeColumns.exitPrice && (
                    <InputField label="Exit Price (per contract)" type="number" step="0.01" value={editData.exitPrice ?? ''} onChange={(e) => setEditData(p => ({ ...p, exitPrice: e.target.value }))} />
                  )}
                  {tradeColumns.fees && (
                    <InputField label="Fees ($)" type="number" step="0.01" value={editData.fees ?? ''} onChange={(e) => setEditData(p => ({ ...p, fees: e.target.value }))} />
                  )}
                  {tradeColumns.riskAtEntry && (
                    <InputField label="Risk at Entry ($)" type="number" step="0.01" value={editData.riskAtEntry ?? ''} onChange={(e) => setEditData(p => ({ ...p, riskAtEntry: e.target.value }))} />
                  )}
                  <div className="flex gap-3 pt-2">
                    <button type="button" onClick={() => { setSelectedTrade(null); setEditData({}) }} className="px-6 py-2 bg-zinc-700 hover:bg-zinc-800 text-white rounded-lg transition-colors">Cancel</button>
                    <button type="submit" disabled={isSubmitting} className={`flex-1 px-6 py-3 rounded-lg font-semibold transition-colors ${isSubmitting ? 'bg-zinc-700 cursor-not-allowed' : classes.primaryAction}`}>
                      {isSubmitting ? 'Saving...' : 'Save Changes'}
                    </button>
                  </div>
                </form>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const TAG_COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#FF6B7A', '#f97316', '#eab308', '#2DD4A0', '#06b6d4', '#3b82f6', '#a3e635']

const ManageTagsView = ({ setCurrentView }) => {
  const [tags, setTags] = useState([])
  const [newName, setNewName] = useState('')
  const [newColor, setNewColor] = useState(TAG_COLORS[0])
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from('trade_tags').select('*').order('name')
      setTags(data || [])
      setLoading(false)
    }
    load()
  }, [])

  const handleCreate = async (e) => {
    e.preventDefault()
    if (!newName.trim()) return
    const { data, error } = await supabase.from('trade_tags').insert([{ name: newName.trim(), color: newColor }]).select().single()
    if (error) { setMessage(`Error: ${error.message}`); return }
    setTags(prev => [...prev, data].sort((a, b) => a.name.localeCompare(b.name)))
    setNewName('')
    setMessage(`Tag "${data.name}" created!`)
  }

  const handleDelete = async (tag) => {
    const { error } = await supabase.from('trade_tags').delete().eq('id', tag.id)
    if (error) { setMessage(`Error: ${error.message}`); return }
    setTags(prev => prev.filter(t => t.id !== tag.id))
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Manage Tags</h1>
        {message && <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>{message}</div>}
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-6">
          <h2 className="text-lg font-semibold mb-4">Create New Tag</h2>
          <form onSubmit={handleCreate} className="space-y-4">
            <InputField label="Tag Name" value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. High Conviction" required />
            <div>
              <label className="block text-sm font-medium mb-2 text-slate-300">Color</label>
              <div className="flex gap-2 flex-wrap">
                {TAG_COLORS.map(c => (
                  <button key={c} type="button" onClick={() => setNewColor(c)}
                    className={`w-8 h-8 rounded-full border-2 transition-all ${newColor === c ? 'border-white scale-110' : 'border-transparent'}`}
                    style={{ backgroundColor: c }} />
                ))}
              </div>
            </div>
            <button type="submit" className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold transition-colors">Create Tag</button>
          </form>
        </div>
        {loading ? <p className="text-slate-400">Loading tags...</p> : (
          <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6">
            <h2 className="text-lg font-semibold mb-4">Your Tags ({tags.length})</h2>
            {tags.length === 0 ? <p className="text-slate-400">No tags yet.</p> : (
              <div className="space-y-2">
                {tags.map(tag => (
                  <div key={tag.id} className="flex items-center justify-between p-3 bg-zinc-800/50 rounded-lg">
                    <div className="flex items-center gap-3">
                      <div className="w-4 h-4 rounded-full shrink-0" style={{ backgroundColor: tag.color }} />
                      <span className="text-slate-200">{tag.name}</span>
                    </div>
                    <button onClick={() => handleDelete(tag)} className="text-slate-500 hover:text-red-400 transition-colors text-sm">Delete</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const ManageAccountsView = ({ setCurrentView, config }) => {
  const [accounts, setAccounts] = useState([])
  const [loading, setLoading] = useState(true)
  const [newLabel, setNewLabel] = useState('')
  const [message, setMessage] = useState('')

  const loadAccounts = async () => {
    setLoading(true)
    const { data } = await supabase.from('trading_accounts').select('*')
      .eq('workspace', config.key).order('sort_order', { ascending: true })
    setAccounts(data || [])
    setLoading(false)
  }
  useEffect(() => { loadAccounts() }, [config.key])

  const slugify = (label) => label.trim().toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')

  const handleAdd = async (e) => {
    e.preventDefault()
    const label = newLabel.trim()
    if (!label) return
    const base = slugify(label)
    let value = base
    const existingValues = new Set(accounts.map(a => a.value))
    let suffix = 2
    while (existingValues.has(value)) { value = `${base}-${suffix++}` }

    const maxSort = accounts.reduce((m, a) => Math.max(m, a.sort_order || 0), -1)
    const { error } = await supabase.from('trading_accounts').insert([{
      workspace: config.key, value, label, sort_order: maxSort + 1
    }])
    if (error) { setMessage(`Error: ${error.message}`); return }
    setNewLabel('')
    setMessage(`Added "${label}."`)
    loadAccounts()
  }

  const handleDelete = async (account) => {
    const [{ count: tradeCount }, { count: balanceCount }] = await Promise.all([
      supabase.from(config.tables.trades).select('*', { count: 'exact', head: true })
        .eq(config.tradeColumns.account, account.value),
      supabase.from(config.tables.balance).select('*', { count: 'exact', head: true })
        .eq(config.balanceColumns.currency, account.value),
    ])
    const inUse = (tradeCount || 0) + (balanceCount || 0) > 0

    if (inUse) {
      const archive = window.confirm(
        `"${account.label}" has ${tradeCount || 0} trade(s) and ${balanceCount || 0} balance ` +
        `record(s). It can't be deleted without losing that history. Archive it instead? ` +
        `Archived accounts stop appearing in new-trade and balance dropdowns, but past ` +
        `records keep showing "${account.label}."`
      )
      if (!archive) return
      const { error } = await supabase.from('trading_accounts')
        .update({ archived: true }).eq('id', account.id)
      if (error) { setMessage(`Error: ${error.message}`); return }
      setMessage(`Archived "${account.label}."`)
      loadAccounts()
      return
    }

    if (!window.confirm(`Delete "${account.label}"? This account has no trades or balance history, so this is permanent.`)) return
    const { error } = await supabase.from('trading_accounts').delete().eq('id', account.id)
    if (error) { setMessage(`Error: ${error.message}`); return }
    setMessage(`Deleted "${account.label}."`)
    loadAccounts()
  }

  const handleUnarchive = async (account) => {
    const { error } = await supabase.from('trading_accounts')
      .update({ archived: false }).eq('id', account.id)
    if (error) { setMessage(`Error: ${error.message}`); return }
    loadAccounts()
  }

  const activeAccounts = accounts.filter(a => !a.archived)
  const archivedAccounts = accounts.filter(a => a.archived)

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Manage Accounts</h1>
        {message && <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>{message}</div>}
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-6">
          <h2 className="text-lg font-semibold mb-4">Add New Account</h2>
          <form onSubmit={handleAdd} className="flex gap-3 items-end">
            <div className="flex-1">
              <InputField label="Account Label" value={newLabel} onChange={e => setNewLabel(e.target.value)} placeholder="e.g. Margin" required />
            </div>
            <button type="submit" className="px-6 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-semibold transition-colors">Add</button>
          </form>
        </div>
        {loading ? <p className="text-slate-400">Loading accounts...</p> : (
          <>
            <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-6">
              <h2 className="text-lg font-semibold mb-4">Active Accounts ({activeAccounts.length})</h2>
              {activeAccounts.length === 0 ? <p className="text-slate-400">No active accounts.</p> : (
                <div className="space-y-2">
                  {activeAccounts.map(account => (
                    <div key={account.id} className="flex items-center justify-between p-3 bg-zinc-800/50 rounded-lg">
                      <span className="text-slate-200">{account.label}</span>
                      <button onClick={() => handleDelete(account)} className="text-slate-500 hover:text-red-400 transition-colors text-sm">Delete</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            {archivedAccounts.length > 0 && (
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6">
                <h2 className="text-lg font-semibold mb-4 text-slate-400">Archived ({archivedAccounts.length})</h2>
                <div className="space-y-2">
                  {archivedAccounts.map(account => (
                    <div key={account.id} className="flex items-center justify-between p-3 bg-zinc-800/30 rounded-lg">
                      <span className="text-slate-500">{account.label}</span>
                      <button onClick={() => handleUnarchive(account)} className="text-slate-500 hover:text-emerald-400 transition-colors text-sm">Unarchive</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const TagPicker = ({ tradeId, tagLinksTable }) => {
  const [allTags, setAllTags] = useState([])
  const [linkedTagIds, setLinkedTagIds] = useState(new Set())
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (!tradeId || !tagLinksTable) return
    const load = async () => {
      const [tagsRes, linksRes] = await Promise.all([
        supabase.from('trade_tags').select('*').order('name'),
        supabase.from(tagLinksTable).select('tag_id').eq('trade_id', tradeId)
      ])
      setAllTags(tagsRes.data || [])
      setLinkedTagIds(new Set((linksRes.data || []).map(l => l.tag_id)))
      setLoading(false)
    }
    load()
  }, [tradeId, tagLinksTable])

  const toggle = async (tagId) => {
    if (linkedTagIds.has(tagId)) {
      await supabase.from(tagLinksTable).delete().eq('trade_id', tradeId).eq('tag_id', tagId)
      setLinkedTagIds(prev => { const s = new Set(prev); s.delete(tagId); return s })
    } else {
      await supabase.from(tagLinksTable).insert([{ trade_id: tradeId, tag_id: tagId }])
      setLinkedTagIds(prev => new Set([...prev, tagId]))
    }
  }

  if (loading || allTags.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {allTags.map(tag => (
        <button key={tag.id} onClick={() => toggle(tag.id)}
          className={`px-2 py-0.5 rounded-full text-xs font-medium border transition-all ${linkedTagIds.has(tag.id) ? 'text-white border-transparent' : 'text-slate-400 border-zinc-700 hover:border-slate-400 bg-transparent'}`}
          style={linkedTagIds.has(tag.id) ? { backgroundColor: tag.color, borderColor: tag.color } : {}}>
          {tag.name}
        </button>
      ))}
    </div>
  )
}

const PartialExitView = ({ setCurrentView, config }) => {
  const { tables, tradeColumns, balanceColumns, classes, accounts = [] } = config
  const tradesTable = tables.trades
  const partialExitsTable = tables.partialExits
  const idColumn = tradeColumns.id
  const instrumentColumn = tradeColumns.instrument
  const directionColumn = tradeColumns.direction
  const statusColumn = tradeColumns.status
  const entryDateColumn = tradeColumns.entryDate
  const contractsColumn = tradeColumns.contracts
  const balanceTable = tables.balance
  const accountField = tradeColumns.account
  const currencyColumn = balanceColumns.currency
  const hasMultipleAccounts = accounts.length > 0 && currencyColumn

  const [openTrades, setOpenTrades] = useState([])
  const [selectedTrade, setSelectedTrade] = useState(null)
  const [partialExits, setPartialExits] = useState([])
  const [formData, setFormData] = useState({ contractsExited: '', exitValue: '', notes: '', exitUrl: '', fees: '' })
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)

  const isOptions = Boolean(tradeColumns.premium)

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      try {
        const { data, error } = await supabase.from(tradesTable).select('*').eq(statusColumn, 'open').order(entryDateColumn, { ascending: false })
        if (error) throw error
        setOpenTrades(data || [])
      } catch (err) {
        setMessage(`Error: ${err.message}`)
      }
      setLoading(false)
    }
    load()
  }, [tradesTable, statusColumn, entryDateColumn])

  const loadPartialExits = async (tradeId) => {
    if (!partialExitsTable) return
    const { data } = await supabase.from(partialExitsTable).select('*').eq('trade_id', tradeId).order('created_at', { ascending: false })
    setPartialExits(data || [])
  }

  const handleSelectTrade = (trade) => {
    setSelectedTrade(trade)
    setFormData({ contractsExited: '', exitValue: '', notes: '', exitUrl: '', fees: '' })
    setMessage('')
    loadPartialExits(trade[idColumn])
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!selectedTrade || !partialExitsTable) return
    setIsSubmitting(true)
    setMessage('')
    try {
      const n = parseInt(formData.contractsExited)
      const exitVal = parseFloat(formData.exitValue)
      const entryVal = isOptions
        ? parseFloat(selectedTrade[tradeColumns.premium] ?? 0)
        : parseFloat(selectedTrade[tradeColumns.entryPrice] ?? 0)

      let pnl
      if (isOptions) {
        pnl = (exitVal - entryVal) * n * 100
      } else {
        const dpt = parseFloat(selectedTrade[tradeColumns.dollarPerTick] ?? 0)
        pnl = (exitVal - entryVal) * (1 / 0.25) * dpt * n
      }

      const payload = {
        trade_id: selectedTrade[idColumn],
        contracts_exited: n,
        [isOptions ? 'exit_premium' : 'exit_price']: exitVal,
        pnl,
        notes: formData.notes || null,
        exit_url: formData.exitUrl || null,
        fees: formData.fees === '' ? null : parseFloat(formData.fees)
      }
      const { error } = await supabase.from(partialExitsTable).insert([payload])
      if (error) throw error

      const tradeAccount = accountField ? selectedTrade[accountField] : null
      const useAccount = Boolean(hasMultipleAccounts && tradeAccount)

      let balQuery = supabase.from(balanceTable).select('*')
      if (useAccount) balQuery = balQuery.eq(currencyColumn, tradeAccount)
      const { data: balHistory, error: balFetchError } = await balQuery
        .order(balanceColumns.createdAt, { ascending: false }).limit(1)
      if (balFetchError) throw balFetchError
      const currentBal = balHistory?.[0] ? parseFloat(balHistory[0][balanceColumns.balance]) || 0 : 0

      const { error: balInsertError } = await supabase.from(balanceTable).insert([{
        [balanceColumns.balance]: currentBal + pnl,
        [balanceColumns.changeAmount]: pnl,
        [balanceColumns.reason]: `Partial exit: ${selectedTrade[instrumentColumn]} (${n} contracts)`,
        [balanceColumns.tradeId]: selectedTrade[idColumn],
        ...(useAccount ? { [currencyColumn]: tradeAccount } : {}),
      }])
      if (balInsertError) throw balInsertError

      setMessage(`Partial exit logged! P&L: $${pnl.toFixed(2)}`)
      setFormData({ contractsExited: '', exitValue: '', notes: '', exitUrl: '', fees: '' })
      loadPartialExits(selectedTrade[idColumn])
    } catch (err) {
      setMessage(`Error: ${err.message}`)
    }
    setIsSubmitting(false)
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-3xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Log Partial Exit</h1>
        {message && (
          <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>{message}</div>
        )}
        {loading ? <p className="text-slate-400">Loading open trades...</p> : (
          <div className="space-y-6">
            {!selectedTrade && (
              <div className="grid gap-3">
                {openTrades.length === 0 && <p className="text-slate-400">No open trades found.</p>}
                {openTrades.map(trade => (
                  <div key={trade[idColumn]} onClick={() => handleSelectTrade(trade)} className="p-4 bg-zinc-900 border border-zinc-800 hover:border-slate-500 rounded-lg cursor-pointer transition-colors">
                    <div className="flex justify-between items-center">
                      <div>
                        <span className="font-semibold text-slate-100">{trade[instrumentColumn]}</span>
                        {directionColumn && <span className="ml-2 text-slate-400 text-sm">{(trade[directionColumn] || '').toUpperCase()}</span>}
                        {contractsColumn && <span className="ml-2 text-slate-500 text-sm">{trade[contractsColumn]} contracts</span>}
                        <p className="text-slate-500 text-xs mt-1">{trade[entryDateColumn] ? new Date(trade[entryDateColumn]).toLocaleDateString() : '—'}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {selectedTrade && (
              <div className="space-y-6">
                <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6">
                  <div className="flex justify-between items-center mb-6">
                    <div>
                      <h2 className="text-xl font-semibold">{selectedTrade[instrumentColumn]}</h2>
                      <p className="text-slate-400 text-sm">{contractsColumn ? `${selectedTrade[contractsColumn]} contracts total` : ''} · {isOptions ? `Premium: $${selectedTrade[tradeColumns.premium]}` : `Entry: ${selectedTrade[tradeColumns.entryPrice]}`}</p>
                    </div>
                    <button onClick={() => setSelectedTrade(null)} className="text-slate-400 hover:text-slate-200 text-sm">← Back</button>
                  </div>
                  <form onSubmit={handleSubmit} className="space-y-4">
                    <InputField label="Contracts Exited" type="number" step="1" value={formData.contractsExited} onChange={e => setFormData(p => ({ ...p, contractsExited: e.target.value }))} placeholder="e.g. 2" required />
                    <InputField label={isOptions ? 'Exit Premium ($ per contract)' : 'Exit Price'} type="number" step="0.01" value={formData.exitValue} onChange={e => setFormData(p => ({ ...p, exitValue: e.target.value }))} placeholder={isOptions ? 'e.g. 4.50' : 'e.g. 4510.00'} required />
                    <InputField label="Exit URL (Optional)" type="url" value={formData.exitUrl} onChange={e => setFormData(p => ({ ...p, exitUrl: e.target.value }))} placeholder="https://tradingview.com/chart/..." />
                    <InputField label="Fees ($)" type="number" step="0.01" value={formData.fees} onChange={e => setFormData(p => ({ ...p, fees: e.target.value }))} placeholder="Optional" />
                    <div>
                      <label className="block text-sm font-medium mb-2 text-slate-300">Notes (Optional)</label>
                      <textarea value={formData.notes} onChange={e => setFormData(p => ({ ...p, notes: e.target.value }))} rows="2" className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none placeholder-slate-400" />
                    </div>
                    <button type="submit" disabled={isSubmitting} className={`w-full p-3 rounded-lg font-semibold transition-colors ${isSubmitting ? 'bg-zinc-700 cursor-not-allowed' : classes.primaryAction}`}>
                      {isSubmitting ? 'Logging...' : 'Log Partial Exit'}
                    </button>
                  </form>
                </div>

                {partialExits.length > 0 && (
                  <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-5">
                    <h3 className="text-lg font-semibold mb-4">Previous Partial Exits</h3>
                    <div className="space-y-2">
                      {partialExits.map(exit => (
                        <div key={exit.id} className="flex justify-between items-center p-3 bg-zinc-800/50 rounded-lg">
                          <div>
                            <span className="text-slate-200 text-sm">{exit.contracts_exited} contracts @ {isOptions ? `$${exit.exit_premium}` : exit.exit_price}</span>
                            {exit.notes && <p className="text-slate-500 text-xs mt-0.5">{exit.notes}</p>}
                          </div>
                          <div className="text-right">
                            <p className={`font-semibold text-sm ${parseFloat(exit.pnl) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>${parseFloat(exit.pnl).toFixed(2)}</p>
                            <p className="text-slate-500 text-xs">{exit.exit_date ? new Date(exit.exit_date).toLocaleDateString() : ''}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const TradingAnalytics = ({ trades, config }) => {
  if (config.features?.analytics === false) return null
  const { tradeColumns, analyticsLabels, labels } = config
  const statusColumn = tradeColumns.status
  const pnlColumn = tradeColumns.pnl
  const entryDateColumn = tradeColumns.entryDate
  const instrumentColumn = tradeColumns.instrument

  const closedTrades = trades.filter(trade => trade[statusColumn] === 'closed' && trade[pnlColumn] !== null && trade[pnlColumn] !== undefined)
  if (closedTrades.length < 5) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-8">
        <h2 className="text-2xl font-bold mb-4 text-slate-100">Trading Analytics</h2>
        <p className="text-slate-400">Need at least 5 completed trades for meaningful analysis. Current: {closedTrades.length}</p>
      </div>
    )
  }

  const calculateStats = (field) => {
    if (!field) return {}
    const stats = {}
    closedTrades.forEach(trade => {
      const key = trade[field]
      if (key) {
        if (!stats[key]) stats[key] = { wins: 0, losses: 0, totalPnL: 0, count: 0 }
        stats[key].count++
        const pnlValue = parseFloat(trade[pnlColumn]) || 0
        stats[key].totalPnL += pnlValue
        if (pnlValue > 0) stats[key].wins++
        else if (pnlValue < 0) stats[key].losses++
      }
    })
    return stats
  }

  const patternStats = calculateStats(tradeColumns.pattern)
  const zoneStats = calculateStats(tradeColumns.zone)
  const entryTypeStats = calculateStats(tradeColumns.entryType)
  const ruleStats = calculateStats(tradeColumns.rule)
  const instrumentStats = calculateStats(instrumentColumn)

  const dayStats = {}
  const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  closedTrades.forEach(trade => {
    const entryDate = trade[entryDateColumn]
    if (!entryDate) return
    const day = dayNames[new Date(entryDate).getDay()]
    if (!dayStats[day]) dayStats[day] = { wins: 0, losses: 0, totalPnL: 0, count: 0 }
    const pnlValue = parseFloat(trade[pnlColumn]) || 0
    dayStats[day].count++
    dayStats[day].totalPnL += pnlValue
    if (pnlValue > 0) dayStats[day].wins++
    else if (pnlValue < 0) dayStats[day].losses++
  })

  const winningTrades = closedTrades.filter(t => parseFloat(t[pnlColumn]) > 0)
  const losingTrades = closedTrades.filter(t => parseFloat(t[pnlColumn]) < 0)
  const avgWin = winningTrades.length ? winningTrades.reduce((sum, t) => sum + (parseFloat(t[pnlColumn]) || 0), 0) / winningTrades.length : 0
  const avgLoss = losingTrades.length ? Math.abs(losingTrades.reduce((sum, t) => sum + (parseFloat(t[pnlColumn]) || 0), 0) / losingTrades.length) : 0
  const riskRewardRatio = avgLoss > 0 ? (avgWin / avgLoss).toFixed(2) : 'N/A'

  const StatCard = ({ title, stats }) => (
    <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold mb-3 text-slate-100">{title}</h3>
      <div className="space-y-2">
        {Object.entries(stats)
          .filter(([_, data]) => data.count >= 2)
          .sort((a, b) => (b[1].totalPnL - a[1].totalPnL))
          .slice(0, 5)
          .map(([key, data]) => {
            const winRate = data.count > 0 ? ((data.wins / data.count) * 100).toFixed(1) : '0.0'
            const avgPnL = (data.totalPnL / data.count).toFixed(2)
            return (
              <div key={key} className="flex justify-between items-center">
                <div>
                  <span className="text-slate-200 font-medium">{key}</span>
                  <span className="text-slate-400 text-sm ml-2">({data.count} trades)</span>
                </div>
                <div className="text-right">
                  <div className={`text-sm font-semibold ${data.totalPnL >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    ${data.totalPnL.toFixed(2)}
                  </div>
                  <div className="text-xs text-slate-400">
                    {winRate}% • Avg: ${avgPnL}
                  </div>
                </div>
              </div>
            )
          })}
      </div>
    </div>
  )

  return (
    <div className="mb-8">
      <h2 className="text-2xl font-bold mb-6 text-slate-100">Trading Analytics</h2>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
          <h3 className="text-lg font-semibold mb-2 text-slate-100">Risk-Reward Profile</h3>
          <div className="space-y-2">
            <div className="flex justify-between"><span className="text-slate-400">Average Win:</span><span className="text-emerald-400 font-semibold">${avgWin.toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Average Loss:</span><span className="text-red-400 font-semibold">${avgLoss.toFixed(2)}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Risk-Reward Ratio:</span><span className="text-slate-100 font-semibold">{riskRewardRatio}</span></div>
          </div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
          <h3 className="text-lg font-semibold mb-2 text-slate-100">Trading Volume</h3>
          <div className="space-y-2">
            <div className="flex justify-between"><span className="text-slate-400">Total Trades:</span><span className="text-slate-100 font-semibold">{closedTrades.length}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Winning Trades:</span><span className="text-emerald-400 font-semibold">{winningTrades.length}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Losing Trades:</span><span className="text-red-400 font-semibold">{losingTrades.length}</span></div>
          </div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
          <h3 className="text-lg font-semibold mb-2 text-slate-100">Performance Summary</h3>
          <div className="space-y-2">
            <div className="flex justify-between">
              <span className="text-slate-400">Total P&L:</span>
              <span className={`font-semibold ${closedTrades.reduce((sum, t) => sum + (parseFloat(t[pnlColumn]) || 0), 0) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                ${closedTrades.reduce((sum, t) => sum + (parseFloat(t[pnlColumn]) || 0), 0).toFixed(2)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Win Rate:</span>
              <span className="text-slate-100 font-semibold">{((winningTrades.length / closedTrades.length) * 100).toFixed(1)}%</span>
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <StatCard title={analyticsLabels.pattern} stats={patternStats} />
        <StatCard title={analyticsLabels.zone} stats={zoneStats} />
        <StatCard title={analyticsLabels.entryType} stats={entryTypeStats} />
        <StatCard title={analyticsLabels.rule} stats={ruleStats} />
        <StatCard title={analyticsLabels.day} stats={dayStats} />
        <StatCard title={analyticsLabels.instrument} stats={instrumentStats} />
      </div>
    </div>
  )
}

const ViewHistoricalData = ({ setCurrentView, config }) => {
  const { tables, tradeColumns, labels, riskFraction, accounts = [], checklist = {} } = config
  const tradesTable = tables.trades
  const statusColumn = tradeColumns.status
  const entryDateColumn = tradeColumns.entryDate
  const instrumentColumn = tradeColumns.instrument
  const entryTypeColumn = tradeColumns.entryType
  const ruleColumn = tradeColumns.rule
  const zoneColumn = tradeColumns.zone
  const patternColumn = tradeColumns.pattern
  const pnlColumn = tradeColumns.pnl
  const notesColumn = tradeColumns.notes
  const entryUrlColumn = tradeColumns.entryUrl
  const forecastUrlColumn = tradeColumns.forecastUrl
  const accountField = tradeColumns.account
  const optionTypeColumn = tradeColumns.optionType
  const strikeColumn = tradeColumns.strike
  const expiryColumn = tradeColumns.expiry
  const contractsColumn = tradeColumns.contracts
  const premiumColumn = tradeColumns.premium
  const directionColumn = tradeColumns.direction
  const entryPriceColumn = tradeColumns.entryPrice
  const lotSizeColumn = tradeColumns.lotSize
  const stopLossPipsColumn = tradeColumns.stopLossPips
  const takeProfitPipsColumn = tradeColumns.takeProfitPips
  const dollarPerTickColumn = tradeColumns.dollarPerTick
  const stopLossTicksColumn = tradeColumns.stopLossTicks
  const targetTicksColumn = tradeColumns.targetTicks
  const playTypeColumn = tradeColumns.playType
  const hasMultipleAccounts = accounts.length > 0 && config.balanceColumns.currency
  const showAnalytics = config.features?.analytics !== false

  const [trades, setTrades] = useState([])
  const [loading, setLoading] = useState(true)
  const [filter, setFilter] = useState('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [sortCol, setSortCol] = useState(null)
  const [sortDir, setSortDir] = useState('desc')
  const [filterAccount, setFilterAccount] = useState('')
  const [filterPlayType, setFilterPlayType] = useState('')
  const [filterTicker, setFilterTicker] = useState('')
  const [filterDirection, setFilterDirection] = useState('')
  const [filterOptionType, setFilterOptionType] = useState('')
  const [activeTab, setActiveTab] = useState('overview')
  const [currentBalance, setCurrentBalance] = useState(0)
  const [checklistLogs, setChecklistLogs] = useState({})
  const [selectedChecklist, setSelectedChecklist] = useState(null)
  const [journalTrade, setJournalTrade] = useState(null)
  const [journalText, setJournalText] = useState('')
  const [journalSaving, setJournalSaving] = useState(false)
  const [journalMessage, setJournalMessage] = useState('')
  const [journalReminders, setJournalReminders] = useState([])
  const [exportError, setExportError] = useState('')
  const [exporting, setExporting] = useState(false)
  const supportsExport = Boolean(tables.partialExits && tradeColumns.optionType)
  const checklistLogColumns = checklist.logColumns || DEFAULT_CHECKLIST_LOG_COLUMNS
  const checklistTables = checklist.tables || {}
  const checklistWorkspaceValue = checklist.workspaceValue || config.key
  const hasChecklistLogging = Boolean(checklistTables.logs)

  useEffect(() => {
    const loadTrades = async () => {
      setLoading(true)
      try {
        let query = supabase.from(tradesTable).select('*')
        if (filter !== 'all') query = query.eq(statusColumn, filter)
        const { data, error } = await query.order(entryDateColumn, { ascending: false })
        if (error) throw error
        setTrades(data || [])
      } catch (err) {
        console.error('Error:', err.message)
      }
      setLoading(false)
    }
    loadTrades()
  }, [filter, tradesTable, statusColumn, entryDateColumn])

  useEffect(() => {
    if (!hasChecklistLogging) {
      setChecklistLogs({})
      return
    }
    const tradeIds = trades.map(trade => trade[tradeColumns.id]).filter(Boolean)
    if (!tradeIds.length) {
      setChecklistLogs({})
      return
    }

    const loadChecklistLogs = async () => {
      try {
        let query = supabase
          .from(checklistTables.logs)
          .select('*')
          .in(checklistLogColumns.tradeId, tradeIds)
        if (checklistLogColumns.workspace && checklistWorkspaceValue) {
          query = query.eq(checklistLogColumns.workspace, checklistWorkspaceValue)
        }
        const { data, error } = await query
        if (error) throw error
        const map = (data || []).reduce((acc, row) => {
          acc[row[checklistLogColumns.tradeId]] = row
          return acc
        }, {})
        setChecklistLogs(map)
      } catch (err) {
        console.error('Error loading checklist logs:', err.message)
      }
    }

    loadChecklistLogs()
  }, [hasChecklistLogging, trades, checklistTables.logs, checklistLogColumns.tradeId, checklistLogColumns.workspace, checklistWorkspaceValue, tradeColumns.id])

  useEffect(() => {
    const loadCurrentBalance = async () => {
      try {
        let query = supabase.from(config.tables.balance).select('*')
        if (hasMultipleAccounts) query = query.eq(config.balanceColumns.currency, resolveDefaultAccount(config, accounts))
        const { data: history, error } = await query
          .order(config.balanceColumns.createdAt, { ascending: false })
          .limit(1)
        if (error) throw error
        const latest = history?.[0]
        setCurrentBalance(latest ? parseFloat(latest[config.balanceColumns.balance]) || 0 : 0)
      } catch (err) {
        console.error('Error loading balance:', err.message)
      }
    }
    loadCurrentBalance()
  }, [accounts, config, hasMultipleAccounts])

  useEffect(() => {
    if (!trades.length) return
    const reminders = []
    const now = Date.now()
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith('journal_reminder_')) continue
      const tradeId = key.replace('journal_reminder_', '')
      const dueAt = parseInt(localStorage.getItem(key) || '0', 10)
      if (now < dueAt) continue
      const trade = trades.find(t => String(t[tradeColumns.id]) === tradeId)
      if (!trade) continue
      if (trade.journal_notes) { localStorage.removeItem(key); continue }
      reminders.push(trade)
    }
    setJournalReminders(reminders)
  }, [trades, tradeColumns.id])

  const handleOpenJournal = (trade) => {
    setJournalTrade(trade)
    setJournalText(trade.journal_notes || '')
    setJournalMessage('')
  }

  const handleSaveJournal = async () => {
    if (!journalTrade) return
    setJournalSaving(true)
    setJournalMessage('')
    const jid = journalTrade[tradeColumns.id]
    const { error, fields } = await saveSelfReview(supabase, tables.trades, tradeColumns.id, jid, journalText)
    if (error) {
      setJournalMessage(`Error: ${error.message}`)
      setJournalSaving(false)
      return
    }
    setTrades(prev => prev.map(t => t[tradeColumns.id] === jid ? { ...t, ...fields } : t))
    setJournalReminders(prev => prev.filter(t => t[tradeColumns.id] !== jid))
    setJournalMessage('Journal saved!')
    setTimeout(() => { setJournalTrade(null); setJournalMessage('') }, 1200)
    setJournalSaving(false)
  }

  const handleSort = (col) => {
    if (sortCol === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortCol(col); setSortDir('desc') }
  }

  const displayedTrades = (() => {
    let result = [...trades]
    if (dateFrom) result = result.filter(t => t[entryDateColumn] && t[entryDateColumn].slice(0, 10) >= dateFrom)
    if (dateTo) result = result.filter(t => t[entryDateColumn] && t[entryDateColumn].slice(0, 10) <= dateTo)
    if (filterAccount && accountField) result = result.filter(t => t[accountField] === filterAccount)
    if (filterPlayType && playTypeColumn) result = result.filter(t => t[playTypeColumn] === filterPlayType)
    if (filterTicker) result = result.filter(t => (t[instrumentColumn] || '').toLowerCase().includes(filterTicker.toLowerCase()))
    if (filterDirection && directionColumn) result = result.filter(t => t[directionColumn] === filterDirection)
    if (filterOptionType && optionTypeColumn) result = result.filter(t => t[optionTypeColumn] === filterOptionType)
    if (sortCol) {
      result.sort((a, b) => {
        const av = sortCol === pnlColumn ? parseFloat(a[sortCol] ?? 0) : (a[sortCol] ?? '')
        const bv = sortCol === pnlColumn ? parseFloat(b[sortCol] ?? 0) : (b[sortCol] ?? '')
        if (av < bv) return sortDir === 'asc' ? -1 : 1
        if (av > bv) return sortDir === 'asc' ? 1 : -1
        return 0
      })
    }
    return result
  })()

  const handleExportCsv = async () => {
    if (!supportsExport || displayedTrades.length === 0) return
    setExporting(true)
    setExportError('')
    try {
      const tradeIds = displayedTrades.map(t => t[tradeColumns.id])
      const partialsByTradeId = {}
      for (let i = 0; i < tradeIds.length; i += 200) {
        const chunk = tradeIds.slice(i, i + 200)
        const { data, error } = await supabase.from(tables.partialExits).select('*').in('trade_id', chunk)
        if (error) throw error
        for (const row of (data || [])) {
          if (!partialsByTradeId[row.trade_id]) partialsByTradeId[row.trade_id] = []
          partialsByTradeId[row.trade_id].push(row)
        }
      }
      const rows = buildExportRows(displayedTrades, partialsByTradeId, tradeColumns)
      const csv = toCsv(rows)
      const dateSuffix = formatDateLocal(new Date().toISOString())
      const accountSuffix = filterAccount ? `_${filterAccount}` : ''
      downloadCsv(`options-trades_${dateSuffix}${accountSuffix}.csv`, csv)
    } catch (err) {
      setExportError(`Export failed: ${err.message}`)
    }
    setExporting(false)
  }

  const totalPnL = trades.filter(t => t[pnlColumn] !== null && t[pnlColumn] !== undefined).reduce((sum, t) => sum + (parseFloat(t[pnlColumn]) || 0), 0)
  const totalPnLPercent = currentBalance > 0 ? (totalPnL / currentBalance) * 100 : 0
  const winningTrades = trades.filter(t => (parseFloat(t[pnlColumn]) || 0) > 0).length
  const losingTrades = trades.filter(t => (parseFloat(t[pnlColumn]) || 0) < 0).length
  const winRate = trades.length > 0 ? ((winningTrades / (winningTrades + losingTrades)) * 100).toFixed(1) : 0

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-7xl mx-auto">
        <div className="flex items-center justify-between mb-8">
          <h1 className="text-3xl font-bold">{labels.viewDataButton}</h1>
          {config.tables?.tagLinks && (
            <button onClick={() => setCurrentView('manage-tags')} className="text-sm text-slate-500 hover:text-slate-200 transition-colors">Manage Tags</button>
          )}
        </div>

        {journalReminders.length > 0 && (
          <div className="mb-6 space-y-2">
            {journalReminders.map(trade => (
              <div key={trade[tradeColumns.id]} className="flex items-center justify-between p-4 bg-amber-900/20 border border-amber-700 rounded-lg">
                <div>
                  <span className="text-amber-300 font-semibold">Journal reminder: </span>
                  <span className="text-slate-200">{trade[instrumentColumn]} — 1-week review due. How did this trade go?</span>
                </div>
                <button onClick={() => handleOpenJournal(trade)} className="ml-4 px-3 py-1 bg-brand-600 hover:bg-brand-500 text-white rounded text-sm transition-colors shrink-0">Write Journal</button>
              </div>
            ))}
          </div>
        )}

        <BalanceManager config={config} />

        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-8">
          <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div>
              <h3 className="text-sm text-slate-400">Total Trades</h3>
              <p className="text-2xl font-bold text-slate-100">{trades.length}</p>
            </div>
            <div>
              <h3 className="text-sm text-slate-400">Win Rate</h3>
              <p className="text-2xl font-bold text-slate-100">{winRate}%</p>
            </div>
            <div>
              <h3 className="text-sm text-slate-400">Closed P&L</h3>
              <p className={`text-2xl font-bold ${totalPnL >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>${totalPnL.toFixed(2)}</p>
            </div>
            <div>
              <h3 className="text-sm text-slate-400">P&L vs Balance</h3>
              <p className={`text-2xl font-bold ${totalPnLPercent >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{totalPnLPercent.toFixed(2)}%</p>
              <p className="text-xs text-slate-500 mt-1">Assumes {labels.riskSummaryLabel.toLowerCase()} of ${currentBalance.toFixed(2)}</p>
            </div>
          </div>
        </div>

        <div className="flex gap-2 mb-6 flex-wrap">
          <button onClick={() => setActiveTab('overview')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'overview' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Overview</button>
          {showAnalytics && (
            <button onClick={() => setActiveTab('analytics')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'analytics' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Analytics</button>
          )}
          <button onClick={() => setActiveTab('trades')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'trades' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Trades Table</button>
        </div>

        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Open Trades</h3><p className="text-2xl font-bold text-slate-100">{trades.filter(t => t[statusColumn] === 'open').length}</p></div>
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Closed Trades</h3><p className="text-2xl font-bold text-slate-100">{trades.filter(t => t[statusColumn] === 'closed').length}</p></div>
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Risk Budget (0.5%)</h3><p className="text-2xl font-bold text-slate-100">${(currentBalance * riskFraction).toFixed(2)}</p></div>
          </div>
        )}

        {showAnalytics && activeTab === 'analytics' && <TradingAnalytics trades={trades} config={config} />}

        {activeTab === 'trades' && (
          <>
            <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4 mb-4 space-y-3">
              <div className="flex flex-wrap gap-3 items-center">
                <button onClick={() => setFilter('all')} className={`px-3 py-1 rounded border text-sm ${filter === 'all' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-zinc-600'}`}>All</button>
                <button onClick={() => setFilter('open')} className={`px-3 py-1 rounded border text-sm ${filter === 'open' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-zinc-600'}`}>Open</button>
                <button onClick={() => setFilter('closed')} className={`px-3 py-1 rounded border text-sm ${filter === 'closed' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-zinc-600'}`}>Closed</button>
                {supportsExport && (
                  <button onClick={handleExportCsv} disabled={exporting || displayedTrades.length === 0}
                    className={`px-3 py-1 rounded border text-sm ${exporting || displayedTrades.length === 0 ? 'bg-zinc-800 text-slate-500 border-zinc-700 cursor-not-allowed' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>
                    {exporting ? 'Exporting...' : `Export CSV (${displayedTrades.length})`}
                  </button>
                )}
                <div className="flex items-center gap-2 ml-auto">
                  <input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="px-2 py-1 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500" />
                  <span className="text-slate-500 text-sm">to</span>
                  <input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="px-2 py-1 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500" />
                  {(dateFrom || dateTo) && <button onClick={() => { setDateFrom(''); setDateTo('') }} className="text-slate-400 hover:text-slate-200 text-sm px-2">&#x2715;</button>}
                </div>
              </div>
              <div className="flex flex-wrap gap-3 items-center">
                <input type="text" placeholder="Filter by ticker..." value={filterTicker} onChange={e => setFilterTicker(e.target.value)}
                  className="px-3 py-1.5 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500 w-36" />
                {hasMultipleAccounts && accountField && (
                  <select value={filterAccount} onChange={e => setFilterAccount(e.target.value)}
                    className="px-2 py-1.5 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500">
                    <option value="">All Accounts</option>
                    {accounts.map(a => <option key={a.value} value={a.value}>{a.label}</option>)}
                  </select>
                )}
                {playTypeColumn && (
                  <select value={filterPlayType} onChange={e => setFilterPlayType(e.target.value)}
                    className="px-2 py-1.5 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500">
                    <option value="">All Play Types</option>
                    <option value="short-term">Short Term</option>
                    <option value="leap">LEAP</option>
                  </select>
                )}
                {directionColumn && (
                  <select value={filterDirection} onChange={e => setFilterDirection(e.target.value)}
                    className="px-2 py-1.5 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500">
                    <option value="">All Directions</option>
                    <option value="long">Long</option>
                    <option value="short">Short</option>
                  </select>
                )}
                {optionTypeColumn && (
                  <select value={filterOptionType} onChange={e => setFilterOptionType(e.target.value)}
                    className="px-2 py-1.5 bg-zinc-800 border border-zinc-700 rounded text-slate-300 text-sm focus:outline-none focus:border-slate-500">
                    <option value="">All Types</option>
                    <option value="call">Call</option>
                    <option value="put">Put</option>
                  </select>
                )}
                {(filterAccount || filterPlayType || filterTicker || filterDirection || filterOptionType) && (
                  <button onClick={() => { setFilterAccount(''); setFilterPlayType(''); setFilterTicker(''); setFilterDirection(''); setFilterOptionType('') }}
                    className="text-xs text-slate-500 hover:text-slate-300 ml-auto transition-colors">Clear filters</button>
                )}
              </div>
            </div>
            {exportError && (
              <div className="p-3 rounded-lg mb-4 bg-red-900/20 text-red-300 border border-red-800 text-sm">{exportError}</div>
            )}
            {loading ? (
              <p className="text-slate-400">Loading trades...</p>
            ) : trades.length === 0 ? (
              <p className="text-slate-400">No trades found.</p>
            ) : (
              <div className="overflow-x-auto -mx-4 px-4">
                <table className="min-w-max w-full bg-zinc-900 rounded-lg overflow-hidden border border-zinc-800 text-sm">
                  <thead className="bg-zinc-800">
                    <tr>
                      {[{ label: 'Entry Date', col: entryDateColumn }, { label: labels.instrument, col: instrumentColumn }].map(({ label, col }) => (
                        <th key={col} className="p-3 text-left text-slate-300 cursor-pointer hover:text-white select-none" onClick={() => handleSort(col)}>
                          {label}{sortCol === col ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                        </th>
                      ))}
                      {accountField && <th className="p-3 text-left text-slate-300">Account</th>}
                      {playTypeColumn && <th className="p-3 text-left text-slate-300">Play Type</th>}
                      {directionColumn && <th className="p-3 text-left text-slate-300">{labels.directionLabel || 'Direction'}</th>}
                      {optionTypeColumn && <th className="p-3 text-left text-slate-300">{labels.optionTypeLabel || 'Option Type'}</th>}
                      {strikeColumn && <th className="p-3 text-left text-slate-300">{labels.strikeLabel || 'Strike'}</th>}
                      {expiryColumn && <th className="p-3 text-left text-slate-300">{labels.expiryLabel || 'Expiry'}</th>}
                      {contractsColumn && <th className="p-3 text-left text-slate-300">{labels.contractsLabel || 'Contracts'}</th>}
                      {premiumColumn && <th className="p-3 text-left text-slate-300">{labels.premiumLabel || 'Premium'}</th>}
                      {entryPriceColumn && <th className="p-3 text-left text-slate-300">{labels.entryPriceLabel || 'Entry Price'}</th>}
                      {lotSizeColumn && <th className="p-3 text-left text-slate-300">{labels.lotSizeLabel || 'Lot Size'}</th>}
                      {stopLossPipsColumn && <th className="p-3 text-left text-slate-300">{labels.stopLossPipsLabel || 'SL Pips'}</th>}
                      {takeProfitPipsColumn && <th className="p-3 text-left text-slate-300">{labels.takeProfitPipsLabel || 'TP Pips'}</th>}
                      {dollarPerTickColumn && <th className="p-3 text-left text-slate-300">{labels.dollarPerTickLabel || '$/Tick'}</th>}
                      {stopLossTicksColumn && <th className="p-3 text-left text-slate-300">{labels.stopLossTicksLabel || 'SL Ticks'}</th>}
                      {targetTicksColumn && <th className="p-3 text-left text-slate-300">{labels.targetTicksLabel || 'Target Ticks'}</th>}
                      {entryTypeColumn && <th className="p-3 text-left text-slate-300">Entry Type</th>}
                      {ruleColumn && <th className="p-3 text-left text-slate-300">Context</th>}
                      {zoneColumn && <th className="p-3 text-left text-slate-300">Zone</th>}
                      {patternColumn && <th className="p-3 text-left text-slate-300">{labels.pattern}</th>}
                      {forecastUrlColumn && <th className="p-3 text-left text-slate-300">Forecast Link</th>}
                      {entryUrlColumn && <th className="p-3 text-left text-slate-300">Entry Link</th>}
                      {hasChecklistLogging && <th className="p-3 text-left text-slate-300">Checklist</th>}
                      <th className="p-3 text-left text-slate-300 cursor-pointer hover:text-white select-none" onClick={() => handleSort(statusColumn)}>
                        Status{sortCol === statusColumn ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                      </th>
                      <th className="p-3 text-left text-slate-300 cursor-pointer hover:text-white select-none" onClick={() => handleSort(pnlColumn)}>
                        {labels.pnlLabel}{sortCol === pnlColumn ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
                      </th>
                      {notesColumn && <th className="p-3 text-left text-slate-300">{labels.notesLabel}</th>}
                      {config.tables?.tagLinks && <th className="p-3 text-left text-slate-300">Tags</th>}
                      <th className="p-3 text-left text-slate-300">Journal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedTrades.map((trade, idx) => (
                      <tr key={trade[tradeColumns.id] || idx} className={idx % 2 === 0 ? 'bg-zinc-900' : 'bg-slate-750'}>
                        <td className="p-3 text-slate-300">{trade[entryDateColumn] ? new Date(trade[entryDateColumn]).toLocaleDateString() : '-'}</td>
                        <td className="p-3 font-semibold text-slate-100">{trade[instrumentColumn]}</td>
                        {accountField && <td className="p-3 text-slate-300">{trade[accountField] || '-'}</td>}
                        {playTypeColumn && <td className="p-3 text-slate-300">{trade[playTypeColumn] ? (trade[playTypeColumn] === 'leap' ? 'LEAP' : 'Short Term') : '-'}</td>}
                        {directionColumn && <td className="p-3 text-slate-300">{(trade[directionColumn] || '').toString().toUpperCase()}</td>}
                        {optionTypeColumn && <td className="p-3 text-slate-300">{(trade[optionTypeColumn] || '').toString().toUpperCase()}</td>}
                        {strikeColumn && <td className="p-3 text-slate-300">{trade[strikeColumn] ?? '-'}</td>}
                        {expiryColumn && <td className="p-3 text-slate-300">{trade[expiryColumn] ? new Date(trade[expiryColumn]).toLocaleDateString() : '-'}</td>}
                        {contractsColumn && <td className="p-3 text-slate-300">{trade[contractsColumn] ?? '-'}</td>}
                        {premiumColumn && <td className="p-3 text-slate-300">{trade[premiumColumn] ?? '-'}</td>}
                        {entryPriceColumn && <td className="p-3 text-slate-300">{trade[entryPriceColumn] ?? '-'}</td>}
                        {lotSizeColumn && <td className="p-3 text-slate-300">{trade[lotSizeColumn] ?? '-'}</td>}
                        {stopLossPipsColumn && <td className="p-3 text-slate-300">{trade[stopLossPipsColumn] ?? '-'}</td>}
                        {takeProfitPipsColumn && <td className="p-3 text-slate-300">{trade[takeProfitPipsColumn] ?? '-'}</td>}
                        {dollarPerTickColumn && <td className="p-3 text-slate-300">{trade[dollarPerTickColumn] ? `$${trade[dollarPerTickColumn]}` : '-'}</td>}
                        {stopLossTicksColumn && <td className="p-3 text-slate-300">{trade[stopLossTicksColumn] ?? '-'}</td>}
                        {targetTicksColumn && <td className="p-3 text-slate-300">{trade[targetTicksColumn] ?? '-'}</td>}
                        {entryTypeColumn && <td className="p-3 text-slate-300">{trade[entryTypeColumn] || '-'}</td>}
                        {ruleColumn && <td className="p-3 text-slate-300">{trade[ruleColumn] || '-'}</td>}
                        {zoneColumn && <td className="p-3 text-slate-300">{trade[zoneColumn] || '-'}</td>}
                        {patternColumn && <td className="p-3 text-slate-300">{trade[patternColumn] || '-'}</td>}
                        {forecastUrlColumn && (
                          <td className="p-3">
                            {trade[forecastUrlColumn] ? (
                              <a href={trade[forecastUrlColumn]} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 text-xs underline">Forecast</a>
                            ) : <span className="text-slate-500 text-xs">-</span>}
                          </td>
                        )}
                        {entryUrlColumn && (
                          <td className="p-3">
                            {trade[entryUrlColumn] ? (
                              <a href={trade[entryUrlColumn]} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 text-xs underline">Link</a>
                            ) : <span className="text-slate-500 text-xs">-</span>}
                          </td>
                        )}
                        {hasChecklistLogging && (
                          <td className="p-3">
                            {checklistLogs[trade[tradeColumns.id]] ? (
                              <button
                                type="button"
                                onClick={() => setSelectedChecklist({ trade, log: checklistLogs[trade[tradeColumns.id]] })}
                                className="text-xs px-3 py-1 rounded border border-emerald-500 text-emerald-300 hover:bg-emerald-500/10 transition-colors"
                              >
                                View
                              </button>
                            ) : (
                              <span className="text-slate-500 text-xs">—</span>
                            )}
                          </td>
                        )}
                        <td className="p-3">
                          <span className={`px-2 py-1 rounded text-xs font-medium ${
                            trade[statusColumn] === 'closed'
                              ? 'bg-emerald-900/40 text-emerald-300 border border-emerald-800'
                              : 'bg-blue-900/40 text-blue-300 border border-blue-800'
                          }`}>
                            {(trade[statusColumn] || '').toString().toUpperCase()}
                          </span>
                        </td>
                        <td className={`p-3 font-semibold ${parseFloat(trade[pnlColumn]) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {trade[pnlColumn] !== null && trade[pnlColumn] !== undefined ? `$${parseFloat(trade[pnlColumn]).toFixed(2)}` : '-'}
                        </td>
                        {notesColumn && <td className="p-3 text-slate-300">{trade[notesColumn] || '-'}</td>}
                        {config.tables?.tagLinks && (
                          <td className="p-3 min-w-[120px]">
                            <TagPicker tradeId={trade[tradeColumns.id]} tagLinksTable={config.tables.tagLinks} />
                          </td>
                        )}
                        <td className="p-3">
                          {trade[statusColumn] === 'closed' ? (
                            <button
                              onClick={() => handleOpenJournal(trade)}
                              className={`text-xs px-2 py-1 rounded border transition-colors ${trade.journal_notes ? 'border-emerald-600 text-emerald-400 hover:bg-emerald-600/10' : 'border-zinc-700 text-slate-400 hover:border-slate-400'}`}
                            >
                              {trade.journal_notes ? 'Edit' : 'Write'}
                            </button>
                          ) : (
                            <div className="flex gap-1">
                              <button onClick={() => setCurrentView('edit-trade')} className="text-xs px-2 py-1 rounded border border-zinc-700 text-slate-400 hover:border-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap">Edit</button>
                              {config.tables?.partialExits && <button onClick={() => setCurrentView('partial-exit')} className="text-xs px-2 py-1 rounded border border-zinc-700 text-slate-400 hover:border-slate-400 hover:text-slate-200 transition-colors whitespace-nowrap">Part. Exit</button>}
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
      {journalTrade && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl max-w-2xl w-full p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs uppercase tracking-widest text-slate-500">Trade Journal</p>
                <h3 className="text-xl font-bold text-white">{journalTrade[instrumentColumn]} — {journalTrade[entryDateColumn] ? new Date(journalTrade[entryDateColumn]).toLocaleDateString() : ''}</h3>
              </div>
              <button onClick={() => setJournalTrade(null)} className="text-slate-400 hover:text-white text-2xl leading-none">×</button>
            </div>
            <p className="text-sm text-slate-400">What worked? What didn&apos;t? What would you do differently?</p>
            <textarea
              value={journalText}
              onChange={(e) => setJournalText(e.target.value)}
              rows={8}
              placeholder="Write your post-trade reflection here..."
              className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-amber-500 focus:outline-none focus:ring-2 focus:ring-amber-500/20 placeholder-slate-500"
            />
            {journalMessage && (
              <p className={`text-sm ${journalMessage.includes('Error') ? 'text-red-400' : 'text-emerald-400'}`}>{journalMessage}</p>
            )}
            <div className="flex gap-3">
              <button onClick={() => setJournalTrade(null)} className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg transition-colors">Cancel</button>
              <button onClick={handleSaveJournal} disabled={journalSaving} className="flex-1 px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:bg-zinc-700 text-white rounded-lg font-semibold transition-colors">
                {journalSaving ? 'Saving...' : 'Save Journal'}
              </button>
            </div>
          </div>
        </div>
      )}
      {selectedChecklist && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs uppercase tracking-widest text-slate-500">Checklist Journal</p>
                <h3 className="text-2xl font-bold text-white">{selectedChecklist.trade[instrumentColumn]}</h3>
                <p className="text-sm text-slate-400">
                  Logged {selectedChecklist.trade[entryDateColumn] ? new Date(selectedChecklist.trade[entryDateColumn]).toLocaleString() : 'N/A'} · Zone {selectedChecklist.log[checklistLogColumns.zone] || 'N/A'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedChecklist(null)}
                className="text-slate-400 hover:text-white transition-colors text-2xl leading-none"
              >
                ×
              </button>
            </div>
            <ChecklistAnswersList snapshot={selectedChecklist.log[checklistLogColumns.answers]} />
          </div>
        </div>
      )}
    </div>
  )
}

const MissedTradesAnalytics = ({ missed, config }) => {
  const { missedColumns, missedAnalyticsLabels } = config
  if (!missed.length) {
    return (
      <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-8">
        <h2 className="text-2xl font-bold mb-4 text-slate-100">Missed Trades Analytics</h2>
        <p className="text-slate-400">Log a few missed opportunities to unlock analytics.</p>
      </div>
    )
  }

  const toNumber = (v) => (v === null || v === undefined || v === '') ? 0 : parseFloat(v)
  const sumPct = missed.reduce((s, r) => s + toNumber(r[missedColumns.potential]), 0)
  const avgPct = missed.length ? sumPct / missed.length : 0

  const groupBy = (field) => missed.reduce((acc, row) => {
    const key = row[field]
    if (!key) return acc
    if (!acc[key]) acc[key] = { count: 0, totalPct: 0 }
    acc[key].count++
    acc[key].totalPct += toNumber(row[missedColumns.potential])
    return acc
  }, {})

  const byDay = missed.reduce((acc, row) => {
    const created = row[missedColumns.createdAt]
    if (!created) return acc
    const day = new Date(created).toLocaleDateString(undefined, { weekday: 'long' })
    if (!acc[day]) acc[day] = { count: 0, totalPct: 0 }
    acc[day].count++
    acc[day].totalPct += toNumber(row[missedColumns.potential])
    return acc
  }, {})
  const byInstrument = groupBy(missedColumns.instrument)
  const byPattern = groupBy(missedColumns.pattern)

  const StatCard = ({ title, stats, suffix = 'misses' }) => (
    <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
      <h3 className="text-lg font-semibold mb-3 text-slate-100">{title}</h3>
      <div className="space-y-2">
        {Object.entries(stats)
          .sort((a, b) => b[1].totalPct - a[1].totalPct)
          .slice(0, 5)
          .map(([key, data]) => (
            <div key={key} className="flex justify-between items-center">
              <div>
                <span className="text-slate-200 font-medium">{key}</span>
                <span className="text-slate-400 text-sm ml-2">({data.count} {suffix})</span>
              </div>
              <div className={`text-sm font-semibold ${data.totalPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {data.totalPct.toFixed(2)}%
              </div>
            </div>
          ))}
      </div>
    </div>
  )

  return (
    <div className="mb-8">
      <h2 className="text-2xl font-bold mb-6 text-slate-100">Missed Trades Analytics</h2>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-6">
        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
          <h3 className="text-lg font-semibold mb-2 text-slate-100">Overview</h3>
          <div className="space-y-2">
            <div className="flex justify-between"><span className="text-slate-400">Missed Trades:</span><span className="text-slate-100 font-semibold">{missed.length}</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Total Potential (Σ%):</span><span className={`font-semibold ${sumPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{sumPct.toFixed(2)}%</span></div>
            <div className="flex justify-between"><span className="text-slate-400">Avg Potential / Miss:</span><span className="text-slate-100 font-semibold">{avgPct.toFixed(2)}%</span></div>
          </div>
        </div>
        <StatCard
          title={missedAnalyticsLabels.day}
          stats={Object.fromEntries(Object.entries(byDay).filter(([key]) => key && key !== 'Invalid Date'))}
        />
        <StatCard title={missedAnalyticsLabels.instrument} stats={byInstrument} suffix="misses" />
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <StatCard title={missedAnalyticsLabels.pattern} stats={byPattern} />
      </div>
    </div>
  )
}

const MissedTradeView = ({ setCurrentView, config, embedded = false }) => {
  const { tables, missedColumns, labels, missedPatternOptions } = config
  const missedTable = tables.missed

  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [form, setForm] = useState({
    instrument: '',
    direction: 'long',
    beforeUrl: '',
    pattern: '',
    afterUrl: '',
    potential: ''
  })

  const handleInput = (field, value) => setForm(prev => ({ ...prev, [field]: value }))

  const handleSubmit = async (e) => {
    e.preventDefault()
    setIsSubmitting(true)
    setMessage('')
    try {
      const payload = {
        [missedColumns.instrument]: config.uppercaseInstrument ? form.instrument.toUpperCase() : form.instrument,
        [missedColumns.direction]: form.direction,
        [missedColumns.beforeUrl]: form.beforeUrl || null,
        [missedColumns.pattern]: form.pattern || null,
        [missedColumns.afterUrl]: form.afterUrl || null,
        [missedColumns.potential]: form.potential === '' ? null : parseFloat(form.potential)
      }
      const { error } = await supabase.from(missedTable).insert([payload])
      if (error) throw error
      setMessage('Missed trade logged!')
      setForm({ instrument: '', direction: 'long', beforeUrl: '', pattern: '', afterUrl: '', potential: '' })
    } catch (err) { setMessage(`Error: ${err.message}`) }
    setIsSubmitting(false)
  }

  return (
    <div className={embedded ? 'p-6 max-w-2xl mx-auto' : 'min-h-screen bg-black text-slate-100 p-8'}>
      {!embedded && <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>}
      <div className={embedded ? '' : 'max-w-2xl mx-auto'}>
        {!embedded && <h1 className="text-3xl font-bold mb-6">{labels.missedTradeButton}</h1>}
        {message && <div className={`p-4 rounded-lg mb-6 border ${message.startsWith('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>{message}</div>}
        <form onSubmit={handleSubmit} className="space-y-6 bg-zinc-900 border border-zinc-800 p-6 rounded-lg">
          <InputField label={labels.instrument} value={form.instrument} onChange={(e) => handleInput('instrument', e.target.value)} placeholder={labels.instrumentPlaceholder} required />
          <SelectField label="Direction" value={form.direction} onChange={(e) => handleInput('direction', e.target.value)} options={LONG_SHORT_OPTIONS} required />
          <InputField label="Before Trade Chart/Notes (Optional)" type="url" value={form.beforeUrl} onChange={(e) => handleInput('beforeUrl', e.target.value)} placeholder="https://tradingview.com/chart/..." />
          <SelectField label={labels.missedPattern} value={form.pattern} onChange={(e) => handleInput('pattern', e.target.value)} options={missedPatternOptions} />
          <InputField label="After Trade Review (Optional)" type="url" value={form.afterUrl} onChange={(e) => handleInput('afterUrl', e.target.value)} placeholder="https://tradingview.com/chart/..." />
          <InputField label="Potential Return (%)" type="number" step="0.01" value={form.potential} onChange={(e) => handleInput('potential', e.target.value)} placeholder="e.g., 2.5 for +2.5" />
          <button type="submit" disabled={isSubmitting} className="w-full p-4 bg-brand-600 hover:bg-brand-700 disabled:bg-zinc-700 text-white rounded-lg font-semibold transition-colors">
            {isSubmitting ? 'Logging...' : 'Log Missed Trade'}
          </button>
        </form>
      </div>
    </div>
  )
}

const ViewMissedTrades = ({ setCurrentView, config, embedded = false }) => {
  const { tables, missedColumns, labels, missedAnalyticsLabels } = config
  const missedTable = tables.missed

  const [missed, setMissed] = useState([])
  const [loading, setLoading] = useState(true)
  const [activeTab, setActiveTab] = useState('overview')

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      try {
        const { data, error } = await supabase.from(missedTable).select('*').order(missedColumns.createdAt, { ascending: false })
        if (error) throw error
        setMissed(data || [])
      } catch (err) {
        console.error('Error loading missed trades:', err.message)
      }
      setLoading(false)
    }
    load()
  }, [missedTable, missedColumns.createdAt])

  const toNumber = (v) => (v === null || v === undefined || v === '') ? 0 : parseFloat(v)
  const totalPct = missed.reduce((s, r) => s + toNumber(r[missedColumns.potential]), 0)
  const avgPct = missed.length ? (totalPct / missed.length) : 0

  return (
    <div className={embedded ? 'p-6' : 'min-h-screen bg-black text-slate-100 p-8'}>
      {!embedded && <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>}
      <div className={embedded ? '' : 'max-w-7xl mx-auto'}>
        {!embedded && <h1 className="text-3xl font-bold mb-8">{labels.missedDataButton}</h1>}

        <div className="flex gap-2 mb-6">
          <button onClick={() => setActiveTab('overview')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'overview' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Overview</button>
          <button onClick={() => setActiveTab('analytics')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'analytics' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Analytics</button>
          <button onClick={() => setActiveTab('trades')} className={`px-4 py-2 rounded-lg border transition-colors ${activeTab === 'trades' ? 'bg-brand-600 text-white border-brand-500' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>Missed Trades Table</button>
        </div>

        {activeTab === 'overview' && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-8">
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Missed Trades</h3><p className="text-2xl font-bold text-slate-100">{missed.length}</p></div>
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Total Potential (Σ%)</h3><p className={`text-2xl font-bold ${totalPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{totalPct.toFixed(2)}%</p></div>
            <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg"><h3 className="text-sm text-slate-400">Avg Potential / Miss</h3><p className="text-2xl font-bold text-slate-100">{avgPct.toFixed(2)}%</p></div>
          </div>
        )}

        {activeTab === 'analytics' && <MissedTradesAnalytics missed={missed} config={config} />}

        {activeTab === 'trades' && (
          <>
            {loading ? (
              <p className="text-slate-400">Loading missed trades...</p>
            ) : missed.length === 0 ? (
              <p className="text-slate-400">No missed trades logged.</p>
            ) : (
              <div className="overflow-x-auto -mx-4 px-4">
                <table className="min-w-max w-full bg-zinc-900 rounded-lg overflow-hidden border border-zinc-800">
                  <thead className="bg-zinc-800">
                    <tr>
                      <th className="p-3 text-left text-slate-300">Date</th>
                      <th className="p-3 text-left text-slate-300">{labels.missedTableInstrument}</th>
                      <th className="p-3 text-left text-slate-300">Direction</th>
                      <th className="p-3 text-left text-slate-300">{labels.missedTablePattern}</th>
                      <th className="p-3 text-left text-slate-300">Before Link</th>
                      <th className="p-3 text-left text-slate-300">After Link</th>
                      <th className="p-3 text-left text-slate-300">Potential Return (%)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {missed.map((row, idx) => (
                      <tr key={row[missedColumns.id] || idx} className={idx % 2 === 0 ? 'bg-zinc-900' : 'bg-slate-750'}>
                        <td className="p-3 text-sm text-slate-300">{row[missedColumns.createdAt] ? new Date(row[missedColumns.createdAt]).toLocaleDateString() : '-'}</td>
                        <td className="p-3 font-semibold text-slate-100">{row[missedColumns.instrument]}</td>
                        <td className="p-3">
                          <span className={`px-2 py-1 rounded text-xs font-medium ${row[missedColumns.direction] === 'long' ? 'bg-emerald-900/40 text-emerald-300 border border-emerald-800' : 'bg-red-900/40 text-red-300 border border-red-800'}`}>
                            {(row[missedColumns.direction] || '').toUpperCase()}
                          </span>
                        </td>
                        <td className="p-3 text-slate-300">{row[missedColumns.pattern] || '-'}</td>
                        <td className="p-3">{row[missedColumns.beforeUrl] ? <a href={row[missedColumns.beforeUrl]} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 text-xs underline">Before</a> : <span className="text-slate-500 text-xs">-</span>}</td>
                        <td className="p-3">{row[missedColumns.afterUrl] ? <a href={row[missedColumns.afterUrl]} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 text-xs underline">After</a> : <span className="text-slate-500 text-xs">-</span>}</td>
                        <td className="p-3">{(row[missedColumns.potential] !== null && row[missedColumns.potential] !== undefined && row[missedColumns.potential] !== '') ? (
                          <span className={`${row[missedColumns.potential] >= 0 ? 'text-emerald-400' : 'text-red-400'} font-semibold`}>{parseFloat(row[missedColumns.potential]).toFixed(2)}%</span>
                        ) : <span className="text-slate-500">-</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const NewTradeView = ({ setCurrentView, formData, setFormData, isSubmitting, setIsSubmitting, message, setMessage, config, sidePanel, onTradeLogged }) => {
  const {
    tables,
    tradeColumns,
    labels,
    entryTypeOptions,
    ruleOptions,
    zoneOptions,
    patternOptions,
    stopSizeStep,
    riskFraction,
    classes,
    accounts = [],
    checklist = {},
    tickPresets = []
  } = config
  const tradesTable = tables.trades
  const balanceTable = tables.balance
  const balanceColumns = config.balanceColumns
  const accountField = tradeColumns.account
  const hasMultipleAccounts = accounts.length > 0 && balanceColumns.currency
  const defaultAccountValue = resolveDefaultAccount(config, accounts)
  const checklistTables = checklist.tables || {}
  const checklistLogColumns = checklist.logColumns || DEFAULT_CHECKLIST_LOG_COLUMNS
  const checklistAttemptColumns = checklist.attemptColumns || DEFAULT_CHECKLIST_ATTEMPT_COLUMNS
  const workspaceValue = checklist.workspaceValue || config.key

  const [currentBalance, setCurrentBalance] = useState(0)
  const [balanceLoading, setBalanceLoading] = useState(true)
  const [accountBalances, setAccountBalances] = useState({})
  const [checklistComplete, setChecklistComplete] = useState(false)
  const [checklistSnapshot, setChecklistSnapshot] = useState(null)
  const [pasteFormState, setPasteFormState] = useState('idle')
  const [riskAtEntryTouched, setRiskAtEntryTouched] = useState(false)
  const [reviewPending, setReviewPending] = useState(null)
  const [duplicateAccounts, setDuplicateAccounts] = useState([])

  useEffect(() => {
    if (!tradeColumns.premium) return
    const handlePaste = async e => {
      const items = e.clipboardData?.items
      if (!items) return
      const imageItem = Array.from(items).find(i => i.type.startsWith('image/'))
      if (!imageItem) return
      const file = imageItem.getAsFile()
      if (!file) return
      setPasteFormState('loading')
      const reader = new FileReader()
      reader.onload = async ev => {
        const [header, base64] = ev.target.result.split(',')
        const mediaType = header.match(/data:(.*);/)?.[1] || 'image/png'
        try {
          const res = await authedFetch('/api/extract-greeks', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ imageBase64: base64, mediaType })
          })
          const data = await res.json()
          if (data.error) throw new Error(data.error)
          setFormData(prev => ({
            ...prev,
            ...(data.strike != null ? { strike: String(data.strike) } : {}),
            ...(data.stockPrice != null ? { entryStockPrice: String(data.stockPrice) } : {}),
            ...(data.premium != null ? { quotedPremium: String(data.premium) } : {}),
            ...(data.delta != null ? { delta: String(data.delta) } : {}),
            ...(data.gamma != null ? { gamma: String(data.gamma) } : {}),
            ...(data.theta != null ? { theta: String(data.theta) } : {}),
            ...(data.vega != null ? { vega: String(data.vega) } : {}),
            ...(data.iv != null ? { impliedVolOverride: String(data.iv) } : {}),
            ...(data.optionType ? { optionType: data.optionType } : {}),
          }))
          setPasteFormState('success')
          setTimeout(() => setPasteFormState('idle'), 4000)
        } catch {
          setPasteFormState('error')
          setTimeout(() => setPasteFormState('idle'), 4000)
        }
      }
      reader.readAsDataURL(file)
    }
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [tradeColumns.premium, setFormData])

  useEffect(() => {
    if (!tradeColumns.exitDate) { setReviewPending(false); return }
    const check = async () => {
      const { from, to } = getLastWeekBounds()
      const { data } = await supabase
        .from(tradesTable)
        .select(`${tradeColumns.id}, journal_notes`)
        .eq(tradeColumns.status, 'closed')
        .gte(tradeColumns.exitDate, from.toISOString())
        .lte(tradeColumns.exitDate, to.toISOString())
      const unreviewed = (data || []).filter(t => !t.journal_notes?.trim())
      setReviewPending(unreviewed.length > 0 ? unreviewed.length : false)
    }
    check()
  }, [tradesTable, tradeColumns.exitDate, tradeColumns.id, tradeColumns.status])

  useEffect(() => {
    if (!checklistComplete) return
    if (hasMultipleAccounts && !formData.account && defaultAccountValue) {
      setFormData(prev => ({ ...prev, account: defaultAccountValue }))
    }
  }, [checklistComplete, defaultAccountValue, formData.account, hasMultipleAccounts, setFormData])

  useEffect(() => {
    if (!checklistComplete) return
    const loadBalances = async () => {
      setBalanceLoading(true)
      try {
        const { data, error } = await supabase
          .from(balanceTable)
          .select('*')
          .order(balanceColumns.createdAt, { ascending: false })

        if (error) throw error
        const history = data || []

        if (hasMultipleAccounts) {
          const balances = accounts.reduce((acc, account) => {
            const latest = history.find(entry => entry[balanceColumns.currency] === account.value)
            acc[account.value] = latest ? parseFloat(latest[balanceColumns.balance]) || 0 : 0
            return acc
          }, {})
          setAccountBalances(balances)
          const selected = formData.account || defaultAccountValue
          setCurrentBalance(selected ? balances[selected] || 0 : 0)
        } else {
          const latest = history[0]
          setCurrentBalance(latest ? parseFloat(latest[balanceColumns.balance]) || 0 : 0)
        }
      } catch (err) {
        console.error('Error loading balance:', err.message)
      }
      setBalanceLoading(false)
    }
    loadBalances()
  }, [accounts, balanceColumns.balance, balanceColumns.createdAt, balanceColumns.currency, balanceTable, checklistComplete, defaultAccountValue, formData.account, hasMultipleAccounts])

  useEffect(() => {
    if (!checklistComplete) return
    if (!hasMultipleAccounts) return
    const selected = formData.account || defaultAccountValue
    if (!selected) return
    setCurrentBalance(accountBalances[selected] || 0)
  }, [accountBalances, checklistComplete, defaultAccountValue, formData.account, hasMultipleAccounts])

  const maxRisk = currentBalance * (riskFraction || 0)
  const riskAmount = parseFloat(formData.riskAmount) || 0
  const exceedsLimit = tradeColumns.riskAmount ? riskAmount > maxRisk : false
  const selectedAccountValue = formData.account || defaultAccountValue || ''
  const selectedAccountLabel = accounts.find(account => account.value === selectedAccountValue)?.label

  const handleInputChange = (field, value) => {
    setFormData(prev => ({ ...prev, [field]: value }))
  }

  const handleRiskAtEntryChange = (value) => {
    setRiskAtEntryTouched(true)
    setFormData(prev => ({ ...prev, riskAtEntry: value }))
  }

  const handleLossAtStop = useCallback((absLoss) => {
    if (riskAtEntryTouched || absLoss === null) return
    setFormData(prev => ({ ...prev, riskAtEntry: String(absLoss) }))
  }, [riskAtEntryTouched, setFormData])

  const logChecklistAttempt = useCallback(async ({ status, snapshot, failureReason }) => {
    if (!checklistTables.attempts) return
    const payload = {}
    if (checklistAttemptColumns.workspace) payload[checklistAttemptColumns.workspace] = workspaceValue
    if (checklistAttemptColumns.status) payload[checklistAttemptColumns.status] = status
    if (checklistAttemptColumns.answers) payload[checklistAttemptColumns.answers] = snapshot || null
    if (checklistAttemptColumns.zone) payload[checklistAttemptColumns.zone] = snapshot?.zone || null
    if (checklistAttemptColumns.failureReason) payload[checklistAttemptColumns.failureReason] = failureReason || null
    const { error } = await supabase.from(checklistTables.attempts).insert([payload])
    if (error) throw new Error(error.message)
  }, [checklistAttemptColumns.answers, checklistAttemptColumns.failureReason, checklistAttemptColumns.status, checklistAttemptColumns.workspace, checklistAttemptColumns.zone, checklistTables.attempts, workspaceValue])

  const logChecklistForTrade = useCallback(async (tradeId, snapshot) => {
    if (!tradeId || !snapshot || !checklistTables.logs) return
    const payload = {}
    if (checklistLogColumns.workspace) payload[checklistLogColumns.workspace] = workspaceValue
    if (checklistLogColumns.tradeId) payload[checklistLogColumns.tradeId] = tradeId
    if (checklistLogColumns.answers) payload[checklistLogColumns.answers] = snapshot
    if (checklistLogColumns.zone) payload[checklistLogColumns.zone] = snapshot.zone || null
    if (checklistLogColumns.status) payload[checklistLogColumns.status] = 'passed'
    const { error } = await supabase.from(checklistTables.logs).insert([payload])
    if (error) throw new Error(error.message)
  }, [checklistLogColumns.answers, checklistLogColumns.status, checklistLogColumns.tradeId, checklistLogColumns.workspace, checklistLogColumns.zone, checklistTables.logs, workspaceValue])

  const handleChecklistUnlock = useCallback(async (snapshot) => {
    await logChecklistAttempt({ status: 'passed', snapshot })
    setChecklistSnapshot(snapshot)
    setChecklistComplete(true)
  }, [logChecklistAttempt])

  const handleChecklistAttemptRecord = useCallback(async ({ status, snapshot, failureReason }) => {
    await logChecklistAttempt({ status, snapshot, failureReason })
  }, [logChecklistAttempt])

  const handleChecklistReset = () => {
    setChecklistSnapshot(null)
    setChecklistComplete(false)
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setIsSubmitting(true)
    setMessage('')

    if (!checklistSnapshot) {
      setMessage('Checklist snapshot missing. Please redo the decision gate.')
      setChecklistComplete(false)
      setIsSubmitting(false)
      return
    }

    try {
      const payload = {}
      const assignValue = (column, value) => {
        if (!column) return
        payload[column] = value
      }

      assignValue(tradeColumns.instrument, config.uppercaseInstrument ? formData.instrument.toUpperCase() : formData.instrument)
      assignValue(tradeColumns.direction, formData.direction || null)
      assignValue(tradeColumns.optionType, formData.optionType || null)
      assignValue(tradeColumns.stopSize, formData.stopSize === '' ? null : (formData.stopSize ? parseFloat(formData.stopSize) : null))
      assignValue(tradeColumns.strike, formData.strike === '' ? null : (formData.strike ? parseFloat(formData.strike) : null))
      assignValue(tradeColumns.expiry, formData.expiry || null)
      assignValue(tradeColumns.contracts, formData.contracts === '' ? null : (formData.contracts ? parseFloat(formData.contracts) : null))
      // entry premium: user override takes priority; otherwise fall back to quoted premium (market) or leave null (buy_stop — filled after execution)
      const _submitEntryPrem = formData.premium !== '' && formData.premium ? parseFloat(formData.premium) : (formData.entryOrderType !== 'buy_stop' && formData.quotedPremium ? parseFloat(formData.quotedPremium) : null)
      assignValue(tradeColumns.premium, _submitEntryPrem)
      assignValue(tradeColumns.quotedPremium, formData.quotedPremium === '' ? null : (formData.quotedPremium ? parseFloat(formData.quotedPremium) : null))
      assignValue(tradeColumns.entryOrderType, formData.entryOrderType || 'market')
      assignValue(tradeColumns.entryTriggerStockPrice, formData.entryTriggerStockPrice === '' ? null : (formData.entryTriggerStockPrice ? parseFloat(formData.entryTriggerStockPrice) : null))
      assignValue(tradeColumns.assumedDaysToEntry, formData.assumedDaysToEntry === '' ? null : (formData.assumedDaysToEntry ? parseInt(formData.assumedDaysToEntry) : null))
      assignValue(tradeColumns.entryStockPrice, formData.entryStockPrice === '' ? null : (formData.entryStockPrice ? parseFloat(formData.entryStockPrice) : null))
      assignValue(tradeColumns.delta, formData.delta === '' ? null : (formData.delta ? parseFloat(formData.delta) : null))
      assignValue(tradeColumns.gamma, formData.gamma === '' ? null : (formData.gamma ? parseFloat(formData.gamma) : null))
      assignValue(tradeColumns.theta, formData.theta === '' ? null : (formData.theta ? parseFloat(formData.theta) : null))
      assignValue(tradeColumns.vega, formData.vega === '' ? null : (formData.vega ? parseFloat(formData.vega) : null))
      assignValue(tradeColumns.slStockPrice, formData.slStockPrice === '' ? null : (formData.slStockPrice ? parseFloat(formData.slStockPrice) : null))
      assignValue(tradeColumns.tpStockPrice, formData.tpStockPrice === '' ? null : (formData.tpStockPrice ? parseFloat(formData.tpStockPrice) : null))
      assignValue(tradeColumns.entryPrice, formData.entryPrice === '' ? null : (formData.entryPrice ? parseFloat(formData.entryPrice) : null))
      assignValue(tradeColumns.lotSize, formData.lotSize === '' ? null : (formData.lotSize ? parseFloat(formData.lotSize) : null))
      assignValue(tradeColumns.stopLossPips, formData.stopLossPips === '' ? null : (formData.stopLossPips ? parseFloat(formData.stopLossPips) : null))
      assignValue(tradeColumns.takeProfitPips, formData.takeProfitPips === '' ? null : (formData.takeProfitPips ? parseFloat(formData.takeProfitPips) : null))
      assignValue(tradeColumns.dollarPerTick, formData.dollarPerTick === '' ? null : (formData.dollarPerTick ? parseFloat(formData.dollarPerTick) : null))
      assignValue(tradeColumns.stopLossTicks, formData.stopLossTicks === '' ? null : (formData.stopLossTicks ? parseInt(formData.stopLossTicks) : null))
      assignValue(tradeColumns.targetTicks, formData.targetTicks === '' ? null : (formData.targetTicks ? parseInt(formData.targetTicks) : null))
      assignValue(tradeColumns.riskAmount, formData.riskAmount === '' ? null : (formData.riskAmount ? parseFloat(formData.riskAmount) : null))
      assignValue(tradeColumns.forecastUrl, formData.forecastUrl || null)
      assignValue(tradeColumns.entryUrl, formData.entryUrl || null)
      assignValue(tradeColumns.entryType, formData.entryType || null)
      assignValue(tradeColumns.rule, formData.rule || null)
      assignValue(tradeColumns.zone, formData.zone || null)
      assignValue(tradeColumns.pattern, formData.pattern || null)
      assignValue(tradeColumns.notes, formData.notes || null)
      assignValue(tradeColumns.playType, formData.playType || null)
      assignValue(tradeColumns.riskAtEntry, formData.riskAtEntry === '' ? null : parseFloat(formData.riskAtEntry))
      assignValue(tradeColumns.status, 'open')
      assignValue(accountField, formData.account || defaultAccountValue || null)

      const { data, error } = await supabase
        .from(tradesTable)
        .insert([payload])
        .select()
        .single()

      if (error) throw error

      if (data?.[tradeColumns.id]) {
        try {
          await logChecklistForTrade(data[tradeColumns.id], checklistSnapshot)
        } catch (logError) {
          console.error('Checklist log error:', logError.message)
        }
      }

      if (duplicateAccounts.length > 0 && accountField) {
        const dupePayloads = duplicateAccounts.map(accountValue => ({ ...payload, [accountField]: accountValue }))
        await supabase.from(tradesTable).insert(dupePayloads)
      }

      setMessage('Trade added successfully!')
      setFormData({ ...config.formDefaults })
      setChecklistSnapshot(null)
      setChecklistComplete(false)
      setDuplicateAccounts([])
      if (onTradeLogged) onTradeLogged()
    } catch (err) {
      setMessage(`Error: ${err.message}`)
    }

    setIsSubmitting(false)
  }

  if (reviewPending === null) {
    return (
      <div className="min-h-screen bg-black text-slate-100 flex items-center justify-center">
        <p className="text-slate-400 text-sm">Checking weekly review status...</p>
      </div>
    )
  }

  if (reviewPending) {
    return (
      <div className="min-h-screen bg-black text-slate-100 flex items-center justify-center p-8">
        <div className="max-w-lg w-full bg-zinc-950 border border-amber-500/30 rounded-xl p-8 text-center">
          <p className="text-5xl mb-5">⚠️</p>
          <h2 className="text-2xl font-bold mb-3">Weekly Review Pending</h2>
          <p className="text-slate-400 mb-8">
            You have <span className="text-white font-semibold">{reviewPending} trade{reviewPending !== 1 ? 's' : ''}</span> from last week without a self-review.
            Complete your weekly review before logging new trades.
          </p>
          <button
            onClick={() => setCurrentView('weekly-review')}
            className="w-full px-6 py-3 bg-brand-600 hover:bg-brand-500 text-white font-semibold rounded-lg mb-4 transition-colors"
          >
            Go to Weekly Review
          </button>
          <button
            onClick={() => setCurrentView('menu')}
            className="text-slate-500 hover:text-slate-300 text-sm transition-colors"
          >
            Back to menu
          </button>
        </div>
      </div>
    )
  }

  if (!checklistComplete) {
    return (
      <FalconFXChecklist
        onBack={() => setCurrentView('menu')}
        onUnlock={handleChecklistUnlock}
        onLogAttempt={handleChecklistAttemptRecord}
      />
    )
  }

  // Solve sigma and forecast entry premium for BS-based card
  const _cardSigma = (() => {
    const S = parseFloat(formData.entryStockPrice)
    const qP = parseFloat(formData.quotedPremium || formData.premium)
    const K = parseFloat(formData.strike)
    const dte = formData.expiry ? Math.max(0, Math.ceil((new Date(formData.expiry) - new Date()) / 86400000)) : null
    if (S && qP && K && dte > 0) return solveIV({ S, K, T: dte / 365, premium: qP, optionType: formData.optionType || 'call' })
    const ivOvr = parseFloat(formData.impliedVolOverride)
    if (ivOvr > 0) return ivOvr
    return null
  })()

  const computedEntryPremium = (() => {
    if (formData.entryOrderType !== 'buy_stop') {
      return parseFloat(formData.quotedPremium) || parseFloat(formData.premium) || null
    }
    if (!_cardSigma) return null
    const K = parseFloat(formData.strike)
    const dte = formData.expiry ? Math.max(0, Math.ceil((new Date(formData.expiry) - new Date()) / 86400000)) : null
    const trigger = parseFloat(formData.entryTriggerStockPrice)
    const dEntry = parseInt(formData.assumedDaysToEntry) || 3
    if (!K || !dte || !trigger) return null
    return bsForecastPremium({ triggerStock: trigger, daysToEntry: dEntry, sigma: _cardSigma, K, daysToExpiry: dte, optionType: formData.optionType || 'call' })
  })()

  // Use entryPremium (not quotedPremium) for breakeven so buy-stop breakeven is accurate
  const _effectiveEntryPremium = parseFloat(formData.premium) || computedEntryPremium || parseFloat(formData.quotedPremium) || null

  const autoBreakevenStock = (() => {
    const str = parseFloat(formData.strike)
    const prem = _effectiveEntryPremium
    const ot = formData.optionType
    if (isNaN(str) || !prem || !ot) return null
    return ot === 'call' ? str + prem : str - prem
  })()

  return (
    <div className={`min-h-screen bg-black text-slate-100 ${sidePanel ? 'flex' : 'p-8'}`}>
      <div className={sidePanel ? 'flex-1 min-w-0 overflow-y-auto p-8' : ''}>
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className={sidePanel ? '' : 'max-w-2xl mx-auto'}>
        <div className="flex justify-between items-center mb-8 gap-4">
          <h1 className="text-3xl font-bold whitespace-nowrap">{labels.newTradeTitle}</h1>
          <div className="shrink-0">
            {balanceLoading ? (
              <div className="text-slate-400">Loading balance...</div>
            ) : (
              <div className="bg-zinc-900 border border-zinc-800 p-5 md:p-6 rounded-lg w-fit min-w-[22rem] md:min-w-[28rem] text-left">
                <div className="text-base">
                  <span className="text-slate-400">{labels.balanceHeroLabel}</span>
                  {hasMultipleAccounts && selectedAccountLabel && (
                    <span className="ml-2 text-xs text-slate-500">({selectedAccountLabel})</span>
                  )}
                  <span className="ml-2 text-slate-100 font-semibold">${currentBalance.toFixed(2)}</span>
                </div>
                <div className="mt-2 flex items-center justify-start text-left text-xs md:text-sm text-slate-300 whitespace-nowrap">
                  <span>0.25% Risk: <span className="text-emerald-400 font-semibold">${(currentBalance * 0.0025).toFixed(2)}</span></span>
                  <span className="mx-2 text-slate-500">|</span>
                  <span>0.5% Risk: <span className="text-emerald-400 font-semibold">${(currentBalance * 0.005).toFixed(2)}</span></span>
                  <span className="mx-2 text-slate-500">|</span>
                  <span>1% Risk: <span className="text-emerald-400 font-semibold">${(currentBalance * 0.01).toFixed(2)}</span></span>
                </div>
              </div>
            )}
          </div>
        </div>

        {message && (
          <div className={`p-4 rounded-lg mb-6 border ${message.includes('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
            {message}
          </div>
        )}

        {checklistSnapshot && (
          <div className="flex items-center justify-between bg-emerald-900/20 border border-emerald-800/40 rounded-lg px-4 py-3 mb-6">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-emerald-400 text-sm font-semibold">✓ Checklist complete</span>
              {checklistSnapshot.zone && (
                <span className="text-xs text-slate-400">Zone: {checklistSnapshot.zone}</span>
              )}
              <span className="text-xs text-slate-500">{new Date(checklistSnapshot.recordedAt).toLocaleTimeString()}</span>
            </div>
            <button type="button" onClick={handleChecklistReset}
              className="text-xs text-slate-400 hover:text-slate-200 transition-colors shrink-0">
              Redo Checklist
            </button>
          </div>
        )}

        {tradeColumns.premium && (
          <div
            onDrop={async e => {
              e.preventDefault()
              const file = e.dataTransfer?.files?.[0]
              if (!file || !file.type.startsWith('image/')) return
              setPasteFormState('loading')
              const reader = new FileReader()
              reader.onload = async ev => {
                const [header, base64] = ev.target.result.split(',')
                const mediaType = header.match(/data:(.*);/)?.[1] || 'image/png'
                try {
                  const res = await authedFetch('/api/extract-greeks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ imageBase64: base64, mediaType }) })
                  const data = await res.json()
                  if (data.error) throw new Error(data.error)
                  setFormData(prev => ({
                    ...prev,
                    ...(data.strike != null ? { strike: String(data.strike) } : {}),
                    ...(data.stockPrice != null ? { entryStockPrice: String(data.stockPrice) } : {}),
                    ...(data.premium != null ? { quotedPremium: String(data.premium) } : {}),
                    ...(data.delta != null ? { delta: String(data.delta) } : {}),
                    ...(data.gamma != null ? { gamma: String(data.gamma) } : {}),
                    ...(data.theta != null ? { theta: String(data.theta) } : {}),
                    ...(data.vega != null ? { vega: String(data.vega) } : {}),
                    ...(data.iv != null ? { impliedVolOverride: String(data.iv) } : {}),
                    ...(data.optionType ? { optionType: data.optionType } : {}),
                  }))
                  setPasteFormState('success')
                  setTimeout(() => setPasteFormState('idle'), 4000)
                } catch { setPasteFormState('error'); setTimeout(() => setPasteFormState('idle'), 4000) }
              }
              reader.readAsDataURL(file)
            }}
            onDragOver={e => e.preventDefault()}
            className={`mb-6 rounded-lg border-2 border-dashed px-4 py-4 text-center text-sm transition-colors cursor-default ${
              pasteFormState === 'loading' ? 'border-zinc-700 bg-zinc-900/50 text-slate-400' :
              pasteFormState === 'success' ? 'border-emerald-700/50 bg-emerald-900/10 text-emerald-400' :
              pasteFormState === 'error' ? 'border-red-700/50 bg-red-900/10 text-red-400' :
              'border-zinc-800 text-slate-500 hover:border-slate-500 hover:text-slate-300'
            }`}
          >
            {pasteFormState === 'loading' && 'Extracting from screenshot...'}
            {pasteFormState === 'success' && '✓ Auto-filled strike, stock price, premium & Greeks — review and adjust'}
            {pasteFormState === 'error' && 'Could not extract — fill in fields manually'}
            {pasteFormState === 'idle' && 'Paste broker screenshot (Ctrl+V / ⌘V) or drag & drop to auto-fill option fields'}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-6 bg-zinc-900 border border-zinc-800 p-6 rounded-lg">
          {accountField && accounts.length > 0 && (
            <SelectField
              label={labels.accountLabel}
              value={formData.account || defaultAccountValue || ''}
              onChange={(e) => handleInputChange('account', e.target.value)}
              options={accounts}
              required
            />
          )}
          <InputField label={labels.instrument} value={formData.instrument} onChange={(e) => handleInputChange('instrument', e.target.value)} placeholder={labels.instrumentPlaceholder} required />

          {tradeColumns.optionType && config.optionTypeOptions && (
            <SelectField
              label={labels.optionTypeLabel || 'Option Type'}
              value={formData.optionType}
              onChange={(e) => handleInputChange('optionType', e.target.value)}
              options={config.optionTypeOptions}
              required
            />
          )}

          {tradeColumns.direction && (
            <SelectField
              label={labels.directionLabel || 'Direction'}
              value={formData.direction}
              onChange={(e) => handleInputChange('direction', e.target.value)}
              options={config.directionOptions || LONG_SHORT_OPTIONS}
              required
            />
          )}

          {tradeColumns.playType && config.playTypeOptions && (
            <SelectField
              label={labels.playTypeLabel || 'Play Type'}
              value={formData.playType}
              onChange={(e) => handleInputChange('playType', e.target.value)}
              options={[{ value: '', label: 'Select type...' }, ...config.playTypeOptions]}
            />
          )}

          {tradeColumns.stopSize && labels.stopSizeLabel && (
            <InputField label={labels.stopSizeLabel} type="number" step={stopSizeStep || '0.01'} value={formData.stopSize} onChange={(e) => handleInputChange('stopSize', e.target.value)} placeholder="e.g., 0.50" />
          )}

          {tradeColumns.strike && (
            <InputField label={labels.strikeLabel || 'Strike Price ($)'} type="number" step="0.01" value={formData.strike} onChange={(e) => handleInputChange('strike', e.target.value)} placeholder="e.g., 175.50" />
          )}

          {tradeColumns.expiry && (
            <InputField label={labels.expiryLabel || 'Expiration Date'} type="date" value={formData.expiry} onChange={(e) => handleInputChange('expiry', e.target.value)} />
          )}

          {tradeColumns.contracts && (
            <InputField label={labels.contractsLabel || 'Contracts'} type="number" step="1" value={formData.contracts} onChange={(e) => handleInputChange('contracts', e.target.value)} placeholder="e.g., 3" />
          )}

          {tradeColumns.premium && (
            <>
              {/* Entry order type toggle */}
              <div className="mb-4">
                <label className="block text-sm font-medium mb-2 text-zinc-400">Entry Order Type</label>
                <div className="flex gap-2">
                  {['market', 'buy_stop'].map(v => (
                    <button key={v} type="button"
                      onClick={() => handleInputChange('entryOrderType', v)}
                      className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${formData.entryOrderType === v ? 'bg-white text-black border-white' : 'bg-zinc-900 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>
                      {v === 'market' ? 'Market' : 'Buy Stop'}
                    </button>
                  ))}
                </div>
              </div>

              {/* Quoted premium — always shown */}
              <InputField label="Quoted premium (chain mid)" type="number" step="0.01" value={formData.quotedPremium} onChange={(e) => handleInputChange('quotedPremium', e.target.value)} placeholder="e.g., 2.45" />

              {/* Buy-stop specific fields */}
              {formData.entryOrderType === 'buy_stop' && (
                <>
                  <div className="grid grid-cols-3 gap-4 mb-4">
                    <div>
                      <label className="block text-sm font-medium mb-2 text-zinc-400">Trigger Stock Price ($)</label>
                      <input type="number" step="0.01" value={formData.entryTriggerStockPrice} onChange={e => handleInputChange('entryTriggerStockPrice', e.target.value)} placeholder="e.g. 155.00"
                        className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 placeholder-slate-400 text-sm" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-2 text-zinc-400">Days to Entry</label>
                      <input type="number" step="1" min="0" value={formData.assumedDaysToEntry} onChange={e => handleInputChange('assumedDaysToEntry', e.target.value)} placeholder="3"
                        className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 placeholder-slate-400 text-sm" />
                    </div>
                    <div>
                      <label className="block text-sm font-medium mb-2 text-zinc-400">Days to Stop/Target</label>
                      <input type="number" step="1" min="0" value={formData.assumedDaysToStop} onChange={e => handleInputChange('assumedDaysToStop', e.target.value)} placeholder="0"
                        className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 placeholder-slate-400 text-sm" />
                    </div>
                  </div>
                  <div className="mb-4 p-3 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-300 text-xs">
                    ⚠ Never place a buy stop on the option&apos;s premium — theta pushes the option price down while the stock climbs, so the stop may never trigger even when the stock hits your level. Set a price alert on the underlying at your trigger and enter manually. Entries are not time-critical the way exits are.
                  </div>
                </>
              )}

              {/* Entry premium: computed or user override */}
              <div className="mb-4">
                <label className="block text-sm font-medium mb-2 text-zinc-400">
                  Entry Premium ($)
                  {formData.entryOrderType === 'buy_stop' && computedEntryPremium && (
                    <span className="ml-2 text-xs font-normal text-zinc-500">
                      Forecast: ${computedEntryPremium.toFixed(2)} — overestimate is intentional (constant-IV model; equity vol typically falls on rally)
                    </span>
                  )}
                </label>
                <input type="number" step="0.01"
                  value={formData.premium}
                  onChange={e => handleInputChange('premium', e.target.value)}
                  placeholder={computedEntryPremium ? `Auto: $${computedEntryPremium.toFixed(2)}` : (formData.quotedPremium ? `= ${formData.quotedPremium}` : 'e.g., 2.90')}
                  className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-emerald-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 placeholder-slate-400" />
              </div>
            </>
          )}

          {tradeColumns.entryStockPrice && (
            <InputField label={labels.entryStockPriceLabel || 'Entry Stock Price ($)'} type="number" step="0.01" value={formData.entryStockPrice} onChange={(e) => handleInputChange('entryStockPrice', e.target.value)} placeholder="e.g. 150.00" />
          )}

          {tradeColumns.delta && (
            <InputField label={labels.deltaLabel || 'Delta'} type="number" step="0.001" value={formData.delta} onChange={(e) => handleInputChange('delta', e.target.value)} placeholder="-0.45 for puts" />
          )}

          {tradeColumns.gamma && (
            <InputField label={labels.gammaLabel || 'Gamma'} type="number" step="0.001" value={formData.gamma} onChange={(e) => handleInputChange('gamma', e.target.value)} placeholder="e.g. 0.03" />
          )}

          {tradeColumns.theta && (
            <InputField label={labels.thetaLabel || 'Theta (Θ)'} type="number" step="0.001" value={formData.theta} onChange={(e) => handleInputChange('theta', e.target.value)} placeholder="-0.05 (daily decay)" />
          )}

          {tradeColumns.vega && (
            <InputField label={labels.vegaLabel || 'Vega (V)'} type="number" step="0.001" value={formData.vega} onChange={(e) => handleInputChange('vega', e.target.value)} placeholder="e.g. 0.12" />
          )}

          {tradeColumns.slStockPrice && (
            <InputField label={labels.slStockPriceLabel || 'SL Stock Price ($)'} type="number" step="0.01" value={formData.slStockPrice} onChange={e => handleInputChange('slStockPrice', e.target.value)} placeholder="e.g. 145.00" />
          )}

          {tradeColumns.tpStockPrice && (
            <InputField label={labels.tpStockPriceLabel || 'TP Stock Price ($)'} type="number" step="0.01" value={formData.tpStockPrice} onChange={e => handleInputChange('tpStockPrice', e.target.value)} placeholder="e.g. 158.00" />
          )}

          {tradeColumns.premium && (
            <InputField
              label="Breakeven at expiry ($)"
              type="number"
              step="0.01"
              value={formData.breakevenStock !== undefined && formData.breakevenStock !== '' ? formData.breakevenStock : (autoBreakevenStock !== null ? autoBreakevenStock.toFixed(2) : '')}
              onChange={e => handleInputChange('breakevenStock', e.target.value)}
              placeholder="Auto: strike ± entry premium"
            />
          )}

          {tradeColumns.entryPrice && (
            <InputField label={labels.entryPriceLabel || 'Entry Price'} type="number" step="0.00001" value={formData.entryPrice} onChange={(e) => handleInputChange('entryPrice', e.target.value)} placeholder="e.g., 1.08500" />
          )}

          {tradeColumns.lotSize && (
            <InputField label={labels.lotSizeLabel || 'Lot Size'} type="number" step="0.01" value={formData.lotSize} onChange={(e) => handleInputChange('lotSize', e.target.value)} placeholder="e.g., 0.01" />
          )}

          {tradeColumns.stopLossPips && (
            <InputField label={labels.stopLossPipsLabel || 'Stop Loss (Pips)'} type="number" step="0.1" value={formData.stopLossPips} onChange={(e) => handleInputChange('stopLossPips', e.target.value)} placeholder="e.g., 20" />
          )}

          {tradeColumns.takeProfitPips && (
            <InputField label={labels.takeProfitPipsLabel || 'Take Profit (Pips)'} type="number" step="0.1" value={formData.takeProfitPips} onChange={(e) => handleInputChange('takeProfitPips', e.target.value)} placeholder="e.g., 40" />
          )}

          {tradeColumns.dollarPerTick && (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-slate-300">{labels.dollarPerTickLabel || 'Dollar per Tick ($)'}</label>
              {tickPresets && tickPresets.length > 0 && (
                <div className="flex flex-wrap gap-2 mb-2">
                  {tickPresets.map(preset => (
                    <button
                      key={preset.symbol}
                      type="button"
                      onClick={() => handleInputChange('dollarPerTick', preset.dollarPerTick.toString())}
                      className={`px-2 py-1 rounded text-xs border transition-colors ${
                        formData.dollarPerTick === preset.dollarPerTick.toString()
                          ? 'bg-white text-black border-white'
                          : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'
                      }`}
                    >
                      {preset.symbol} (${preset.dollarPerTick})
                    </button>
                  ))}
                </div>
              )}
              <input
                type="number"
                step="0.01"
                value={formData.dollarPerTick}
                onChange={(e) => handleInputChange('dollarPerTick', e.target.value)}
                placeholder="e.g., 12.50"
                className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400"
              />
            </div>
          )}

          {tradeColumns.stopLossTicks && (
            <InputField label={labels.stopLossTicksLabel || 'Stop Loss (Ticks)'} type="number" step="1" value={formData.stopLossTicks} onChange={(e) => handleInputChange('stopLossTicks', e.target.value)} placeholder="e.g., 8" />
          )}

          {tradeColumns.targetTicks && (
            <InputField label={labels.targetTicksLabel || 'Target (Ticks)'} type="number" step="1" value={formData.targetTicks} onChange={(e) => handleInputChange('targetTicks', e.target.value)} placeholder="e.g., 24" />
          )}

          {tradeColumns.riskAmount && (
            <div className="mb-4">
              <InputField label="Risk Amount ($)" type="number" step="0.01" value={formData.riskAmount} onChange={(e) => handleInputChange('riskAmount', e.target.value)} placeholder={`Max: ${maxRisk.toFixed(2)}`} required />
              {formData.riskAmount && (
                <div className={`mt-2 p-2 rounded text-sm ${exceedsLimit ? 'bg-red-900/20 text-red-300 border border-red-800' : 'bg-emerald-900/20 text-emerald-300 border border-emerald-800'}`}>
                  {exceedsLimit ? `Risk exceeds ${(riskFraction * 100).toFixed(1)}% limit (${maxRisk.toFixed(2)})` : `Risk within limit (${currentBalance > 0 ? ((riskAmount / currentBalance) * 100).toFixed(2) : '0.00'}% of balance)`}
                </div>
              )}
            </div>
          )}

          {tradeColumns.entryType && entryTypeOptions && (
            <SelectField label="Entry Type" value={formData.entryType} onChange={(e) => handleInputChange('entryType', e.target.value)} options={entryTypeOptions} required />
          )}

          {tradeColumns.rule && ruleOptions && (
            <SelectField label="Market Context" value={formData.rule} onChange={(e) => handleInputChange('rule', e.target.value)} options={ruleOptions} required />
          )}

          {tradeColumns.zone && zoneOptions && (
            <SelectField label="Zone" value={formData.zone} onChange={(e) => handleInputChange('zone', e.target.value)} options={zoneOptions} required />
          )}

          {tradeColumns.pattern && patternOptions && (
            <SelectField label={labels.pattern} value={formData.pattern} onChange={(e) => handleInputChange('pattern', e.target.value)} options={patternOptions} required />
          )}

          {tradeColumns.entryUrl && (
            <InputField
              label={labels.entryUrlLabel || 'Chart / Notes URL'}
              type="url"
              value={formData.entryUrl}
              onChange={(e) => handleInputChange('entryUrl', e.target.value)}
              placeholder="https://tradingview.com/chart/..."
            />
          )}

          {tradeColumns.forecastUrl && (
            <InputField
              label={labels.forecastUrlLabel || 'Forecast TradingView URL (Optional)'}
              type="url"
              value={formData.forecastUrl || ''}
              onChange={(e) => handleInputChange('forecastUrl', e.target.value)}
              placeholder="https://tradingview.com/chart/..."
            />
          )}

          {tradeColumns.notes && (
            <div className="mb-6">
              <label className="block text-sm font-medium mb-2 text-slate-300">{labels.notesLabel || 'Notes'}</label>
              <textarea value={formData.notes} onChange={(e) => handleInputChange('notes', e.target.value)} placeholder="Trade setup, reasons, strategy..." rows="4" className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-400" />
            </div>
          )}

          {tradeColumns.premium && (
            <PnLDecisionCard
              premium={formData.premium || String(computedEntryPremium || '')}
              quotedPremium={formData.quotedPremium}
              entryPremium={String(_effectiveEntryPremium || '')}
              delta={formData.delta}
              gamma={formData.gamma}
              contracts={formData.contracts}
              currentStock={formData.entryStockPrice}
              targetStock={formData.tpStockPrice}
              stopStock={formData.slStockPrice}
              strike={formData.strike}
              daysToExpiry={formData.expiry ? String(Math.max(0, Math.ceil((new Date(formData.expiry) - new Date()) / 86400000))) : ''}
              entryOrderType={formData.entryOrderType || 'market'}
              entryTriggerStockPrice={formData.entryTriggerStockPrice}
              assumedDaysToEntry={formData.assumedDaysToEntry || '0'}
              assumedDaysToStop={formData.assumedDaysToStop || '0'}
              breakevenStock={formData.breakevenStock !== undefined && formData.breakevenStock !== '' ? formData.breakevenStock : (autoBreakevenStock !== null ? String(autoBreakevenStock) : '')}
              accountSize={currentBalance}
              optionType={formData.optionType}
              direction={formData.direction}
              onLossAtStop={handleLossAtStop}
            />
          )}

          {tradeColumns.riskAtEntry && (
            <InputField
              label="Risk at Entry ($)"
              type="number"
              step="0.01"
              value={formData.riskAtEntry}
              onChange={(e) => handleRiskAtEntryChange(e.target.value)}
              placeholder="Dollars you're willing to lose"
            />
          )}

          {hasMultipleAccounts && (
            <div className="pt-3 border-t border-zinc-800">
              <p className="text-xs text-slate-500 mb-2">Also log to</p>
              <div className="flex flex-wrap gap-4">
                {accounts
                  .filter(a => a.value !== (formData.account || defaultAccountValue))
                  .map(a => (
                    <label key={a.value} className="flex items-center gap-2 text-sm text-slate-300 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={duplicateAccounts.includes(a.value)}
                        onChange={e => setDuplicateAccounts(prev => e.target.checked ? [...prev, a.value] : prev.filter(v => v !== a.value))}
                        className="rounded border-zinc-600 bg-zinc-800 accent-brand-500"
                      />
                      {a.label}
                    </label>
                  ))}
              </div>
            </div>
          )}

          <button type="submit" disabled={isSubmitting || exceedsLimit} className={`w-full p-4 rounded-lg font-semibold transition-colors ${isSubmitting || exceedsLimit ? 'bg-zinc-700 text-white cursor-not-allowed' : classes.primaryAction}`}>
            {exceedsLimit ? `Risk Exceeds ${(riskFraction * 100).toFixed(1)}% Limit` : isSubmitting ? 'Adding Trade...' : 'Add Trade'}
          </button>
        </form>
      </div>
      </div>
      {sidePanel && (
        <div className="w-[440px] shrink-0 border-l border-zinc-900 sticky top-0 h-screen overflow-y-auto bg-zinc-950">
          {sidePanel}
        </div>
      )}
    </div>
  )
}

const MissedTradesView = ({ setCurrentView, config }) => {
  const [tab, setTab] = useState('log')
  return (
    <div className="min-h-screen bg-black text-slate-100">
      <div className="sticky top-0 z-10 bg-black/95 border-b border-zinc-900 px-8 py-3 flex items-center gap-3">
        <button onClick={() => setCurrentView('menu')} className="text-sm text-slate-500 hover:text-slate-200 transition-colors mr-4">← Menu</button>
        <button onClick={() => setTab('log')} className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${tab === 'log' ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-200'}`}>Log New</button>
        <button onClick={() => setTab('review')} className={`px-3 py-1.5 rounded text-sm font-medium transition-colors ${tab === 'review' ? 'bg-white/10 text-white' : 'text-slate-500 hover:text-slate-200'}`}>Review</button>
      </div>
      {tab === 'log'
        ? <MissedTradeView setCurrentView={setCurrentView} config={config} embedded />
        : <ViewMissedTrades setCurrentView={setCurrentView} config={config} embedded />
      }
    </div>
  )
}

const TradingPlanView = ({ setCurrentView, config }) => {
  const { tables, planColumns, labels } = config
  const planTable = tables.plan

  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const [planId, setPlanId] = useState(null)

  useEffect(() => {
    const loadPlan = async () => {
      setLoading(true)
      setMessage('')
      try {
        const { data, error } = await supabase
          .from(planTable)
          .select('*')
          .order(planColumns.updatedAt, { ascending: false })
          .limit(1)

        if (error) throw error
        if (data && data.length > 0) {
          setContent(data[0][planColumns.content] || '')
          setLastUpdated(data[0][planColumns.updatedAt])
          setPlanId(data[0][planColumns.id])
        } else {
          setContent('')
          setLastUpdated(null)
          setPlanId(null)
        }
      } catch (err) {
        setMessage(`Error: ${err.message}`)
      }
      setLoading(false)
    }
    loadPlan()
  }, [planTable, planColumns.content, planColumns.updatedAt, planColumns.id])

  const handleSave = async () => {
    setSaving(true)
    setMessage('')
    try {
      if (planId) {
        const { error, data } = await supabase
          .from(planTable)
          .update({ [planColumns.content]: content })
          .eq(planColumns.id, planId)
          .select()
          .limit(1)
        if (error) throw error
        const row = data?.[0]
        setLastUpdated(row?.[planColumns.updatedAt] || new Date().toISOString())
        setMessage(`${labels.planTitle} saved!`)
      } else {
        const { error, data } = await supabase
          .from(planTable)
          .insert([{ [planColumns.content]: content }])
          .select()
          .limit(1)
        if (error) throw error
        const row = data?.[0]
        setPlanId(row?.[planColumns.id] || null)
        setLastUpdated(row?.[planColumns.updatedAt] || new Date().toISOString())
        setMessage(`${labels.planTitle} created!`)
      }
    } catch (err) {
      setMessage(`Error: ${err.message}`)
    }
    setSaving(false)
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={() => setCurrentView('menu')} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-4xl mx-auto">
        <div className="flex items-baseline justify-between mb-4">
          <h1 className="text-3xl font-bold">{labels.planTitle}</h1>
          <div className="text-sm text-slate-400">
            {lastUpdated ? `Last updated: ${new Date(lastUpdated).toLocaleString()}` : 'No plan saved yet'}
          </div>
        </div>

        {message && (
          <div className={`p-4 rounded-lg mb-6 border ${message.startsWith('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
            {message}
          </div>
        )}

        <div className="bg-zinc-900 border border-zinc-800 p-6 rounded-lg">
          {loading ? (
            <div className="text-slate-400">Loading...</div>
          ) : (
            <>
              <label className="block text-sm font-medium mb-2 text-slate-300">Document your strategy, criteria, risk rules, and review checklist here.</label>
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Outline your strategy, criteria, risk management, and review routine..."
                rows={18}
                className="w-full p-4 bg-zinc-950 border border-zinc-800 rounded-lg text-slate-100 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20 placeholder-slate-500"
              />
              <div className="flex items-center justify-between mt-4">
                <div className="text-xs text-slate-500">Tip: Keep this updated as your playbook evolves.</div>
                <button
                  onClick={handleSave}
                  disabled={saving}
                  className="px-6 py-2 bg-brand-600 hover:bg-brand-700 disabled:bg-zinc-700 text-white rounded-lg font-semibold transition-colors"
                >
                  {saving ? 'Saving...' : labels.planSave}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

const PRESET_SL = [-1, -2, -3, -5]
const PRESET_TP = [2, 3, 5, 10]

// Option math lives in lib/optionMath.mjs (shared by every calculator).

const BREAKEVEN_THIN_EDGE_THRESHOLD = 0.5
const STOP_PRICE_BAND = 0.15 // +/-15% band on the predicted stop option price

const PnLDecisionCard = ({
  // Core inputs
  premium, delta, gamma, contracts,
  currentStock, targetStock, stopStock,
  breakevenStock, accountSize, optionType, direction,
  // BS / buy-stop inputs (all optional — fall back to delta-gamma when absent)
  quotedPremium, entryPremium,
  strike, daysToExpiry,
  entryOrderType, entryTriggerStockPrice,
  assumedDaysToEntry, assumedDaysToStop,
  onLossAtStop,
}) => {
  const d = parseFloat(delta)
  const g = parseFloat(gamma)
  const n = parseInt(contracts)
  const S = parseFloat(currentStock)

  // Effective entry premium (what you actually pay)
  const P_entry = parseFloat(entryPremium) || parseFloat(premium)
  // Effective quoted premium (for sigma solve)
  const P_quoted = parseFloat(quotedPremium) || parseFloat(premium)

  const hasBase = ![d, g, n, S].some(isNaN) && n > 0 && P_entry > 0
  const hasTarget = targetStock !== '' && targetStock !== undefined && targetStock !== null && !isNaN(parseFloat(targetStock))
  const hasStop = stopStock !== '' && stopStock !== undefined && stopStock !== null && !isNaN(parseFloat(stopStock))

  const T_tgt = hasTarget ? parseFloat(targetStock) : null
  const T_sl = hasStop ? parseFloat(stopStock) : null

  // --- Black-Scholes path ---
  const K = parseFloat(strike)
  const dte = parseFloat(daysToExpiry)
  const dEntry = parseFloat(assumedDaysToEntry) || 0
  const dStop = parseFloat(assumedDaysToStop) || 0
  const daysToExit = dEntry + dStop

  let sigma = null
  const canTryBs = !isNaN(K) && K > 0 && !isNaN(dte) && dte > 0 && S > 0 && P_quoted > 0
  if (canTryBs) {
    sigma = solveIV({ S, K, T: dte / 365, premium: P_quoted, optionType: optionType || 'call' })
  }
  const canUseBs = sigma !== null && sigma > 0

  // Compute P&L at a given underlying stock price
  const computePnL = (targetS) => {
    if (canUseBs) {
      const futureVal = optionValueAt({ S: targetS, daysElapsed: daysToExit, sigma, K, daysToExpiry: dte, optionType: optionType || 'call' })
      const raw = (futureVal - P_entry) * n * 100
      return Math.max(raw, -P_entry * n * 100) // can't lose more than paid
    }
    // Delta-gamma fallback
    return calcOptionLeg(P_entry, d, g, targetS, S, n).totalDollar
  }

  const profitAtTarget = (hasBase && T_tgt !== null) ? computePnL(T_tgt) : null
  const lossAtStop = (hasBase && T_sl !== null) ? computePnL(T_sl) : null
  const absLossAtStop = lossAtStop !== null ? Math.abs(lossAtStop) : null
  const roundedAbsLossAtStop = absLossAtStop !== null && !isNaN(absLossAtStop) ? Math.round(absLossAtStop * 100) / 100 : null

  useEffect(() => {
    if (onLossAtStop) onLossAtStop(roundedAbsLossAtStop)
  }, [roundedAbsLossAtStop, onLossAtStop])

  if (!hasBase || (!hasTarget && !hasStop)) return null

  // Guard: timeline must not exceed expiry
  if (canUseBs && daysToExit >= dte) {
    return (
      <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 mb-4">
        <p className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">P&L Decision</p>
        <div className="p-3 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-400 text-xs">
          Assumed timeline ({daysToExit} days) runs past expiry ({dte} days). Shorten days to entry / stop or check the expiry date.
        </div>
      </div>
    )
  }

  // Predicted per-contract option price at the stop-loss stock price
  let stopOptPrice = null
  if (T_sl !== null) {
    if (canUseBs) {
      stopOptPrice = optionValueAt({
        S: T_sl, daysElapsed: daysToExit, sigma, K, daysToExpiry: dte, optionType: optionType || 'call'
      })
    } else {
      const leg = calcOptionLeg(P_entry, d, g, T_sl, S, n)
      stopOptPrice = leg.estPrice
    }
    if (stopOptPrice != null) stopOptPrice = Math.max(0, stopOptPrice)
  }
  const stopOptLo = stopOptPrice != null ? stopOptPrice * (1 - STOP_PRICE_BAND) : null
  const stopOptHi = stopOptPrice != null ? stopOptPrice * (1 + STOP_PRICE_BAND) : null

  const rr = (profitAtTarget !== null && lossAtStop !== null && lossAtStop !== 0)
    ? Math.abs(profitAtTarget / lossAtStop)
    : null

  const acct = parseFloat(accountSize)
  const maxLoss = acct > 0 ? acct * 0.05 : null
  const breaches5pct = maxLoss !== null && absLossAtStop !== null && absLossAtStop > maxLoss

  // Breakeven verdict
  const BE = breakevenStock !== '' && breakevenStock !== undefined && breakevenStock !== null ? parseFloat(breakevenStock) : null
  const beExpiry = BE !== null && !isNaN(BE) ? BE : null
  const beNow = (canUseBs && T_tgt !== null)
    ? breakEvenStockAt({
        S, K, daysToExpiry: dte, daysElapsed: daysToExit, sigma,
        optionType: optionType || 'call', entryPremium: P_entry
      })
    : null

  let beVerdict = null
  if (T_tgt !== null && S > 0) {
    const moveToTarget = Math.abs(T_tgt - S)
    if (beNow !== null) {
      const moveToBE_now = Math.abs(beNow - S)
      const moveNowPct = (moveToBE_now / S) * 100
      const shareNow = moveToTarget > 0 ? moveToBE_now / moveToTarget : null
      const targetClearsBE_now = (optionType || 'call') === 'call' ? T_tgt > beNow : T_tgt < beNow
      const expiryTail = beExpiry !== null ? ` (Hold to expiry: $${beExpiry.toFixed(2)}.)` : ''
      const gapLabel = `Profit above $${beNow.toFixed(2)} on a ${daysToExit}-day hold — a ${moveNowPct.toFixed(2)}% move.${expiryTail}`

      if (!targetClearsBE_now) {
        beVerdict = { color: 'red', text: "Target is below the profit threshold for this holding period — this contract can't profit on your plan.", gap: gapLabel }
      } else if (shareNow !== null && shareNow > BREAKEVEN_THIN_EDGE_THRESHOLD) {
        beVerdict = { color: 'amber', text: `Breakeven eats ${(shareNow * 100).toFixed(0)}% of your move to target — thin edge.`, gap: gapLabel }
      } else {
        const sharePct = shareNow !== null ? `${(shareNow * 100).toFixed(0)}%` : '—'
        beVerdict = { color: 'green', text: `Breakeven is only ${sharePct} of the move — most of the target move is profit.`, gap: gapLabel }
      }
    } else if (beExpiry !== null) {
      const moveToBreakeven = Math.abs(beExpiry - S)
      const breakevenGapPct = (moveToBreakeven / S) * 100
      const breakevenShare = moveToTarget > 0 ? moveToBreakeven / moveToTarget : null
      const targetClearsBE = (optionType || 'call') === 'call' ? T_tgt > beExpiry : T_tgt < beExpiry
      const gapLabel = `Breakeven $${beExpiry.toFixed(2)} at expiry — a ${breakevenGapPct.toFixed(1)}% move from here`

      if (!targetClearsBE) {
        beVerdict = { color: 'red', text: "Target never reaches breakeven at expiry — this contract can't profit even if your target hits.", gap: gapLabel }
      } else if (breakevenShare !== null && breakevenShare > BREAKEVEN_THIN_EDGE_THRESHOLD) {
        beVerdict = { color: 'amber', text: `Breakeven at expiry eats ${(breakevenShare * 100).toFixed(0)}% of your move to target — thin edge.`, gap: gapLabel }
      } else {
        const sharePct = breakevenShare !== null ? `${(breakevenShare * 100).toFixed(0)}%` : '—'
        beVerdict = { color: 'green', text: `Breakeven at expiry is only ${sharePct} of the move — most of the target move is profit.`, gap: gapLabel }
      }
    }
  }

  // Profit-threshold-by-holding-period rows
  let beCurve = null
  if (canUseBs) {
    const holds = [0, 3, 5, 10, 20].filter(h => h < dte)
    const tail = Math.max(0, Math.floor(dte) - 1)
    if (tail > 0 && !holds.includes(tail)) holds.push(tail)
    const rows = holds.map(h => {
      const be = breakEvenStockAt({
        S, K, daysToExpiry: dte, daysElapsed: h, sigma,
        optionType: optionType || 'call', entryPremium: P_entry
      })
      const movePct = be !== null ? ((be - S) / S) * 100 : null
      return { days: h, be, movePct }
    }).filter(r => r.be !== null)
    if (rows.length > 0) beCurve = rows
  }

  const isCall = (optionType || 'call') === 'call'
  const deltaSignWrong = !isNaN(d) && ((isCall && d < 0) || (!isCall && d > 0))
  const isBuyStop = entryOrderType === 'buy_stop'

  return (
    <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 mb-4">
      <p className="text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-3">P&L Decision</p>

      {deltaSignWrong && (
        <div className="mb-3 p-3 rounded-lg bg-red-900/20 border border-red-700/40 text-red-400 text-xs">
          ⚠ Delta sign looks wrong for a {isCall ? 'call' : 'put'} — {isCall ? 'calls have positive' : 'puts have negative'} delta. Results below will be inverted.
        </div>
      )}

      {isBuyStop && P_entry > 0 && parseFloat(quotedPremium) > 0 && (
        <div className="mb-3 p-2 rounded-lg bg-zinc-900 border border-zinc-700 text-xs text-slate-400">
          Forecast entry: <span className="text-white font-mono">${P_entry.toFixed(2)}</span>
          {entryTriggerStockPrice && <> at trigger <span className="text-white font-mono">${parseFloat(entryTriggerStockPrice).toFixed(2)}</span></>}
          {' '}vs <span className="font-mono">${parseFloat(quotedPremium).toFixed(2)}</span> quoted today
          {canUseBs && <span className="ml-1 text-zinc-600">(+2% ask buffer; actual fill likely cheaper on a rally)</span>}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 mb-3">
        {profitAtTarget !== null && (
          <div className="p-3 rounded-lg border border-emerald-500/30 bg-zinc-900/50">
            <p className="text-xs text-slate-400 mb-1">Profit at target</p>
            <p className={`text-lg font-bold font-mono ${profitAtTarget >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
              {profitAtTarget >= 0 ? '+' : '-'}${Math.abs(profitAtTarget).toFixed(2)}
            </p>
          </div>
        )}
        {absLossAtStop !== null && (
          <div className="p-3 rounded-lg border border-red-500/30 bg-zinc-900/50">
            <p className="text-xs text-slate-400 mb-1">Loss at stop</p>
            <p className="text-lg font-bold font-mono text-red-400">
              -${absLossAtStop.toFixed(2)}
            </p>
            {stopOptPrice != null && (
              <div className="mt-1 text-xs text-slate-400">
                Predicted option price at stop: <span className="text-slate-200 font-mono">${stopOptPrice.toFixed(2)}</span>
                <span className="text-slate-500"> (±{(STOP_PRICE_BAND * 100).toFixed(0)}%: ${stopOptLo.toFixed(2)}–${stopOptHi.toFixed(2)})</span>
                <span className="text-slate-600"> /contract, {daysToExit}-day hold</span>
              </div>
            )}
          </div>
        )}
      </div>

      {rr !== null && (
        <div className={`p-2 rounded text-center text-xs font-semibold border mb-3 ${rr >= 3 ? 'border-emerald-600/50 text-emerald-400' : 'border-amber-600/50 text-amber-400'}`}>
          R:R {rr.toFixed(2)}:1{rr < 3 ? ' — below 3:1 minimum' : ''}
        </div>
      )}

      {absLossAtStop !== null && maxLoss !== null && (
        breaches5pct ? (
          <div className="p-3 rounded-lg bg-red-900/20 border border-red-700/40 text-red-400 text-xs mb-3">
            ⚠ Loss at stop is ${absLossAtStop.toFixed(2)} — over your 5% limit (${maxLoss.toFixed(2)} on a ${acct.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} account)
          </div>
        ) : (
          <p className="text-xs text-slate-600 mb-3">Within 5% risk limit (${maxLoss.toFixed(2)} max)</p>
        )
      )}

      {beVerdict && (
        <div className={`p-3 rounded-lg text-xs border mb-3 ${
          beVerdict.color === 'red' ? 'bg-red-900/20 border-red-700/40 text-red-400' :
          beVerdict.color === 'amber' ? 'bg-amber-900/20 border-amber-700/40 text-amber-400' :
          'bg-emerald-900/20 border-emerald-700/40 text-emerald-400'
        }`}>
          <p className="font-medium mb-0.5">{beVerdict.gap}</p>
          <p>{beVerdict.text}</p>
        </div>
      )}

      {beCurve && (
        <details className="mb-3 rounded-lg border border-zinc-800 bg-zinc-900/40">
          <summary className="cursor-pointer select-none px-3 py-2 text-xs text-slate-300">
            Profit threshold by holding period
          </summary>
          <div className="px-3 pb-3">
            <table className="w-full text-xs font-mono">
              <thead>
                <tr className="text-slate-500">
                  <th className="text-left font-normal py-1">Hold</th>
                  <th className="text-right font-normal py-1">Profit above</th>
                  <th className="text-right font-normal py-1">Move</th>
                </tr>
              </thead>
              <tbody>
                {beCurve.map(r => (
                  <tr key={r.days} className="text-slate-300 border-t border-zinc-800/60">
                    <td className="py-1">{r.days}d</td>
                    <td className="py-1 text-right">${r.be.toFixed(2)}</td>
                    <td className={`py-1 text-right ${r.movePct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                      {r.movePct >= 0 ? '+' : ''}{r.movePct.toFixed(2)}%
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-[10px] text-zinc-600 mt-2">
              Assumes IV unchanged. A vol crush (e.g. post-earnings) can produce a loss even on a favourable move.
            </p>
          </div>
        </details>
      )}

      <p className="text-xs text-zinc-700">
        {canUseBs ? 'Black-Scholes pricing — IV held constant; does not model vol smile or skew.' : 'Delta-gamma approx. only — does not account for IV changes.'}
        {isBuyStop && ' Entry cost is forecast, not quoted.'}
      </p>
    </div>
  )
}

const OptionsAnalyzerTab = ({ isInline = false }) => {
  const [stockPrice, setStockPrice] = useState('')
  const [premium, setPremium] = useState('')
  const [contracts, setContracts] = useState('1')
  const [daysToHold, setDaysToHold] = useState('1')
  const [delta, setDelta] = useState('')
  const [gamma, setGamma] = useState('')
  const [theta, setTheta] = useState('')
  const [vega, setVega] = useState('')
  const [expiry, setExpiry] = useState('')
  const [stopPrice, setStopPrice] = useState('')
  const [tpPrice, setTpPrice] = useState('')
  const [targetStockPrice, setTargetStockPrice] = useState('')
  const [maxRisk, setMaxRisk] = useState('300')
  const [expectedMove, setExpectedMove] = useState('')
  const [ivChange, setIvChange] = useState('0')
  const [openTrades, setOpenTrades] = useState([])
  const [selectedImport, setSelectedImport] = useState('')
  const [pasteState, setPasteState] = useState('idle')
  const [pasteWarnings, setPasteWarnings] = useState([])

  const extractFromImage = async (file) => {
    if (!file || !file.type.startsWith('image/')) return
    setPasteState('loading')
    const reader = new FileReader()
    reader.onload = async ev => {
      const [header, base64] = ev.target.result.split(',')
      const mediaType = header.match(/data:(.*);/)?.[1] || 'image/png'
      try {
        const res = await authedFetch('/api/extract-greeks', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ imageBase64: base64, mediaType })
        })
        const data = await res.json()
        if (data.error) throw new Error(data.error)
        if (data.stockPrice != null) setStockPrice(String(data.stockPrice))
        if (data.premium != null) setPremium(String(data.premium))
        if (data.delta != null) setDelta(String(data.delta))
        if (data.gamma != null) setGamma(String(data.gamma))
        if (data.theta != null) setTheta(String(data.theta))
        if (data.vega != null) setVega(String(data.vega))
        setPasteWarnings(data.warnings?.length ? data.warnings : [])
        setPasteState('success')
        setTimeout(() => setPasteState('idle'), 4000)
      } catch {
        setPasteState('error')
        setTimeout(() => setPasteState('idle'), 4000)
      }
    }
    reader.readAsDataURL(file)
  }

  useEffect(() => {
    const handlePaste = async e => {
      const imageItem = Array.from(e.clipboardData?.items || []).find(i => i.type.startsWith('image/'))
      if (imageItem) extractFromImage(imageItem.getAsFile())
    }
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [])

  useEffect(() => {
    supabase.from('options_trades')
      .select('id, ticker, premium, contracts, delta, gamma, theta, vega, entry_stock_price, sl_stock_price, tp_stock_price, expiry_date')
      .eq('status', 'open')
      .order('entry_date', { ascending: false })
      .then(({ data }) => { if (data) setOpenTrades(data) })
  }, [])

  const handleImport = (id) => {
    setSelectedImport(id)
    const t = openTrades.find(o => String(o.id) === id)
    if (!t) return
    if (t.entry_stock_price != null) setStockPrice(String(t.entry_stock_price))
    if (t.premium != null) setPremium(String(t.premium))
    if (t.delta != null) setDelta(String(t.delta))
    if (t.gamma != null) setGamma(String(t.gamma))
    if (t.theta != null) setTheta(String(t.theta))
    if (t.vega != null) setVega(String(t.vega))
    if (t.contracts != null) setContracts(String(t.contracts))
    if (t.expiry_date) setExpiry(t.expiry_date.split('T')[0])
    if (t.sl_stock_price != null) setStopPrice(String(t.sl_stock_price))
    if (t.tp_stock_price != null) setTpPrice(String(t.tp_stock_price))
  }

  const handleReset = () => {
    setStockPrice(''); setPremium(''); setContracts('1'); setDaysToHold('1')
    setDelta(''); setGamma(''); setTheta(''); setVega('')
    setExpiry(''); setStopPrice(''); setTpPrice('')
    setTargetStockPrice(''); setMaxRisk('300'); setExpectedMove(''); setIvChange('0')
    setPasteState('idle'); setSelectedImport('')
  }

  const S = parseFloat(stockPrice)
  const P = parseFloat(premium)
  const d = parseFloat(delta)
  const g = parseFloat(gamma)
  const th = parseFloat(theta)
  const v = parseFloat(vega)
  const n = parseInt(contracts) || 1
  const holdDays = parseInt(daysToHold) || 1
  const canBase = [S, P, d, g].every(x => !isNaN(x)) && n > 0

  const daysToExpiry = expiry ? Math.ceil((new Date(expiry) - new Date()) / 86400000) : null

  const R = parseFloat(maxRisk)
  const canReverse = canBase && !isNaN(R) && R > 0
  const ivChg = parseFloat(ivChange) || 0

  const thetaCostDollar = !isNaN(th) ? th * holdDays * 100 * n : 0
  const ivImpactDollar  = !isNaN(v)  ? v  * ivChg    * 100 * n : 0
  const timeDragDollar  = thetaCostDollar + ivImpactDollar

  const slVal = parseFloat(stopPrice)
  const tpVal = parseFloat(tpPrice)
  const legIn = target => ({ premium: P, delta: d, gamma: g, theta: th, vega: v, spot: S, target, contracts: n, holdDays, ivChange: ivChg })
  const slResult = canBase && !isNaN(slVal) ? estimateLeg(legIn(slVal)) : null
  const tpResult = canBase && !isNaN(tpVal) ? estimateLeg(legIn(tpVal)) : null
  const allInSL = slResult ? slResult.allInDollar : null
  const allInTP = tpResult ? tpResult.allInDollar : null
  const rr = riskReward(allInSL, allInTP)

  const T = parseFloat(targetStockPrice)
  const canBuyStop = canBase && !isNaN(T) && P > 0
  const buystopResult = canBuyStop ? estimateLeg(legIn(T)) : null
  const isUpside = canBuyStop && T > S
  const atMarket = canBuyStop && T === S
  const worthless = buystopResult && buystopResult.estPrice <= 0

  const adjustedPriceBudget = canReverse ? R + timeDragDollar : 0
  const timeDragExceedsRisk = canReverse && timeDragDollar <= -R
  const thetaPct = canReverse ? Math.abs(thetaCostDollar) / R * 100 : 0
  const ivPct    = canReverse ? Math.abs(ivImpactDollar)  / R * 100 : 0
  const pricePct = canReverse && !timeDragExceedsRisk ? adjustedPriceBudget / R * 100 : 0

  let stopLevel = null
  let stopPremiumCapped = false
  if (canReverse && !timeDragExceedsRisk && adjustedPriceBudget > 0) {
    const solved = solveStopLevel({ premium: P, delta: d, gamma: g, spot: S, contracts: n, budgetDollar: adjustedPriceBudget })
    if (solved?.premiumCapped) stopPremiumCapped = true
    else if (solved) stopLevel = solved
  }

  const timeDragPerShare = (!isNaN(th) ? th * holdDays : 0) + (!isNaN(v) ? v * ivChg : 0)
  let breakevenMove = null
  if (canReverse && timeDragPerShare !== 0) {
    if (Math.abs(g) < 1e-10) {
      breakevenMove = d !== 0 ? -timeDragPerShare / d : null
    } else {
      const disc = d * d - 2 * g * timeDragPerShare
      if (disc >= 0) {
        breakevenMove = d > 0
          ? (-d + Math.sqrt(disc)) / g
          : (-d - Math.sqrt(disc)) / g
      }
    }
  }

  const dS = parseFloat(expectedMove)
  const canForward = canReverse && !isNaN(dS)
  let fwd = null
  if (canForward) {
    const calc = estimateLeg(legIn(S + dS))
    const fwdAllIn = calc.allInDollar
    fwd = { ...calc, pnlPerContract: calc.dOption * 100, fwdAllIn, breached: Math.abs(fwdAllIn) >= R }
  }

  const thetaDailyDollar = !isNaN(th) ? th * 100 * n : null
  const vegaPerPctDollar = !isNaN(v) ? v * 100 * n : null

  const fmtDollar = (val, sign = true) => {
    const abs = Math.abs(val).toFixed(2)
    if (!sign) return `$${abs}`
    return val >= 0 ? `+$${abs}` : `-$${abs}`
  }
  const formatDollar = val => `${val >= 0 ? '+' : ''}$${Math.abs(val).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${val < 0 ? ' loss' : ' gain'}`
  const formatPct = val => val !== null ? `${val >= 0 ? '+' : ''}${val.toFixed(1)}%` : 'N/A'

  const presetBtn = (pct, setter, currentVal) => {
    const computed = !isNaN(S) ? parseFloat((S * (1 + pct / 100)).toFixed(2)) : null
    const isActive = computed !== null && currentVal === String(computed)
    return (
      <button
        key={pct}
        disabled={isNaN(S)}
        onClick={() => computed !== null && setter(String(computed))}
        className={`px-2 py-0.5 text-xs rounded border transition-colors ${isNaN(S) ? 'opacity-30 cursor-not-allowed border-zinc-800 text-slate-500' : isActive ? 'border-white bg-white/10 text-white' : 'border-zinc-800 text-slate-400 hover:border-slate-500 hover:text-slate-200'}`}
      >
        {pct > 0 ? `+${pct}%` : `${pct}%`}
      </button>
    )
  }

  return (
    <div>
      {!isInline && (
        <div className="flex items-center justify-between mb-4">
          <p className="text-slate-500 text-sm">Enter details or paste a broker screenshot to auto-fill.</p>
          <button onClick={handleReset} className="text-sm text-slate-500 hover:text-slate-300 transition-colors">Reset</button>
        </div>
      )}

      {openTrades.length > 0 && (
        <div className="mb-4">
          <label className="block text-xs text-slate-400 mb-1">Import from open trade (optional)</label>
          <select value={selectedImport} onChange={e => handleImport(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-zinc-500">
            <option value="">— select a trade —</option>
            {openTrades.map(t => (
              <option key={t.id} value={String(t.id)}>
                {t.ticker} — {t.contracts}× @ ${t.premium}{t.delta != null ? ` (Δ ${t.delta})` : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      <div
        onDrop={e => { e.preventDefault(); extractFromImage(e.dataTransfer?.files?.[0]) }}
        onDragOver={e => e.preventDefault()}
        className={`mb-5 rounded-lg border-2 border-dashed px-4 py-3 text-center text-sm transition-colors cursor-default ${
          pasteState === 'loading' ? 'border-zinc-700 bg-zinc-900/30 text-slate-400' :
          pasteState === 'success' ? 'border-emerald-700/50 bg-emerald-900/10 text-emerald-400' :
          pasteState === 'error' ? 'border-red-700/50 bg-red-900/10 text-red-400' :
          'border-zinc-900 text-slate-500 hover:border-zinc-800 hover:text-slate-500'
        }`}
      >
        {pasteState === 'loading' && 'Extracting Greeks from screenshot...'}
        {pasteState === 'success' && '✓ Auto-filled — review values and adjust if needed'}
        {pasteState === 'error' && 'Could not extract — please fill in fields manually'}
        {pasteState === 'idle' && 'Paste broker screenshot (Ctrl+V / ⌘V) or drag & drop to auto-fill Greeks'}
      </div>
      {pasteWarnings.length > 0 && (
        <div className="mb-4 px-3 py-2 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-300 text-xs">
          Check {pasteWarnings.join(', ')} — auto-read may be uncertain for these fields
        </div>
      )}

      {/* ── SECTION 1: INPUTS ─────────────────────────────────────────── */}
      <div className="space-y-4 mb-6">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Current Stock Price ($)</label>
            <input type="number" step="0.01" value={stockPrice} onChange={e => setStockPrice(e.target.value)}
              placeholder="e.g. 450.00"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Current Option Premium ($)</label>
            <input type="number" step="0.01" value={premium} onChange={e => setPremium(e.target.value)}
              placeholder="e.g. 3.50"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Delta (Δ)</label>
            <input type="number" step="0.001" value={delta} onChange={e => setDelta(e.target.value)}
              placeholder="e.g. 0.45 or -0.45"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Gamma (Γ)</label>
            <input type="number" step="0.001" value={gamma} onChange={e => setGamma(e.target.value)}
              placeholder="e.g. 0.05"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Theta (Θ) <span className="text-slate-500">optional</span></label>
            <input type="number" step="0.001" value={theta} onChange={e => setTheta(e.target.value)}
              placeholder="e.g. -0.08"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Vega (V) <span className="text-slate-500">optional</span></label>
            <input type="number" step="0.001" value={vega} onChange={e => setVega(e.target.value)}
              placeholder="e.g. 0.12"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Contracts</label>
            <input type="number" step="1" min="1" value={contracts} onChange={e => setContracts(e.target.value)}
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Days to Hold</label>
            <input type="number" step="1" min="1" value={daysToHold} onChange={e => setDaysToHold(e.target.value)}
              placeholder="e.g. 3"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
            <div className="flex gap-1 mt-1.5">
              {[['1D', '1'], ['3D', '3']].map(([label, val]) => (
                <button key={label} onClick={() => setDaysToHold(val)}
                  className={`px-2 py-0.5 text-xs rounded border transition-colors ${daysToHold === val ? 'border-white bg-white/10 text-white' : 'border-zinc-800 text-slate-400 hover:border-slate-500 hover:text-slate-200'}`}>
                  {label}
                </button>
              ))}
              <button
                disabled={daysToExpiry === null}
                onClick={() => daysToExpiry !== null && setDaysToHold(String(daysToExpiry))}
                className={`px-2 py-0.5 text-xs rounded border transition-colors ${daysToExpiry === null ? 'opacity-30 cursor-not-allowed border-zinc-800 text-slate-500' : daysToHold === String(daysToExpiry) ? 'border-white bg-white/10 text-white' : 'border-zinc-800 text-slate-400 hover:border-slate-500 hover:text-slate-200'}`}>
                To Exp
              </button>
            </div>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Expiry Date <span className="text-slate-500">optional</span></label>
            <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)}
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none" />
            {daysToExpiry !== null && (
              <p className="text-xs mt-1.5 text-slate-400">
                <span className={`font-semibold ${daysToExpiry <= 7 ? 'text-red-400' : daysToExpiry <= 21 ? 'text-amber-400' : 'text-slate-300'}`}>{daysToExpiry} DTE</span>
                {' — set "Days to Hold" or use '}
                <button onClick={() => setDaysToHold(String(daysToExpiry))} className="underline hover:text-white transition-colors">To Exp</button>
              </p>
            )}
          </div>
        </div>
      </div>

      {/* ── SECTION 2: THETA DECAY ────────────────────────────────────── */}
      {!isInline && !isNaN(th) && (
        <div className="bg-zinc-950 border border-amber-500/30 rounded-lg p-4 mb-6">
          <h2 className="text-sm font-bold text-amber-400 uppercase tracking-wide mb-3">Theta Decay</h2>
          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col items-center bg-zinc-900/50 rounded-lg p-3">
              <span className="text-xs text-slate-400 mb-1">Daily (Θ × N × 100)</span>
              <span className="font-bold text-amber-400">{(th * n * 100) >= 0 ? '+' : ''}${(th * n * 100).toFixed(2)}</span>
            </div>
            <div className="flex flex-col items-center bg-zinc-900/50 rounded-lg p-3">
              <span className="text-xs text-slate-400 mb-1">Days to Hold</span>
              <span className="font-bold text-white">{holdDays}</span>
            </div>
            <div className="flex flex-col items-center bg-zinc-900/50 rounded-lg p-3">
              <span className="text-xs text-slate-400 mb-1">Total Decay</span>
              <span className="font-bold text-red-400">{(th * holdDays * n * 100) >= 0 ? '+' : ''}${(th * holdDays * n * 100).toFixed(2)}</span>
            </div>
          </div>
        </div>
      )}

      {/* ── SECTION 3: RISK STOP ──────────────────────────────────────── */}
      <div className="mb-6">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">Risk Stop</p>
        <p className="text-slate-500 text-xs mb-4">Find the underlying price where your max dollar risk is breached, back-calculated from your Greeks.</p>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Max Dollar Risk ($)</label>
            <input type="number" step="1" min="1" value={maxRisk} onChange={e => setMaxRisk(e.target.value)}
              placeholder="e.g. 300"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Expected Move ($) <span className="text-slate-500">optional</span></label>
            <input type="number" step="0.01" value={expectedMove} onChange={e => setExpectedMove(e.target.value)}
              placeholder="e.g. -5.00"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4 mb-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Expected IV Change (pts) <span className="text-slate-500">optional</span></label>
            <input type="number" step="0.1" value={ivChange} onChange={e => setIvChange(e.target.value)}
              placeholder="e.g. -5 for crush"
              className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        {timeDragExceedsRisk && (
          <div className="p-4 bg-amber-900/20 border border-amber-800/50 rounded-xl text-amber-400 text-sm mb-4">
            Time decay alone exceeds your risk budget over this holding period — no stop level available.
          </div>
        )}
        {canReverse && !timeDragExceedsRisk && stopLevel && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4 mb-3 space-y-2">
            <p className="text-xs text-slate-500 uppercase tracking-wider mb-2">Risk Budget</p>
            <div className="flex justify-between items-center">
              <span className="text-sm text-slate-400">Price move budget</span>
              <span className="text-sm font-semibold font-mono text-slate-200">
                ${adjustedPriceBudget.toFixed(2)} <span className="text-xs text-slate-500">({pricePct.toFixed(0)}%)</span>
              </span>
            </div>
            {thetaCostDollar !== 0 && (
              <div className="flex justify-between items-center">
                <span className={`text-sm ${thetaPct > 50 ? 'text-red-400' : thetaPct > 30 ? 'text-amber-400' : 'text-slate-400'}`}>
                  Theta cost ({holdDays}d)
                </span>
                <span className={`text-sm font-semibold font-mono ${thetaPct > 50 ? 'text-red-400' : thetaPct > 30 ? 'text-amber-400' : 'text-slate-400'}`}>
                  {fmtDollar(thetaCostDollar)} <span className="text-xs text-slate-500">({thetaPct.toFixed(0)}%)</span>
                </span>
              </div>
            )}
            {ivImpactDollar !== 0 && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-slate-400">IV impact ({ivChg > 0 ? '+' : ''}{ivChg} pts)</span>
                <span className={`text-sm font-semibold font-mono ${ivImpactDollar >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {fmtDollar(ivImpactDollar)} <span className="text-xs text-slate-500">({ivPct.toFixed(0)}%)</span>
                </span>
              </div>
            )}
            <div className="border-t border-zinc-800 pt-2 flex justify-between items-center">
              <span className="text-sm text-slate-400">Total risk budget</span>
              <span className="text-sm font-semibold font-mono text-slate-200">${R.toFixed(2)}</span>
            </div>
          </div>
        )}
        {stopPremiumCapped && (
          <div className="mb-4 p-3 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-400 text-xs">
            Your max risk is at least the whole premium (${(P * n * 100).toFixed(2)}), so no stop is needed to protect it: the most you can lose is the premium.
          </div>
        )}
        {stopLevel && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 mb-3">
            <p className="text-xs text-slate-500 uppercase tracking-wider mb-3">Stop Loss Level</p>
            <div className="flex items-end justify-between mb-2">
              <div>
                <p className="text-xs text-slate-500 mb-0.5">Underlying stop price</p>
                <p className={`text-3xl font-bold ${stopLevel.isCall ? 'text-red-400' : 'text-amber-400'}`}>
                  ${stopLevel.stopStockPrice.toFixed(2)}
                </p>
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-500 mb-0.5">Adverse move</p>
                <p className="text-lg font-semibold text-slate-300">{fmtDollar(stopLevel.dS)}</p>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              {stopLevel.isCall
                ? `Exit if the stock falls to ~$${stopLevel.stopStockPrice.toFixed(2)} — calls lose value on drops ↓`
                : `Exit if the stock rises to ~$${stopLevel.stopStockPrice.toFixed(2)} — puts lose value on rises ↑`}
            </p>
          </div>
        )}
        {breakevenMove !== null && (
          <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-4">
            <p className="text-xs text-slate-500 uppercase tracking-wider mb-2">Breakeven Move</p>
            <p className="text-sm text-slate-300">
              Underlying must move{' '}
              <span className="font-semibold text-white">
                {breakevenMove >= 0 ? '+' : ''}${Math.abs(breakevenMove).toFixed(2)}
              </span>{' '}
              in your favor just to break even after {holdDays} day{holdDays !== 1 ? 's' : ''} of holding.
            </p>
          </div>
        )}
      </div>

      {/* ── SECTION 4: BUY STOP ───────────────────────────────────────── */}
      <div className="mb-6">
        <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1">Buy Stop</p>
        <p className="text-slate-500 text-xs mb-4">Enter when the stock confirms your direction — use this price as your buy-stop limit order.</p>
        <div className="mb-4">
          <label className="block text-xs text-slate-400 mb-1">Target Stock Price ($)</label>
          <input type="number" step="0.01" value={targetStockPrice} onChange={e => setTargetStockPrice(e.target.value)}
            placeholder="e.g. 455.00"
            className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
        </div>
        {canBuyStop && atMarket && (
          <div className="p-4 bg-zinc-900 border border-zinc-700 rounded-xl text-slate-400 text-sm text-center">
            Target equals current price — enter at market.
          </div>
        )}
        {canBuyStop && !atMarket && worthless && (
          <div className="p-4 bg-red-900/20 border border-red-800/50 rounded-xl text-red-400 text-sm text-center">
            Option likely worthless at that level — target is too far from current price.
          </div>
        )}
        {canBuyStop && !atMarket && !worthless && buystopResult && (
          <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-5">
            <div className="flex items-center justify-between mb-3">
              <p className="text-xs text-slate-500 uppercase tracking-wider font-medium">Buy Stop Order Price</p>
              <span className={`text-xs font-medium px-2 py-1 rounded-full border ${isUpside ? 'text-emerald-400 border-emerald-700 bg-emerald-900/20' : 'text-amber-400 border-amber-700 bg-amber-900/20'}`}>
                {isUpside ? 'Waiting for upside ↑' : 'Waiting for downside ↓'}
              </span>
            </div>
            <p className="text-4xl font-bold text-white mb-1">${Math.max(0, buystopResult.estPrice).toFixed(2)}</p>
            <p className="text-slate-500 text-xs mb-4">per contract · set as your buy stop limit</p>
            <div className="grid grid-cols-3 gap-3 text-sm border-t border-zinc-800 pt-3">
              <div>
                <p className="text-xs text-slate-500 mb-1">vs entering now</p>
                <p className={`font-semibold text-sm ${buystopResult.dOption >= 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {buystopResult.dOption >= 0 ? '+' : ''}${(buystopResult.dOption * 100).toFixed(2)}/ct
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Total cost ({n} ct)</p>
                <p className="text-white font-semibold text-sm">${(Math.max(0, buystopResult.estPrice) * n * 100).toFixed(2)}</p>
              </div>
              <div>
                <p className="text-xs text-slate-500 mb-1">Premium change</p>
                <p className={`font-semibold text-sm ${(buystopResult.pctChange ?? 0) >= 0 ? 'text-amber-400' : 'text-emerald-400'}`}>
                  {buystopResult.pctChange != null ? `${buystopResult.pctChange >= 0 ? '+' : ''}${buystopResult.pctChange.toFixed(1)}%` : '—'}
                </p>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── SECTION 5: SL / TP ────────────────────────────────────────── */}
      {!isInline && (
        <div className="mb-6">
          <p className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-4">Stop Loss / Take Profit</p>
          <div className="grid grid-cols-2 gap-4 mb-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Stop Loss Price ($)</label>
              <input type="number" step="0.01" value={stopPrice} onChange={e => setStopPrice(e.target.value)}
                placeholder="e.g. 445.00"
                className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
              <div className="flex gap-1 mt-1.5 flex-wrap">
                {PRESET_SL.map(pct => presetBtn(pct, setStopPrice, stopPrice))}
              </div>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Take Profit Price ($)</label>
              <input type="number" step="0.01" value={tpPrice} onChange={e => setTpPrice(e.target.value)}
                placeholder="e.g. 458.00"
                className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm focus:border-zinc-600 focus:outline-none placeholder-slate-600" />
              <div className="flex gap-1 mt-1.5 flex-wrap">
                {PRESET_TP.map(pct => presetBtn(pct, setTpPrice, tpPrice))}
              </div>
            </div>
          </div>
          {(slResult || tpResult) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mb-4">
              <LegResultCard title="Stop Loss" tone="sl" targetPrice={slVal} leg={slResult} contracts={n} />
              <LegResultCard title="Take Profit" tone="tp" targetPrice={tpVal} leg={tpResult} contracts={n} />
            </div>
          )}
          {rr !== null && (
            <div className={`rounded-lg p-4 flex items-center justify-between border ${rr >= 1.5 ? 'bg-emerald-900/20 border-emerald-600' : 'bg-amber-900/20 border-amber-600'}`}>
              <div>
                <p className="text-xs uppercase tracking-widest text-slate-400">Risk / Reward (all-in)</p>
                <p className={`text-4xl font-bold ${rr >= 1.5 ? 'text-emerald-400' : 'text-amber-400'}`}>1 : {rr.toFixed(2)}</p>
                {rr < 1.5 && <p className="text-xs text-amber-400 mt-1">Below 1.5:1 minimum — consider adjusting targets.</p>}
              </div>
              <div className="text-right text-sm text-slate-400 space-y-1">
                {allInSL !== null && <p>Risk: <span className="text-red-400 font-semibold">{formatDollar(allInSL)}</span></p>}
                {allInTP !== null && <p>Reward: <span className="text-emerald-400 font-semibold">{formatDollar(allInTP)}</span></p>}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── SECTION 6: GREEK CALLOUTS ─────────────────────────────────── */}
      {(thetaDailyDollar != null || vegaPerPctDollar != null) && (
        <div className="rounded-xl border border-zinc-800 bg-zinc-950 p-5 mb-6">
          <p className="text-xs text-slate-500 uppercase tracking-wider mb-3">Greek Callouts</p>
          <div className="space-y-2">
            {thetaDailyDollar != null && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-slate-400">Theta decay ({holdDays} day{holdDays !== 1 ? 's' : ''})</span>
                <span className={`text-sm font-semibold font-mono ${thetaDailyDollar * holdDays < 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                  {fmtDollar(thetaDailyDollar * holdDays)}
                </span>
              </div>
            )}
            {vegaPerPctDollar != null && (
              <div className="flex justify-between items-center">
                <span className="text-sm text-slate-400">Vega impact (per 1% IV move)</span>
                <span className={`text-sm font-semibold font-mono ${vegaPerPctDollar >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {fmtDollar(vegaPerPctDollar)}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ── SECTION 7: FORWARD P&L ────────────────────────────────────── */}
      {fwd && (
        <div className={`rounded-xl border p-5 ${fwd.breached ? 'border-red-700/50 bg-red-900/10' : 'border-emerald-700/50 bg-emerald-900/10'}`}>
          <div className="flex items-center gap-2 mb-4">
            <span className={`text-lg font-bold tracking-wide ${fwd.breached ? 'text-red-400' : 'text-emerald-400'}`}>
              {fwd.breached ? '✗ STOP LOSS HIT' : '✓ SAFE'}
            </span>
            <span className="text-xs text-slate-500">at expected move of {dS > 0 ? '+' : ''}{dS.toFixed(2)}</span>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <p className="text-xs text-slate-500 mb-1">Est. Option Price</p>
              <p className="text-xl font-bold text-slate-100">${Math.max(0, fwd.estPrice).toFixed(2)}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500 mb-1">P&L / Contract</p>
              <p className={`text-xl font-bold ${fwd.pnlPerContract >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {fmtDollar(fwd.pnlPerContract)}
              </p>
            </div>
            <div>
              <p className="text-xs text-slate-500 mb-1">Total P&L (all-in)</p>
              <p className={`text-xl font-bold ${fwd.fwdAllIn >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {fmtDollar(fwd.fwdAllIn)}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}


const TrailingStopsTab = () => {
  const [openTrades, setOpenTrades] = useState([])
  const [selectedImport, setSelectedImport] = useState('')
  const [form, setForm] = useState({
    ticker: '',
    entryPrice: '',
    entryDate: '',
    premium: '',
    delta: '',
    gamma: '',
    theta: '',
    contracts: '',
  })
  const [stopPrice, setStopPrice] = useState('')
  const [logMsg, setLogMsg] = useState('')

  useEffect(() => {
    supabase
      .from('options_trades')
      .select('id, ticker, premium, contracts, delta, gamma, theta, entry_stock_price, entry_date')
      .eq('status', 'open')
      .order('entry_date', { ascending: false })
      .then(({ data }) => { if (data) setOpenTrades(data) })
  }, [])

  const handleImportTrade = (id) => {
    setSelectedImport(id)
    const t = openTrades.find(o => String(o.id) === id)
    if (!t) return
    setForm({
      ticker: t.ticker || '',
      entryPrice: t.entry_stock_price != null ? String(t.entry_stock_price) : '',
      entryDate: t.entry_date ? t.entry_date.split('T')[0] : '',
      premium: t.premium != null ? String(t.premium) : '',
      contracts: t.contracts != null ? String(t.contracts) : '',
      delta: t.delta != null ? String(t.delta) : '',
      gamma: t.gamma != null ? String(t.gamma) : '',
      theta: t.theta != null ? String(t.theta) : '',
    })
    setStopPrice('')
  }

  const handleReset = () => {
    setForm({ ticker: '', entryPrice: '', entryDate: '', premium: '', delta: '', gamma: '', theta: '', contracts: '' })
    setStopPrice('')
    setSelectedImport('')
    setLogMsg('')
  }

  const handleLogStop = async () => {
    if (!selectedImport || !canCalc) return
    const today = new Date().toISOString().split('T')[0]
    const { error } = await supabase
      .from('options_trades')
      .update({ trailing_stop_price: stopSP, trailing_stop_set_date: today })
      .eq('id', selectedImport)
    setLogMsg(error ? `Error: ${error.message}` : `Trailing stop at $${stopSP.toFixed(2)} logged.`)
    setTimeout(() => setLogMsg(''), 4000)
  }

  const S = parseFloat(form.entryPrice)
  const P = parseFloat(form.premium)
  const d = parseFloat(form.delta)
  const g = parseFloat(form.gamma)
  const th = parseFloat(form.theta)
  const n = parseInt(form.contracts) || 1
  const stopSP = parseFloat(stopPrice)

  const todayObj = new Date()
  todayObj.setHours(0, 0, 0, 0)
  const entryDateObj = form.entryDate ? new Date(form.entryDate) : null
  const daysHeld = entryDateObj ? Math.max(0, Math.round((todayObj - entryDateObj) / 86400000)) : null

  const canCalc = [S, P, d, g].every(x => !isNaN(x)) && n > 0 && !isNaN(stopSP)
  const priceResult = canCalc
    ? estimateLeg({ premium: P, delta: d, gamma: g, theta: th, vega: 0, spot: S, target: stopSP, contracts: n, holdDays: daysHeld ?? 0 })
    : null
  const thetaCostDollar = priceResult ? priceResult.thetaDollar : 0
  const estPriceAllIn = priceResult ? priceResult.allInPrice : null
  const totalDollarAllIn = priceResult ? priceResult.allInDollar : null

  const inputCls = 'w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:border-zinc-600'

  return (
    <div>
      <div className="flex items-center justify-between mb-4">
        <p className="text-slate-500 text-sm">Enter your trade details to see what your option will be worth at a given stop price.</p>
        <button onClick={handleReset} className="text-sm text-slate-500 hover:text-slate-300 transition-colors">Reset</button>
      </div>

      {openTrades.length > 0 && (
        <div className="mb-4">
          <label className="block text-xs text-slate-400 mb-1">Import from open trade</label>
          <select value={selectedImport} onChange={e => handleImportTrade(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-zinc-600">
            <option value="">— select a trade —</option>
            {openTrades.map(t => (
              <option key={t.id} value={String(t.id)}>
                {t.ticker} — {t.contracts}× @ ${t.premium}{t.delta != null ? ` (Δ ${t.delta})` : ''}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className="block text-xs text-slate-400 mb-1">Entry Stock Price ($)</label>
          <input type="number" step="0.01" value={form.entryPrice}
            onChange={e => setForm(f => ({ ...f, entryPrice: e.target.value }))}
            placeholder="e.g. 450.00" className={inputCls} />
          {!form.entryPrice && <p className="text-xs text-amber-500 mt-1">Required — enter your stock entry price</p>}
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Entry Date</label>
          <input type="date" value={form.entryDate}
            onChange={e => setForm(f => ({ ...f, entryDate: e.target.value }))}
            className={inputCls} />
          {!form.entryDate && <p className="text-xs text-slate-500 mt-1">Optional — needed for theta</p>}
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Option Premium ($)</label>
          <input type="number" step="0.01" value={form.premium}
            onChange={e => setForm(f => ({ ...f, premium: e.target.value }))}
            placeholder="e.g. 3.50" className={inputCls} />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Contracts</label>
          <input type="number" step="1" min="1" value={form.contracts}
            onChange={e => setForm(f => ({ ...f, contracts: e.target.value }))}
            placeholder="e.g. 2" className={inputCls} />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Delta (Δ)</label>
          <input type="number" step="0.001" value={form.delta}
            onChange={e => setForm(f => ({ ...f, delta: e.target.value }))}
            placeholder="e.g. 0.45 or -0.45" className={inputCls} />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Gamma (Γ)</label>
          <input type="number" step="0.001" value={form.gamma}
            onChange={e => setForm(f => ({ ...f, gamma: e.target.value }))}
            placeholder="e.g. 0.03" className={inputCls} />
        </div>
        <div className="col-span-2">
          <label className="block text-xs text-slate-400 mb-1">Theta (Θ) <span className="text-slate-500">daily decay</span></label>
          <input type="number" step="0.001" value={form.theta}
            onChange={e => setForm(f => ({ ...f, theta: e.target.value }))}
            placeholder="e.g. -0.05" className={inputCls} />
          {!form.theta && <p className="text-xs text-amber-500 mt-1">Required — enter theta so time decay is included</p>}
        </div>
      </div>

      <div className="mt-5">
        <label className="block text-xs text-slate-400 mb-1">Stop Loss Stock Price ($)</label>
        <input type="number" step="0.01" value={stopPrice}
          onChange={e => setStopPrice(e.target.value)}
          placeholder="Stock price where you want to place your stop"
          className={inputCls} />
      </div>

      {daysHeld !== null && (
        <p className="text-xs text-slate-500 mt-2">
          Held for <span className="text-slate-300 font-semibold">{daysHeld} day{daysHeld !== 1 ? 's' : ''}</span>
          {' '}({form.entryDate} → today)
        </p>
      )}

      {canCalc && estPriceAllIn !== null && (
        <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-5 mt-4">
          <div className="flex items-center justify-between mb-3">
            <p className="text-xs text-slate-500 uppercase tracking-wider font-medium">Option Value at Stop</p>
            <span className="text-xs px-2 py-1 rounded-full border border-zinc-700 text-slate-400">
              stock @ ${parseFloat(stopPrice).toFixed(2)}
            </span>
          </div>
          <p className="text-4xl font-bold text-white mb-1">${estPriceAllIn.toFixed(2)}</p>
          <p className="text-slate-500 text-xs mb-4">per share · includes theta for {daysHeld ?? 0} day(s) held · use as your broker stop limit</p>
          <LegResultCard title="Estimate at stop" tone="stop" targetPrice={stopSP} leg={priceResult} contracts={n} />
        </div>
      )}

      {selectedImport && canCalc && (
        <div className="mt-4">
          <button onClick={handleLogStop}
            className="w-full py-2.5 bg-amber-600 hover:bg-amber-700 text-white rounded font-semibold text-sm transition-colors">
            Log This Stop to Trade
          </button>
          {logMsg && (
            <p className={`text-xs mt-2 text-center ${logMsg.startsWith('Error') ? 'text-red-400' : 'text-emerald-400'}`}>{logMsg}</p>
          )}
        </div>
      )}

      <p className="text-xs text-slate-500 mt-5">Same delta-gamma + theta model as the Options Analyzer and New Trade. IV changes not included.</p>
    </div>
  )
}

const FOREX_PIP_VALUES = {
  'EUR/USD': 10, 'GBP/USD': 10, 'AUD/USD': 10, 'NZD/USD': 10,
  'USD/JPY': 9.30, 'USD/CAD': 7.70, 'USD/CHF': 10.80,
  'GBP/JPY': 9.30, 'EUR/JPY': 9.30, 'EUR/GBP': 10, 'AUD/JPY': 9.30,
}

const ForexLotSizeCalculator = ({ config }) => {
  const [accountBalance, setAccountBalance] = useState(0)
  const [balanceLoading, setBalanceLoading] = useState(true)
  const [riskPercent, setRiskPercent] = useState('0.5')
  const [pair, setPair] = useState('EUR/USD')
  const [stopLossPips, setStopLossPips] = useState('')

  useEffect(() => {
    const load = async () => {
      setBalanceLoading(true)
      try {
        const { data } = await supabase
          .from(config.tables.balance)
          .select('balance')
          .order(config.balanceColumns?.createdAt || 'created_at', { ascending: false })
          .limit(1)
        const balCol = config.balanceColumns?.balance || 'balance'
        setAccountBalance(data?.[0] ? parseFloat(data[0][balCol]) || 0 : config.accountBalance || 10000)
      } catch {
        setAccountBalance(config.accountBalance || 10000)
      }
      setBalanceLoading(false)
    }
    load()
  }, [config.tables.balance, config.accountBalance])

  const pipValue = FOREX_PIP_VALUES[pair] ?? 10
  const riskDollars = accountBalance * (parseFloat(riskPercent) / 100)
  const stopPips = parseFloat(stopLossPips)
  const lotSize = (!isNaN(stopPips) && stopPips > 0 && riskDollars > 0)
    ? Math.round((riskDollars / (stopPips * pipValue)) * 100) / 100
    : null

  return (
    <div>
      <h2 className="text-2xl font-bold mb-2">FX Lot Size Calculator</h2>
      <p className="text-slate-400 mb-6">Calculate the right lot size for your FTMO risk parameters.</p>

      <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg mb-6 flex justify-between items-center">
        <span className="text-slate-400">Account Balance</span>
        {balanceLoading ? (
          <span className="text-slate-400 text-sm">Loading...</span>
        ) : (
          <span className="text-white font-semibold">${accountBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
        )}
      </div>

      <div className="space-y-5">
        <div>
          <label className="block text-sm font-medium mb-2 text-slate-300">Risk %</label>
          <div className="flex gap-2 mb-2">
            {['0.25', '0.5', '1'].map(p => (
              <button key={p} type="button" onClick={() => setRiskPercent(p)}
                className={`px-3 py-1.5 rounded text-sm border transition-colors ${riskPercent === p ? 'bg-white text-black border-white' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>
                {p}%
              </button>
            ))}
          </div>
          <input type="number" step="0.01" min="0.01" max="5" value={riskPercent} onChange={e => setRiskPercent(e.target.value)}
            className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-slate-500 focus:outline-none" />
        </div>

        <div>
          <label className="block text-sm font-medium mb-2 text-slate-300">Currency Pair</label>
          <select value={pair} onChange={e => setPair(e.target.value)}
            className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-3 text-sm text-slate-100 focus:outline-none focus:border-slate-500">
            {Object.keys(FOREX_PIP_VALUES).map(p => <option key={p} value={p}>{p} (${FOREX_PIP_VALUES[p]}/pip)</option>)}
          </select>
        </div>

        <div>
          <label className="block text-sm font-medium mb-2 text-slate-300">Stop Loss (Pips)</label>
          <input type="number" step="0.1" min="0.1" value={stopLossPips} onChange={e => setStopLossPips(e.target.value)}
            placeholder="e.g., 20"
            className="w-full p-3 bg-zinc-900 border border-zinc-700 rounded-lg text-slate-100 focus:border-slate-500 focus:outline-none placeholder-slate-500" />
        </div>
      </div>

      {lotSize !== null && (
        <div className="mt-6 bg-zinc-950 border border-zinc-800 rounded-xl p-6">
          {lotSize < 0.01 ? (
            <p className="text-amber-400 text-sm">Position too small — tighten stop or increase risk %</p>
          ) : (
            <>
              <p className="text-xs text-slate-500 uppercase tracking-wider mb-1">Recommended Lot Size</p>
              <p className="text-5xl font-bold text-white mb-1">{lotSize.toFixed(2)}</p>
              <p className="text-slate-400 text-sm">lots</p>
              <div className="mt-4 flex gap-6 text-sm text-slate-300">
                <span>Risk: <span className="text-emerald-400 font-semibold">${riskDollars.toFixed(2)}</span></span>
                <span>Pip value: <span className="text-slate-100">${pipValue}/lot</span></span>
              </div>
            </>
          )}
        </div>
      )}

      {lotSize === null && stopLossPips && (
        <div className="mt-6 bg-zinc-950 border border-zinc-800 rounded-xl p-6 text-slate-500 text-sm">
          Enter a valid stop loss to see the recommendation.
        </div>
      )}
    </div>
  )
}

const ForexToolsView = ({ config, onBack }) => (
  <div className="min-h-screen bg-black text-slate-100">
    <div className="border-b border-zinc-900 px-6 py-4 flex items-center gap-6">
      <button onClick={onBack} className="text-slate-400 hover:text-slate-200 text-sm transition-colors">← Back</button>
      <h1 className="text-lg font-semibold text-slate-100">Forex Tools</h1>
    </div>
    <div className="max-w-2xl mx-auto px-6 py-6">
      <ForexLotSizeCalculator config={config} />
    </div>
  </div>
)

const StopMarketOrderView = ({ onBack }) => {
  const [ticker, setTicker] = useState('')
  const [optionType, setOptionType] = useState('call')
  const [strike, setStrike] = useState('')
  const [expiry, setExpiry] = useState('')
  const [contracts, setContracts] = useState('1')
  const [quotedPremium, setQuotedPremium] = useState('')
  const [entryPremiumOverride, setEntryPremiumOverride] = useState('')
  const [entryOrderType, setEntryOrderType] = useState('buy_stop')
  const [entryTriggerStockPrice, setEntryTriggerStockPrice] = useState('')
  const [assumedDaysToEntry, setAssumedDaysToEntry] = useState('3')
  const [assumedDaysToStop, setAssumedDaysToStop] = useState('0')
  const [delta, setDelta] = useState('')
  const [gamma, setGamma] = useState('')
  const [theta, setTheta] = useState('')
  const [vega, setVega] = useState('')
  const [impliedVolOverride, setImpliedVolOverride] = useState('')
  const [pasteWarnings, setPasteWarnings] = useState([])
  const [pasteError, setPasteError] = useState('')
  const [pasteDebug, setPasteDebug] = useState(null)
  const [stopOptionPrice, setStopOptionPrice] = useState('')
  const [takeProfitStockPrice, setTakeProfitStockPrice] = useState('')
  const [currentStockPrice, setCurrentStockPrice] = useState('')
  const [stopLossStockPrice, setStopLossStockPrice] = useState('')
  const [breakevenStockPrice, setBreakevenStockPrice] = useState('')
  const [accountSize, setAccountSize] = useState(0)
  const [maxRisk, setMaxRisk] = useState('300')
  const [notes, setNotes] = useState('')
  const [playType, setPlayType] = useState('')
  const [pasteState, setPasteState] = useState('idle')
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    const loadBalance = async () => {
      const { data } = await supabase
        .from('options_balance_history')
        .select('*')
        .eq('account_type', resolveDefaultAccount(MODE_CONFIG.options))
        .order('created_at', { ascending: false })
        .limit(1)
      const bal = data?.[0]?.balance
      if (bal != null) setAccountSize(parseFloat(bal) || 0)
    }
    loadBalance()
  }, [])

  const extractFromImage = async (file) => {
    if (!file) return
    setPasteState('loading')
    try {
      const reader = new FileReader()
      const base64 = await new Promise((res, rej) => {
        reader.onload = () => res(reader.result.split(',')[1])
        reader.onerror = rej
        reader.readAsDataURL(file)
      })
      const resp = await authedFetch('/api/extract-greeks', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: base64, mediaType: file.type || 'image/png' })
      })
      const data = await resp.json()
      console.log('[extract-greeks client] response:', data)
      if (data.error) throw new Error(data.error)
      if (data.strike != null) setStrike(String(data.strike))
      if (data.stockPrice != null) setCurrentStockPrice(String(data.stockPrice))
      if (data.premium != null) setQuotedPremium(String(data.premium))
      if (data.delta != null) setDelta(String(data.delta))
      if (data.gamma != null) setGamma(String(data.gamma))
      if (data.theta != null) setTheta(String(data.theta))
      if (data.vega != null) setVega(String(data.vega))
      if (data.iv != null) setImpliedVolOverride(String(data.iv))
      if (data.optionType) setOptionType(data.optionType)
      setPasteWarnings(data.warnings?.length ? data.warnings : [])
      setPasteDebug(data)
      setPasteError('')
      setPasteState('success')
    } catch (err) {
      setPasteError(err.message || 'Extraction failed')
      setPasteDebug(null)
      setPasteState('error')
    }
  }

  useEffect(() => {
    const handlePaste = async e => {
      const imageItem = Array.from(e.clipboardData?.items || []).find(i => i.type.startsWith('image/'))
      if (imageItem) extractFromImage(imageItem.getAsFile())
    }
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [])

  const handleSubmit = async e => {
    e.preventDefault()
    if (!ticker.trim()) return setMessage('Ticker is required.')
    setSubmitting(true)
    setMessage('')
    const { error } = await supabase.from('stop_market_orders').insert({
      ticker: ticker.trim().toUpperCase(),
      option_type: optionType,
      strike_price: strike ? parseFloat(strike) : null,
      expiry_date: expiry || null,
      contracts: contracts ? parseInt(contracts) : null,
      premium: entryPremiumOverride ? parseFloat(entryPremiumOverride) : null,
      quoted_premium: quotedPremium ? parseFloat(quotedPremium) : null,
      entry_order_type: entryOrderType || 'buy_stop',
      entry_trigger_stock_price: entryTriggerStockPrice ? parseFloat(entryTriggerStockPrice) : null,
      assumed_days_to_entry: assumedDaysToEntry ? parseInt(assumedDaysToEntry) : null,
      delta: delta ? parseFloat(delta) : null,
      gamma: gamma ? parseFloat(gamma) : null,
      theta: theta ? parseFloat(theta) : null,
      vega: vega ? parseFloat(vega) : null,
      stop_option_price: stopOptionPrice ? parseFloat(stopOptionPrice) : null,
      tp_stock_price: takeProfitStockPrice ? parseFloat(takeProfitStockPrice) : null,
      target_underlying_price: entryTriggerStockPrice ? parseFloat(entryTriggerStockPrice) : null,
      current_stock_price: currentStockPrice ? parseFloat(currentStockPrice) : null,
      sl_stock_price: stopLossStockPrice ? parseFloat(stopLossStockPrice) : null,
      breakeven_stock_price: breakevenStockPrice ? parseFloat(breakevenStockPrice) : null,
      max_risk: maxRisk ? parseFloat(maxRisk) : null,
      notes: notes.trim() || null,
      play_type: playType || null,
      status: 'pending',
    })
    if (error) {
      setMessage(`Error: ${error.message}`)
    } else {
      setMessage('Stop market order logged as pending.')
      setTicker(''); setStrike(''); setExpiry(''); setContracts('1')
      setQuotedPremium(''); setEntryPremiumOverride('')
      setDelta(''); setGamma(''); setTheta(''); setVega('')
      setStopOptionPrice(''); setTakeProfitStockPrice(''); setMaxRisk('300'); setNotes('')
      setOptionType('call'); setPlayType(''); setPasteState('idle')
      setEntryOrderType('buy_stop'); setEntryTriggerStockPrice('')
      setAssumedDaysToEntry('3'); setAssumedDaysToStop('0')
      setCurrentStockPrice(''); setStopLossStockPrice(''); setBreakevenStockPrice('')
      setImpliedVolOverride(''); setPasteWarnings([])
    }
    setSubmitting(false)
  }

  return (
    <div>
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors text-sm">← Back to Menu</button>
      <h1 className="text-3xl font-bold mb-1">Log Stop Market Order</h1>
      <p className="text-slate-400 text-sm mb-6">Log an options buy stop order. Mark it as executed once the trade fills, or cancel if the level is never reached.</p>

      {message && (
        <div className={`p-4 rounded-lg mb-6 border ${message.startsWith('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
          {message}
        </div>
      )}

      <div
        onDrop={e => { e.preventDefault(); extractFromImage(e.dataTransfer?.files?.[0]) }}
        onDragOver={e => e.preventDefault()}
        className={`mb-6 rounded-lg border-2 border-dashed px-4 py-4 text-center text-sm transition-colors cursor-default ${
          pasteState === 'loading' ? 'border-zinc-700 bg-zinc-900/50 text-slate-400' :
          pasteState === 'success' ? 'border-emerald-700/50 bg-emerald-900/10 text-emerald-400' :
          pasteState === 'error' ? 'border-red-700/50 bg-red-900/10 text-red-400' :
          'border-zinc-800 text-slate-500 hover:border-slate-500 hover:text-slate-300'
        }`}
      >
        {pasteState === 'loading' && 'Extracting from screenshot...'}
        {pasteState === 'success' && '✓ Auto-filled strike, premium & Greeks — review and adjust'}
        {pasteState === 'error' && (pasteError ? `Error: ${pasteError}` : 'Could not extract — fill in fields manually')}
        {pasteState === 'idle' && 'Paste broker screenshot (Ctrl+V / ⌘V) or drag & drop to auto-fill option fields'}
      </div>
      {pasteWarnings.length > 0 && (
        <div className="mb-4 px-3 py-2 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-300 text-xs">
          Check {pasteWarnings.join(', ')} — auto-read may be uncertain for these fields
        </div>
      )}
      {pasteDebug && (
        <details className="mb-4 px-3 py-2 rounded-lg bg-zinc-900/50 border border-zinc-800 text-xs text-slate-400">
          <summary className="cursor-pointer text-slate-500">Debug: raw extraction response (click to expand)</summary>
          <pre className="mt-2 overflow-auto text-slate-300">{JSON.stringify(pasteDebug, null, 2)}</pre>
        </details>
      )}

      <form onSubmit={handleSubmit} className="space-y-5 bg-zinc-900 border border-zinc-800 p-6 rounded-lg">
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Ticker</label>
            <input value={ticker} onChange={e => setTicker(e.target.value)} placeholder="e.g. AAPL"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Option Type</label>
            <select value={optionType} onChange={e => setOptionType(e.target.value)}
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none">
              <option value="call">Call</option>
              <option value="put">Put</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Play Type</label>
            <select value={playType} onChange={e => setPlayType(e.target.value)}
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none">
              <option value="">Select type...</option>
              <option value="short-term">Short Term</option>
              <option value="leap">LEAP</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Strike Price ($)</label>
            <input type="number" step="0.01" value={strike} onChange={e => setStrike(e.target.value)} placeholder="e.g. 185"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Expiry Date</label>
            <input type="date" value={expiry} onChange={e => setExpiry(e.target.value)}
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Contracts</label>
            <input type="number" step="1" min="1" value={contracts} onChange={e => setContracts(e.target.value)}
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none" />
          </div>
        </div>
        {/* Entry order type */}
        <div>
          <label className="block text-xs text-slate-400 mb-1">Entry Order Type</label>
          <div className="flex gap-2">
            {['market', 'buy_stop'].map(v => (
              <button key={v} type="button"
                onClick={() => setEntryOrderType(v)}
                className={`px-4 py-2 rounded-lg text-sm font-medium border transition-colors ${entryOrderType === v ? 'bg-white text-black border-white' : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'}`}>
                {v === 'market' ? 'Market' : 'Buy Stop'}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Quoted Premium / Chain Mid ($)</label>
            <input type="number" step="0.01" value={quotedPremium} onChange={e => setQuotedPremium(e.target.value)} placeholder="e.g. 2.80"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Delta (Δ)</label>
            <input type="number" step="0.001" value={delta} onChange={e => setDelta(e.target.value)} placeholder="e.g. 0.45"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Gamma (Γ)</label>
            <input type="number" step="0.001" value={gamma} onChange={e => setGamma(e.target.value)} placeholder="e.g. 0.03"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Theta (Θ) <span className="text-slate-500">daily decay</span></label>
            <input type="number" step="0.001" value={theta} onChange={e => setTheta(e.target.value)} placeholder="e.g. -0.05"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Vega (ν) <span className="text-slate-500">per IV pt</span></label>
            <input type="number" step="0.001" value={vega} onChange={e => setVega(e.target.value)} placeholder="e.g. 0.12"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Stop Option Price ($)</label>
            <input type="number" step="0.01" value={stopOptionPrice} onChange={e => setStopOptionPrice(e.target.value)} placeholder="Buy stop at this premium"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Take-Profit Stock Price ($)</label>
            <input type="number" step="0.01" value={takeProfitStockPrice} onChange={e => setTakeProfitStockPrice(e.target.value)} placeholder="e.g. 210.00"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        {/* Buy-stop specific fields */}
        {entryOrderType === 'buy_stop' && (
          <>
            <div className="grid grid-cols-3 gap-4">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Trigger Stock Price ($)</label>
                <input type="number" step="0.01" value={entryTriggerStockPrice} onChange={e => setEntryTriggerStockPrice(e.target.value)} placeholder="e.g. 190.00"
                  className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Days to Entry</label>
                <input type="number" step="1" min="0" value={assumedDaysToEntry} onChange={e => setAssumedDaysToEntry(e.target.value)} placeholder="3"
                  className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Days to Stop/Target</label>
                <input type="number" step="1" min="0" value={assumedDaysToStop} onChange={e => setAssumedDaysToStop(e.target.value)} placeholder="0"
                  className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
              </div>
            </div>
            <div className="p-3 rounded-lg bg-amber-900/20 border border-amber-700/40 text-amber-300 text-xs">
              ⚠ Never place a buy stop on the option&apos;s premium — theta pushes it down while the stock climbs, so the stop may never trigger. Set a price alert on the underlying and enter manually when the level hits.
            </div>
          </>
        )}
        {/* Entry premium override — shown after execution to record actual fill */}
        <div>
          <label className="block text-xs text-slate-400 mb-1">Entry Premium Override ($) <span className="text-zinc-600">— fill in after execution; leave blank while pending</span></label>
          <input type="number" step="0.01" value={entryPremiumOverride} onChange={e => setEntryPremiumOverride(e.target.value)} placeholder="Actual fill price"
            className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
        </div>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <label className="block text-xs text-slate-400 mb-1">Current Stock Price ($)</label>
            <input type="number" step="0.01" value={currentStockPrice} onChange={e => setCurrentStockPrice(e.target.value)} placeholder="e.g. 185.00"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Stop-Loss Stock Price ($)</label>
            <input type="number" step="0.01" value={stopLossStockPrice} onChange={e => setStopLossStockPrice(e.target.value)} placeholder="e.g. 178.00"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Breakeven at expiry ($)</label>
            <input type="number" step="0.01"
              value={breakevenStockPrice !== '' ? breakevenStockPrice : (() => { const s = parseFloat(strike); const p = parseFloat(entryPremiumOverride || quotedPremium); if (isNaN(s) || isNaN(p)) return ''; return (optionType === 'call' ? s + p : s - p).toFixed(2) })()}
              onChange={e => setBreakevenStockPrice(e.target.value)} placeholder="Auto: strike ± entry premium"
              className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
          </div>
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Max Risk ($)</label>
          <input type="number" step="1" min="1" value={maxRisk} onChange={e => setMaxRisk(e.target.value)} placeholder="e.g. 300"
            className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600" />
        </div>
        <div>
          <label className="block text-xs text-slate-400 mb-1">Notes / Thesis</label>
          <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={3} placeholder="Why are you placing this stop order? What's your thesis?"
            className="w-full p-3 bg-zinc-800 border border-zinc-700 rounded-lg text-slate-100 text-sm focus:border-zinc-500 focus:outline-none placeholder-slate-600 resize-none" />
        </div>
        {(() => {
          const _K = parseFloat(strike)
          const _dte = expiry ? Math.max(0, Math.ceil((new Date(expiry) - new Date()) / 86400000)) : null
          const _quotedPrem = parseFloat(quotedPremium)
          const _sigma = (_K > 0 && _dte > 0 && parseFloat(currentStockPrice) > 0 && _quotedPrem > 0)
            ? solveIV({ S: parseFloat(currentStockPrice), K: _K, T: _dte / 365, premium: _quotedPrem, optionType })
            : (parseFloat(impliedVolOverride) > 0 ? parseFloat(impliedVolOverride) : null)
          const _forecastPrem = (_sigma && entryOrderType === 'buy_stop' && parseFloat(entryTriggerStockPrice) > 0 && _dte)
            ? bsForecastPremium({ triggerStock: parseFloat(entryTriggerStockPrice), daysToEntry: parseInt(assumedDaysToEntry) || 3, sigma: _sigma, K: _K, daysToExpiry: _dte, optionType })
            : null
          const _entryPremForCard = entryPremiumOverride ? entryPremiumOverride : (_forecastPrem ? String(_forecastPrem) : quotedPremium)
          const _beAuto = (() => { const s = parseFloat(strike); const p = parseFloat(_entryPremForCard); if (isNaN(s) || isNaN(p)) return ''; return String(optionType === 'call' ? s + p : s - p) })()
          return (
            <PnLDecisionCard
              premium={_entryPremForCard}
              quotedPremium={quotedPremium}
              entryPremium={_entryPremForCard}
              delta={delta}
              gamma={gamma}
              contracts={contracts}
              currentStock={currentStockPrice}
              targetStock={takeProfitStockPrice}
              stopStock={stopLossStockPrice}
              strike={strike}
              daysToExpiry={_dte ? String(_dte) : ''}
              entryOrderType={entryOrderType}
              entryTriggerStockPrice={entryTriggerStockPrice}
              assumedDaysToEntry={assumedDaysToEntry}
              assumedDaysToStop={assumedDaysToStop}
              breakevenStock={breakevenStockPrice !== '' ? breakevenStockPrice : _beAuto}
              accountSize={accountSize}
              optionType={optionType}
              direction="long"
            />
          )
        })()}
        <button type="submit" disabled={submitting}
          className={`w-full p-4 rounded-lg font-semibold transition-colors ${submitting ? 'bg-zinc-700 text-white cursor-not-allowed' : 'bg-amber-600 hover:bg-amber-700 text-white'}`}>
          {submitting ? 'Logging...' : 'Log Stop Market Order'}
        </button>
      </form>
    </div>
  )
}

const StopMarketOrdersListView = ({ onBack, onExecute }) => {
  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(true)
  const [actionMsg, setActionMsg] = useState('')

  const loadOrders = async () => {
    setLoading(true)
    const { data } = await supabase.from('stop_market_orders').select('*').order('created_at', { ascending: false })
    setOrders(data || [])
    setLoading(false)
  }

  useEffect(() => { loadOrders() }, [])

  const handleExecute = (order) => {
    if (onExecute) onExecute(order)
  }

  const handleCancel = async (order) => {
    await supabase.from('stop_market_orders').update({ status: 'cancelled' }).eq('id', order.id)
    loadOrders()
  }

  const fmtDate = s => s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: '2-digit' }) : '—'

  const statusBadge = status => {
    if (status === 'pending') return <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-900/40 border border-amber-700/50 text-amber-400">PENDING</span>
    if (status === 'executed') return <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-900/40 border border-emerald-700/50 text-emerald-400">EXECUTED</span>
    return <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-zinc-800 border border-zinc-700 text-slate-400">CANCELLED</span>
  }

  const groups = [
    { key: 'pending', label: 'Pending Orders' },
    { key: 'executed', label: 'Executed' },
    { key: 'cancelled', label: 'Cancelled' },
  ]

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors text-sm">← Back to Menu</button>
      <h1 className="text-3xl font-bold mb-1">Stop Market Orders</h1>
      <p className="text-slate-400 text-sm mb-6">Manage your pending buy stop orders. Execute when filled, cancel if the level is never hit.</p>

      {actionMsg && (
        <div className={`p-4 rounded-lg mb-6 border ${actionMsg.startsWith('Error') ? 'bg-red-900/20 text-red-300 border-red-800' : 'bg-emerald-900/20 text-emerald-300 border-emerald-800'}`}>
          {actionMsg}
        </div>
      )}

      {loading ? (
        <p className="text-slate-500">Loading...</p>
      ) : orders.length === 0 ? (
        <p className="text-slate-500">No stop market orders yet.</p>
      ) : (
        <div className="space-y-8">
          {groups.map(({ key, label }) => {
            const groupOrders = orders.filter(o => o.status === key)
            if (groupOrders.length === 0) return null
            return (
              <div key={key}>
                <h2 className="text-xs uppercase tracking-widest text-slate-500 mb-3">{label}</h2>
                <div className="space-y-3">
                  {groupOrders.map(order => (
                    <div key={order.id} className="bg-zinc-950 border border-zinc-800 rounded-xl p-5">
                      <div className="flex items-start justify-between gap-4 mb-3">
                        <div className="flex items-center gap-3 flex-wrap">
                          {statusBadge(order.status)}
                          <span className="text-lg font-bold">{order.ticker}</span>
                          <span className="text-slate-400 text-sm capitalize">{order.option_type}</span>
                          {order.strike_price && <span className="text-slate-400 text-sm">Strike ${order.strike_price}</span>}
                          {order.expiry_date && <span className="text-slate-400 text-sm">Exp {fmtDate(order.expiry_date)}</span>}
                          {order.contracts && <span className="text-slate-400 text-sm">{order.contracts}×</span>}
                        </div>
                        {order.status === 'pending' && (
                          <div className="flex gap-2 shrink-0">
                            <button onClick={() => handleExecute(order)}
                              className="px-3 py-1.5 bg-brand-700 hover:bg-brand-600 text-white text-xs font-semibold rounded-lg transition-colors">
                              Execute
                            </button>
                            <button onClick={() => handleCancel(order)}
                              className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-slate-300 text-xs font-semibold rounded-lg transition-colors border border-zinc-700">
                              Cancel
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-slate-400">
                        {order.stop_option_price && <span>Stop entry: <span className="text-slate-200">${order.stop_option_price}/contract</span></span>}
                        {(order.entry_trigger_stock_price ?? order.target_underlying_price) != null && (
                          <span>Trigger: <span className="text-slate-200">stock @ ${order.entry_trigger_stock_price ?? order.target_underlying_price}</span></span>
                        )}
                        {order.sl_stock_price && <span>Stop-loss: <span className="text-slate-200">stock @ ${order.sl_stock_price}</span></span>}
                        {order.tp_stock_price && <span>Take-profit: <span className="text-slate-200">stock @ ${order.tp_stock_price}</span></span>}
                        {order.max_risk && <span>Max risk: <span className="text-slate-200">${order.max_risk}</span></span>}
                        <span>Logged: <span className="text-slate-200">{fmtDate(order.created_at)}</span></span>
                        {order.executed_at && <span>Executed: <span className="text-emerald-400">{fmtDate(order.executed_at)}</span></span>}
                      </div>
                      {order.notes && <p className="mt-2 text-xs text-slate-500 italic">{order.notes}</p>}
                    </div>
                  ))}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

const InlineCalculatorPanel = () => {
  const [activeTab, setActiveTab] = useState('analyzer')
  return (
    <div className="h-full flex flex-col">
      <div className="border-b border-zinc-900 px-4 py-3 flex gap-1 flex-wrap shrink-0">
        {[['analyzer', 'Options Analyzer'], ['trailing', 'Trailing Stops']].map(([key, label]) => (
          <button key={key} onClick={() => setActiveTab(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors ${activeTab === key ? 'bg-zinc-800 text-white' : 'text-slate-500 hover:text-slate-200'}`}>
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto px-4 py-4 text-sm">
        {activeTab === 'analyzer' ? <OptionsAnalyzerTab isInline={true} /> : <TrailingStopsTab />}
      </div>
    </div>
  )
}

const defaultTrancheSettings = {
  startMonth: '2026-06',
  startNav: 10,
  startAccountValue: 50000,
  defaultParentContrib: 1200,
  defaultSelfContrib: 600,
  taxRate: 0.4,
  projRate: 0.08,
}

const trancheCad = (n) =>
  new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD', maximumFractionDigits: 2 }).format(isFinite(n) ? n : 0)
const trancheNum = (n, d = 2) =>
  (isFinite(n) ? n : 0).toLocaleString('en-CA', { minimumFractionDigits: d, maximumFractionDigits: d })
const tranchePct = (n) => `${(isFinite(n) ? n * 100 : 0).toFixed(2)}%`

function nextTrancheMonthLabel(months, settings) {
  const last = months[months.length - 1]
  const ref = last ? last.label : settings.startMonth
  const [y, m] = ref.split('-').map(Number)
  if (!y || !m) return settings.startMonth
  if (!last) return settings.startMonth
  const d = new Date(y, m - 1 + 1, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}

const ParentTrancheTrackerTab = () => {
  const [loaded, setLoaded] = useState(false)
  const [settings, setSettings] = useState(defaultTrancheSettings)
  const [settingsId, setSettingsId] = useState(null)
  const [months, setMonths] = useState([])
  const [showSetup, setShowSetup] = useState(false)
  const [draft, setDraft] = useState(null)
  const [showAdvanced, setShowAdvanced] = useState(false)

  useEffect(() => {
    (async () => {
      const [{ data: settingsRows }, { data: monthRows }] = await Promise.all([
        supabase.from('parent_tranche_settings').select('*').limit(1),
        supabase.from('parent_tranche_months').select('*').order('created_at', { ascending: true }),
      ])

      let row = settingsRows?.[0]
      if (!row) {
        const insertPayload = {
          start_month: defaultTrancheSettings.startMonth,
          start_nav: defaultTrancheSettings.startNav,
          start_account_value: defaultTrancheSettings.startAccountValue,
          default_parent_contrib: defaultTrancheSettings.defaultParentContrib,
          default_self_contrib: defaultTrancheSettings.defaultSelfContrib,
          tax_rate: defaultTrancheSettings.taxRate,
          proj_rate: defaultTrancheSettings.projRate,
        }
        const { data: inserted } = await supabase.from('parent_tranche_settings').insert([insertPayload]).select().single()
        row = inserted
      }
      if (row) {
        setSettingsId(row.id)
        setSettings({
          startMonth: row.start_month,
          startNav: row.start_nav,
          startAccountValue: row.start_account_value,
          defaultParentContrib: row.default_parent_contrib,
          defaultSelfContrib: row.default_self_contrib,
          taxRate: row.tax_rate,
          projRate: row.proj_rate,
        })
      }

      if (monthRows) {
        setMonths(monthRows.map(r => ({
          id: r.id,
          label: r.label,
          valuePreFlows: r.value_pre_flows,
          parentContrib: r.parent_contrib,
          selfContrib: r.self_contrib,
          selfExtraction: r.self_extraction,
          parentTaxRedemption: r.parent_tax_redemption,
        })))
      }

      setLoaded(true)
    })()
  }, [])

  useEffect(() => {
    if (!loaded || !settingsId) return
    supabase.from('parent_tranche_settings').update({
      start_month: settings.startMonth,
      start_nav: settings.startNav,
      start_account_value: settings.startAccountValue,
      default_parent_contrib: settings.defaultParentContrib,
      default_self_contrib: settings.defaultSelfContrib,
      tax_rate: settings.taxRate,
      proj_rate: settings.projRate,
      updated_at: new Date().toISOString(),
    }).eq('id', settingsId)
  }, [settings, loaded, settingsId])

  const ledger = useMemo(() => {
    const startNav = parseFloat(settings.startNav) || 10
    const startVal = parseFloat(settings.startAccountValue) || 0
    let nav = startNav
    let prevNav = startNav
    let selfUnits = startNav > 0 ? startVal / startNav : 0
    let parentUnits = 0
    let pContrib = 0, pTax = 0, sContrib = 0, sExtract = 0
    const rows = []
    const parentGainByYear = {}
    months.forEach((m) => {
      const pre = parseFloat(m.valuePreFlows)
      const before = selfUnits + parentUnits
      if (before > 0 && isFinite(pre)) nav = pre / before
      const parentGainThisMonth = parentUnits * (nav - prevNav)
      const yr = String(m.label || '').slice(0, 4)
      if (yr) parentGainByYear[yr] = (parentGainByYear[yr] || 0) + parentGainThisMonth
      prevNav = nav
      const se = parseFloat(m.selfExtraction) || 0
      const pt = parseFloat(m.parentTaxRedemption) || 0
      const sc = parseFloat(m.selfContrib) || 0
      const pc = parseFloat(m.parentContrib) || 0
      if (se && nav > 0) { selfUnits -= se / nav; sExtract += se }
      if (pt && nav > 0) { parentUnits -= pt / nav; pTax += pt }
      if (sc && nav > 0) { selfUnits += sc / nav; sContrib += sc }
      if (pc && nav > 0) { parentUnits += pc / nav; pContrib += pc }
      const pVal = parentUnits * nav
      const sVal = selfUnits * nav
      rows.push({
        ...m, nav, parentUnits, parentValue: pVal, parentContributed: pContrib, parentTaxPaid: pTax,
        parentNetGain: pVal - pContrib, parentGrossGain: pVal - pContrib + pTax,
        selfUnits, selfValue: sVal, selfContributed: sContrib, selfExtracted: sExtract,
        accountValue: pVal + sVal, parentPct: (pVal + sVal) > 0 ? pVal / (pVal + sVal) : 0,
      })
    })
    const last = rows[rows.length - 1] || {
      nav: startNav, parentUnits: 0, parentValue: 0, parentContributed: 0, parentTaxPaid: 0,
      parentNetGain: 0, parentGrossGain: 0, selfUnits, selfValue: startVal, selfContributed: 0,
      selfExtracted: 0, accountValue: startVal, parentPct: 0,
    }
    return { rows, last, startNav, startVal, parentGainByYear }
  }, [settings, months])

  const L = ledger.last
  const marginalRate = parseFloat(settings.taxRate) || 0
  const currentYear = String(months[months.length - 1]?.label || settings.startMonth).slice(0, 4)
  const parentGainThisYear = ledger.parentGainByYear[currentYear] || 0
  const currentYearTaxOwed = Math.max(0, parentGainThisYear) * marginalRate
  const lifetimeParentGain = Object.values(ledger.parentGainByYear).reduce((a, b) => a + b, 0)

  const projection = useMemo(() => {
    const elapsed = months.length
    const remaining = Math.max(0, 120 - elapsed)
    const r = parseFloat(settings.projRate) || 0
    const rm = Math.pow(1 + r, 1 / 12) - 1
    const P = parseFloat(settings.defaultParentContrib) || 0
    const grow = L.parentValue * Math.pow(1 + r, remaining / 12)
    const contribFV = rm > 0 ? P * ((Math.pow(1 + rm, remaining) - 1) / rm) : P * remaining
    const total = grow + contribFV
    const totalContributedAtEnd = L.parentContributed + P * remaining
    return { remaining, total, totalContributedAtEnd, gain: total - totalContributedAtEnd }
  }, [months.length, settings, L.parentValue, L.parentContributed])

  const chartData = ledger.rows.map((r) => ({
    label: r.label,
    'Parents value': Math.round(r.parentValue),
    'Parents contributed': Math.round(r.parentContributed),
    'Account total': Math.round(r.accountValue),
  }))

  function openDraft() {
    setDraft({
      label: nextTrancheMonthLabel(months, settings),
      valuePreFlows: L.accountValue ? Math.round(L.accountValue) : settings.startAccountValue,
      parentContrib: settings.defaultParentContrib,
      selfContrib: settings.defaultSelfContrib,
      selfExtraction: 0,
      parentTaxRedemption: 0,
    })
  }

  async function commitDraft() {
    const { data, error } = await supabase.from('parent_tranche_months').insert([{
      label: draft.label,
      value_pre_flows: draft.valuePreFlows,
      parent_contrib: draft.parentContrib,
      self_contrib: draft.selfContrib,
      self_extraction: draft.selfExtraction,
      parent_tax_redemption: draft.parentTaxRedemption,
    }]).select().single()
    if (!error && data) {
      setMonths(prev => [...prev, {
        id: data.id,
        label: data.label,
        valuePreFlows: data.value_pre_flows,
        parentContrib: data.parent_contrib,
        selfContrib: data.self_contrib,
        selfExtraction: data.self_extraction,
        parentTaxRedemption: data.parent_tax_redemption,
      }])
    }
    setDraft(null)
  }

  async function removeRow(id) {
    await supabase.from('parent_tranche_months').delete().eq('id', id)
    setMonths(prev => prev.filter(m => m.id !== id))
  }

  async function resetAll() {
    if (typeof window === 'undefined' || !window.confirm('Clear all entries and reset settings?')) return
    const ids = months.map(m => m.id)
    if (ids.length > 0) await supabase.from('parent_tranche_months').delete().in('id', ids)
    if (settingsId) {
      await supabase.from('parent_tranche_settings').update({
        start_month: defaultTrancheSettings.startMonth,
        start_nav: defaultTrancheSettings.startNav,
        start_account_value: defaultTrancheSettings.startAccountValue,
        default_parent_contrib: defaultTrancheSettings.defaultParentContrib,
        default_self_contrib: defaultTrancheSettings.defaultSelfContrib,
        tax_rate: defaultTrancheSettings.taxRate,
        proj_rate: defaultTrancheSettings.projRate,
        updated_at: new Date().toISOString(),
      }).eq('id', settingsId)
    }
    setMonths([])
    setSettings(defaultTrancheSettings)
  }

  const gainColor = L.parentNetGain >= 0 ? 'text-emerald-400' : 'text-red-400'
  const inputClass = "w-full bg-zinc-900 border border-zinc-800 rounded px-3 py-2 text-sm text-slate-100 focus:outline-none focus:border-zinc-600"
  const labelClass = "block text-[11px] uppercase tracking-wide text-slate-500 font-semibold mb-1.5"
  const cardClass = "bg-zinc-950 border border-zinc-800 rounded-lg p-4"
  const ghostBtn = "bg-zinc-900 hover:bg-zinc-800 text-slate-300 border border-zinc-800 rounded px-3 py-1.5 text-sm transition-colors"
  const primaryBtn = "bg-brand-600 hover:bg-brand-700 text-white rounded px-3 py-2 text-sm font-medium transition-colors"

  if (!loaded) {
    return <div className="py-16 text-center text-slate-500 text-sm">Loading ledger…</div>
  }

  return (
    <div className="space-y-5">
      <div className="flex justify-between items-end flex-wrap gap-3">
        <div>
          <p className="text-[11px] uppercase tracking-[.2em] text-amber-600 font-bold">Non-registered · unit accounting</p>
          <h2 className="text-2xl font-semibold mt-1">Parents&apos; Tranche Ledger</h2>
          <p className="text-sm text-slate-400 mt-1">Pro-rata gains &amp; losses · lump-sum payout at year 10</p>
        </div>
        <div className="flex gap-2">
          <button className={ghostBtn} onClick={() => setShowSetup(s => !s)}>Setup</button>
          <button className={ghostBtn} onClick={resetAll}>Reset</button>
        </div>
      </div>

      {showSetup && (
        <div className={`${cardClass} bg-zinc-900`}>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            {[
              ['Start month', 'startMonth', 'text'],
              ['Starting account value', 'startAccountValue', 'number'],
              ['Starting NAV', 'startNav', 'number'],
              ['Default parent / mo', 'defaultParentContrib', 'number'],
              ['Default self / mo', 'defaultSelfContrib', 'number'],
              ['Your marginal tax rate (0–1)', 'taxRate', 'number'],
              ['Projection rate (0–1)', 'projRate', 'number'],
            ].map(([lab, key, type]) => (
              <div key={key}>
                <label className={labelClass}>{lab}</label>
                <input
                  className={`${inputClass} font-mono`}
                  type={type}
                  step="any"
                  value={settings[key]}
                  onChange={(e) => setSettings(s => ({ ...s, [key]: e.target.value }))}
                />
              </div>
            ))}
          </div>
          <p className="text-xs text-slate-500 mt-3 leading-relaxed">
            Starting account value &amp; NAV define your existing capital at inception (all yours). The first row then
            applies that month&apos;s contributions. NAV is arbitrary — $10 is just a clean baseline.
          </p>
          <p className="text-xs text-slate-500 mt-2 leading-relaxed">
            Business-income treatment: the full realized gain is taxable at your marginal rate (100% inclusion), not 50%.
            This models the parents&apos; share of the tax you pay on the account.
          </p>
        </div>
      )}

      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))' }}>
        <div className={cardClass}>
          <p className="text-[11px] uppercase tracking-wide text-amber-400 font-bold">Parents&apos; value</p>
          <p className="text-2xl font-semibold mt-2 font-mono">{trancheCad(L.parentValue)}</p>
          <p className="text-xs text-slate-500 mt-1 font-mono">parents own {tranchePct(L.parentPct)}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase tracking-wide text-slate-400 font-bold">Contributed</p>
          <p className="text-2xl font-semibold mt-2 font-mono">{trancheCad(L.parentContributed)}</p>
          <p className="text-xs text-slate-500 mt-1 font-mono">tax redeemed {trancheCad(L.parentTaxPaid)}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase tracking-wide text-slate-400 font-bold">Net gain (after tax)</p>
          <p className={`text-2xl font-semibold mt-2 font-mono ${gainColor}`}>
            {L.parentNetGain >= 0 ? '+' : ''}{trancheCad(L.parentNetGain)}
          </p>
          <p className={`text-xs mt-1 font-mono ${gainColor}`}>
            {L.parentContributed > 0 ? tranchePct(L.parentNetGain / L.parentContributed) : '—'}
          </p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase tracking-wide text-sky-400 font-bold">Account total</p>
          <p className="text-2xl font-semibold mt-2 font-mono">{trancheCad(L.accountValue)}</p>
          <p className="text-xs text-slate-500 mt-1 font-mono">parents {tranchePct(L.parentPct)} · you {tranchePct(1 - L.parentPct)}</p>
        </div>
        <div className={cardClass}>
          <p className="text-[11px] uppercase tracking-wide text-red-400 font-bold">This year&apos;s tax (their share)</p>
          <p className="text-2xl font-semibold mt-2 font-mono">{trancheCad(currentYearTaxOwed)}</p>
          <p className="text-xs text-slate-500 mt-1 font-mono">{currentYear} · business income @ {tranchePct(marginalRate)}</p>
        </div>
      </div>

      {!draft ? (
        <button className={primaryBtn} onClick={openDraft}>+ Add month</button>
      ) : (
        <div className={`${cardClass} border-amber-700/50`}>
          <p className="text-base font-semibold mb-3">New month entry</p>
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' }}>
            {[
              ['Month', 'label', 'text'],
              ['Acct value (after trading, pre-flows)', 'valuePreFlows', 'number'],
              ['Parent contribution', 'parentContrib', 'number'],
              ['Your contribution', 'selfContrib', 'number'],
              ['Your extraction', 'selfExtraction', 'number'],
              ['Parent tax redemption', 'parentTaxRedemption', 'number'],
            ].map(([lab, key, type]) => (
              <div key={key}>
                <label className={labelClass}>{lab}</label>
                <input
                  className={`${inputClass} font-mono`}
                  type={type}
                  step="any"
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                />
              </div>
            ))}
          </div>
          <div className="flex items-center gap-2 mt-4">
            <button className={primaryBtn} onClick={commitDraft}>Save entry</button>
            <button className={ghostBtn} onClick={() => setDraft(null)}>Cancel</button>
            {currentYearTaxOwed > 0 && (
              <span className="text-xs text-slate-500">
                {currentYear} tax (their share) ≈ {trancheCad(currentYearTaxOwed)} — {tranchePct(marginalRate)} of this year&apos;s {trancheCad(parentGainThisYear)} gain, funded by a matching parent tax redemption
              </span>
            )}
          </div>
        </div>
      )}

      <div className="flex justify-end">
        <button className="text-xs text-slate-500 hover:text-slate-300 transition-colors" onClick={() => setShowAdvanced(s => !s)}>
          {showAdvanced ? 'Hide fund accounting' : 'Show fund accounting (NAV & units)'}
        </button>
      </div>

      <div className={`${cardClass} p-0 overflow-hidden`}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm" style={{ minWidth: showAdvanced ? 760 : 520 }}>
            <thead>
              <tr className="border-b border-zinc-800">
                <th className="p-3 text-left text-slate-400 text-xs uppercase tracking-wide">Month</th>
                {showAdvanced && <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">NAV</th>}
                {showAdvanced && <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">Parent units</th>}
                <th className="p-3 text-right text-amber-400 text-xs uppercase tracking-wide">Parent value</th>
                <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">Contributed</th>
                <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">Net gain</th>
                {showAdvanced && <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">Your value</th>}
                {showAdvanced && <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">Account</th>}
                <th className="p-3 text-right text-slate-400 text-xs uppercase tracking-wide">P %</th>
                <th className="p-3"></th>
              </tr>
            </thead>
            <tbody>
              {ledger.rows.length === 0 && (
                <tr>
                  <td colSpan={showAdvanced ? 10 : 6} className="p-8 text-center text-slate-500 text-sm">No entries yet — add a month to start.</td>
                </tr>
              )}
              {ledger.rows.map(r => (
                <tr key={r.id} className="border-b border-zinc-800 hover:bg-zinc-900/50">
                  <td className="p-3 text-left font-medium text-slate-200">{r.label}</td>
                  {showAdvanced && <td className="p-3 text-right font-mono text-slate-300">{trancheCad(r.nav)}</td>}
                  {showAdvanced && <td className="p-3 text-right font-mono text-slate-400">{trancheNum(r.parentUnits, 2)}</td>}
                  <td className="p-3 text-right font-mono text-amber-400 font-semibold">{trancheCad(r.parentValue)}</td>
                  <td className="p-3 text-right font-mono text-slate-400">{trancheCad(r.parentContributed)}</td>
                  <td className={`p-3 text-right font-mono ${r.parentNetGain >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {r.parentNetGain >= 0 ? '+' : ''}{trancheCad(r.parentNetGain)}
                  </td>
                  {showAdvanced && <td className="p-3 text-right font-mono text-sky-400">{trancheCad(r.selfValue)}</td>}
                  {showAdvanced && <td className="p-3 text-right font-mono text-slate-300">{trancheCad(r.accountValue)}</td>}
                  <td className="p-3 text-right font-mono text-slate-400">{tranchePct(r.parentPct)}</td>
                  <td className="p-3 text-right">
                    <button onClick={() => removeRow(r.id)} className="text-slate-500 hover:text-red-400 transition-colors" title="Remove">✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className={cardClass}>
        <p className="text-base font-semibold mb-3">Tax by year (their share)</p>
        <table className="w-full text-sm">
          <thead><tr>
            <th className="text-left text-slate-400">Year</th>
            <th className="text-right text-slate-400">Parents&apos; gain</th>
            <th className="text-right text-slate-400">Tax @ {tranchePct(marginalRate)}</th>
          </tr></thead>
          <tbody>
            {Object.keys(ledger.parentGainByYear).sort().map(yr => {
              const g = ledger.parentGainByYear[yr]
              return (
                <tr key={yr}>
                  <td>{yr}</td>
                  <td className={`text-right font-mono ${g >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{g >= 0 ? '+' : ''}{trancheCad(g)}</td>
                  <td className="text-right font-mono">{trancheCad(Math.max(0, g) * marginalRate)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
        <p className="text-xs text-slate-500 mt-2">A negative year is a business loss — no tax that year, and deductible against other income. Confirm treatment with a CPA.</p>
      </div>

      <div className="grid gap-4" style={{ gridTemplateColumns: 'minmax(0,1.6fr) minmax(0,1fr)' }}>
        <div className={cardClass}>
          <p className="text-base font-semibold mb-3">Parents&apos; tranche over time</p>
          {chartData.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-10">Add entries to see the curve.</p>
          ) : (
            <ResponsiveContainer width="100%" height={240}>
              <LineChart data={chartData} margin={{ top: 6, right: 8, left: 4, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
                <XAxis dataKey="label" tick={{ fill: 'var(--chart-text)', fontSize: 10 }} tickLine={false} stroke="var(--chart-grid)" />
                <YAxis tick={{ fill: 'var(--chart-text)', fontSize: 10 }} tickLine={false} stroke="var(--chart-grid)" width={52}
                  tickFormatter={(v) => `${(v / 1000).toFixed(0)}k`} />
                <Tooltip
                  contentStyle={{ background: 'var(--chart-tip)', border: '1px solid var(--chart-grid)', borderRadius: 8, fontSize: 12 }}
                  labelStyle={{ color: '#e2e8f0' }} formatter={(v) => trancheCad(v)} />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="Parents value" stroke="#F5B83D" strokeWidth={2.4} dot={false} />
                <Line type="monotone" dataKey="Parents contributed" stroke="var(--chart-text)" strokeWidth={1.4} strokeDasharray="4 4" dot={false} />
                <Line type="monotone" dataKey="Account total" stroke="#38bdf8" strokeWidth={1.4} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>

        <div className={cardClass}>
          <p className="text-base font-semibold mb-1">Year-10 projection</p>
          <p className="text-xs text-slate-500 mb-4">
            Hypothetical — assumes {tranchePct(parseFloat(settings.projRate) || 0)}/yr and continued {trancheCad(parseFloat(settings.defaultParentContrib) || 0)}/mo.
          </p>
          <div className="mb-3">
            <p className={labelClass}>Months remaining</p>
            <p className="text-lg font-mono">{projection.remaining}</p>
          </div>
          <div className="mb-3">
            <p className={labelClass}>Projected lump sum</p>
            <p className="text-2xl font-bold font-mono text-amber-400">{trancheCad(projection.total)}</p>
          </div>
          <div className="flex gap-6">
            <div>
              <p className={labelClass}>Contributed</p>
              <p className="text-sm font-mono">{trancheCad(projection.totalContributedAtEnd)}</p>
            </div>
            <div>
              <p className={labelClass}>Projected gain</p>
              <p className="text-sm font-mono text-emerald-400">{trancheCad(projection.gain)}</p>
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-4 leading-relaxed">
            Adjust the rate in Setup. Tax handled separately via redemptions, not modeled here.
          </p>
        </div>
      </div>

      <p className="text-xs text-slate-500 leading-relaxed">
        Each month: enter the account value <em>after that month&apos;s trading but before flows</em> — the tool derives NAV
        from it. Leave <span className="text-slate-400">parent tax redemption</span> at 0 to absorb their tax yourself,
        or enter your CPA&apos;s figure each December to keep it self-funding. Not tax advice.
      </p>
    </div>
  )
}

const OptionsToolsView = ({ onBack }) => {
  const [activeTab, setActiveTab] = useState('analyzer')
  return (
    <div className="min-h-screen bg-black text-slate-100">
      <div className="border-b border-zinc-900 px-6 py-4 flex items-center gap-6">
        <button onClick={onBack} className="text-slate-400 hover:text-slate-200 text-sm transition-colors">← Back</button>
        <div className="flex gap-1">
          {[['analyzer', 'Options Analyzer'], ['trailing', 'Trailing Stops'], ['tranche', 'Tranche Ledger']].map(([key, label]) => (
            <button key={key} onClick={() => setActiveTab(key)}
              className={`px-4 py-1.5 text-sm font-medium rounded-lg transition-colors ${activeTab === key ? 'bg-zinc-900 text-white' : 'text-slate-500 hover:text-slate-200'}`}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className={activeTab === 'tranche' ? 'max-w-6xl mx-auto px-6 py-6' : 'max-w-2xl mx-auto px-6 py-6'}>
        {activeTab === 'analyzer' ? <OptionsAnalyzerTab /> : activeTab === 'trailing' ? <TrailingStopsTab /> : <ParentTrancheTrackerTab />}
      </div>
    </div>
  )
}

const EquityCurveView = ({ config, onBack }) => {
  const { tables, balanceColumns } = config
  const [history, setHistory] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      let query = supabase.from(tables.balance).select('*')
      if (balanceColumns.currency) query = query.eq(balanceColumns.currency, resolveDefaultAccount(config))
      const { data } = await query.order(balanceColumns.createdAt, { ascending: true })
      setHistory(data || [])
      setLoading(false)
    }
    load()
  }, [config, tables.balance, balanceColumns.createdAt, balanceColumns.currency])

  const chartData = history.map((row, i) => ({
    index: i + 1,
    date: row[balanceColumns.createdAt] ? new Date(row[balanceColumns.createdAt]).toLocaleDateString() : '',
    balance: parseFloat(row[balanceColumns.balance]) || 0,
    change: parseFloat(row[balanceColumns.changeAmount]) || 0,
    reason: row[balanceColumns.reason] || ''
  }))

  const startBalance = chartData[0]?.balance ?? 0
  const currentBalance = chartData[chartData.length - 1]?.balance ?? 0
  const totalPnL = currentBalance - startBalance
  const closedChanges = history.filter(r => parseFloat(r[balanceColumns.changeAmount]) !== 0)
  const wins = closedChanges.filter(r => parseFloat(r[balanceColumns.changeAmount]) > 0).length
  const winRate = closedChanges.length > 0 ? ((wins / closedChanges.length) * 100).toFixed(1) : 'N/A'

  let peak = 0, maxDD = 0
  chartData.forEach(d => {
    if (d.balance > peak) peak = d.balance
    const dd = peak > 0 ? ((peak - d.balance) / peak) * 100 : 0
    if (dd > maxDD) maxDD = dd
  })

  const CustomTooltip = ({ active, payload }) => {
    if (!active || !payload?.length) return null
    const d = payload[0].payload
    return (
      <div className="bg-zinc-900 border border-zinc-700 rounded-lg p-3 text-sm shadow-lg">
        <p className="text-slate-300 font-semibold">{d.date}</p>
        <p className="text-white">Balance: <span className="font-bold">${d.balance.toFixed(2)}</span></p>
        {d.change !== 0 && <p className={d.change >= 0 ? 'text-emerald-400' : 'text-red-400'}>{d.change >= 0 ? '+' : ''}${d.change.toFixed(2)}</p>}
        {d.reason && <p className="text-slate-400 text-xs mt-1 max-w-[200px]">{d.reason}</p>}
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-5xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Equity Curve</h1>
        {loading ? <p className="text-slate-400">Loading balance history...</p> : chartData.length < 2 ? (
          <p className="text-slate-400">Not enough balance history to display a chart. Close some trades first.</p>
        ) : (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4 mb-8">
              {[
                { label: 'Starting Balance', value: `$${startBalance.toFixed(2)}`, color: 'text-slate-100' },
                { label: 'Current Balance', value: `$${currentBalance.toFixed(2)}`, color: 'text-slate-100' },
                { label: 'Total P&L', value: `${totalPnL >= 0 ? '+' : ''}$${totalPnL.toFixed(2)}`, color: totalPnL >= 0 ? 'text-emerald-400' : 'text-red-400' },
                { label: 'Max Drawdown', value: `${maxDD.toFixed(1)}%`, color: maxDD > 10 ? 'text-red-400' : 'text-amber-400' },
              ].map(({ label, value, color }) => (
                <div key={label} className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                  <p className="text-xs text-slate-400 mb-1">{label}</p>
                  <p className={`text-xl font-bold ${color}`}>{value}</p>
                </div>
              ))}
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-6">
              <ResponsiveContainer width="100%" height={320}>
                <LineChart data={chartData} margin={{ top: 5, right: 20, left: 10, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-border)" />
                  <XAxis dataKey="date" tick={{ fill: 'var(--chart-text)', fontSize: 11 }} tickLine={false} interval="preserveStartEnd" />
                  <YAxis tick={{ fill: 'var(--chart-text)', fontSize: 11 }} tickLine={false} tickFormatter={v => `$${v.toLocaleString()}`} width={80} />
                  <Tooltip content={<CustomTooltip />} />
                  <ReferenceLine y={startBalance} stroke="var(--chart-axis)" strokeDasharray="4 4" />
                  <Line type="monotone" dataKey="balance" stroke="#a78bfa" strokeWidth={2} dot={false} activeDot={{ r: 5, fill: '#a78bfa' }} />
                </LineChart>
              </ResponsiveContainer>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-sm text-slate-400 mb-1">Win Rate (balance changes)</p>
                <p className="text-2xl font-bold text-slate-100">{winRate}{winRate !== 'N/A' ? '%' : ''}</p>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-sm text-slate-400 mb-1">Total Transactions</p>
                <p className="text-2xl font-bold text-slate-100">{chartData.length}</p>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const StatTile = ({ label, value, valueClassName = '', sub, big = false }) => (
  <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
    <p className="text-xs text-slate-400 mb-1">{label}</p>
    <p className={`${big ? 'text-2xl' : 'text-xl'} font-bold text-slate-100 ${valueClassName}`}>{value}</p>
    {sub && <p className="text-xs text-slate-500 mt-1">{sub}</p>}
  </div>
)

const formatMoney = (v) => `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(2)}`

const renderChartLink = (url, linkLabel, emptyLabel, key) => {
  const trimmed = url !== null && url !== undefined ? String(url).trim() : ''
  if (!trimmed) return <span key={key} className="text-xs text-slate-600">{emptyLabel}</span>
  if (isHttpUrl(trimmed)) {
    return (
      <a key={key} href={trimmed} target="_blank" rel="noopener noreferrer"
        className="text-xs text-slate-400 hover:text-emerald-400 underline transition-colors">
        {linkLabel}
      </a>
    )
  }
  return <span key={key} className="text-xs text-slate-500">{trimmed} <span className="text-slate-600">(not a valid link)</span></span>
}

const TradeReviewPanel = ({ trade, config, position, total, onBack, onPrev, onNext, reviewDraft, onReviewDraftChange, onReviewSaved }) => {
  const { tables, tradeColumns } = config
  const id = trade[tradeColumns.id]
  const checklist = config.checklist || {}
  const accounts = config.accounts || []

  const [reviewSaving, setReviewSaving] = useState(false)
  const [reviewError, setReviewError] = useState('')

  const handleReviewSave = async () => {
    if (reviewSaving || !reviewDraft || !reviewDraft.trim()) return
    setReviewSaving(true)
    setReviewError('')
    const { error, fields } = await saveSelfReview(supabase, tables.trades, tradeColumns.id, id, reviewDraft)
    if (error) {
      setReviewError(error.message)
      setReviewSaving(false)
      return
    }
    onReviewSaved(id, fields)
    setReviewSaving(false)
  }

  const [partials, setPartials] = useState([])
  const [partialsStatus, setPartialsStatus] = useState(tables.partialExits ? 'loading' : 'done')
  const [tags, setTags] = useState([])
  const [tagsStatus, setTagsStatus] = useState(tables.tagLinks ? 'loading' : 'done')
  const [checklistLog, setChecklistLog] = useState(null)
  const [checklistStatus, setChecklistStatus] = useState(checklist.tables?.logs ? 'loading' : 'done')

  useEffect(() => {
    let partialsCancelled = false
    let tagsCancelled = false
    let checklistCancelled = false

    setPartials([])
    setTags([])
    setChecklistLog(null)
    setPartialsStatus(tables.partialExits ? 'loading' : 'done')
    setTagsStatus(tables.tagLinks ? 'loading' : 'done')
    setChecklistStatus(checklist.tables?.logs ? 'loading' : 'done')

    if (tables.partialExits) {
      supabase.from(tables.partialExits).select('*').eq('trade_id', id).order('created_at')
        .then(({ data, error }) => {
          if (partialsCancelled) return
          if (error) {
            console.error('Error loading partial exits:', error.message)
            setPartialsStatus('error')
          } else {
            setPartials(data || [])
            setPartialsStatus('done')
          }
        })
    }

    if (tables.tagLinks) {
      Promise.all([
        supabase.from('trade_tags').select('*').order('name'),
        supabase.from(tables.tagLinks).select('tag_id').eq('trade_id', id)
      ]).then(([tagsRes, linksRes]) => {
        if (tagsCancelled) return
        if (tagsRes.error || linksRes.error) {
          console.error('Error loading tags:', (tagsRes.error || linksRes.error).message)
          setTagsStatus('error')
        } else {
          const linkedIds = new Set((linksRes.data || []).map(l => l.tag_id))
          setTags((tagsRes.data || []).filter(t => linkedIds.has(t.id)))
          setTagsStatus('done')
        }
      })
    }

    if (checklist.tables?.logs) {
      const cols = checklist.logColumns || DEFAULT_CHECKLIST_LOG_COLUMNS
      let query = supabase.from(checklist.tables.logs).select('*').eq(cols.tradeId, id)
      if (cols.workspace) query = query.eq(cols.workspace, checklist.workspaceValue || config.key)
      query.order(cols.createdAt, { ascending: false }).limit(1)
        .then(({ data, error }) => {
          if (checklistCancelled) return
          if (error) {
            console.error('Error loading checklist log:', error.message)
            setChecklistStatus('error')
          } else {
            setChecklistLog(data?.[0] || null)
            setChecklistStatus('done')
          }
        })
    }

    return () => {
      partialsCancelled = true
      tagsCancelled = true
      checklistCancelled = true
    }
  }, [id, tables.partialExits, tables.tagLinks, checklist.tables?.logs, checklist.logColumns, checklist.workspaceValue, config.key])

  const summary = useMemo(() => {
    return buildExportRows([trade], { [id]: partials || [] }, tradeColumns)[0]
  }, [trade, partials, tradeColumns, id])

  const checklistCols = checklist.logColumns || DEFAULT_CHECKLIST_LOG_COLUMNS

  const dayLabel = (() => {
    const d = new Date(trade[tradeColumns.exitDate])
    return isNaN(d.getTime()) ? null : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  })()

  const instrumentVal = tradeColumns.instrument ? trade[tradeColumns.instrument] : null
  const direction = tradeColumns.direction && trade[tradeColumns.direction] ? String(trade[tradeColumns.direction]).toUpperCase() : null
  const optionType = tradeColumns.optionType && trade[tradeColumns.optionType] ? String(trade[tradeColumns.optionType]).toUpperCase() : null
  const strikeVal = tradeColumns.strike && trade[tradeColumns.strike] != null ? trade[tradeColumns.strike] : null
  const expiryFormatted = tradeColumns.expiry ? formatDateOnly(trade[tradeColumns.expiry]) : null

  let summaryLine = null
  if (direction) {
    if (optionType) {
      const bits = [direction, optionType]
      if (strikeVal != null) bits.push(`$${strikeVal}`)
      if (expiryFormatted) bits.push(`exp ${expiryFormatted}`)
      summaryLine = bits.join(' ')
    } else {
      summaryLine = instrumentVal ? `${direction} ${instrumentVal}` : direction
    }
  }

  const accountLabel = tradeColumns.account ? accounts.find(a => a.value === trade[tradeColumns.account])?.label : null
  const playTypeVal = tradeColumns.playType ? trade[tradeColumns.playType] : null

  const chartLinkDefs = [
    tradeColumns.forecastUrl && { key: 'forecast', urlKey: tradeColumns.forecastUrl, linkLabel: 'Forecast ↗', noLabel: 'No forecast' },
    tradeColumns.entryUrl && { key: 'entry', urlKey: tradeColumns.entryUrl, linkLabel: 'Entry Chart ↗', noLabel: 'No entry chart' },
    tradeColumns.exitUrl && { key: 'exit', urlKey: tradeColumns.exitUrl, linkLabel: 'Exit Chart ↗', noLabel: 'No exit chart' },
  ].filter(Boolean)

  const isOptions = Boolean(tradeColumns.premium)
  const isShort = trade[tradeColumns.direction] === 'short'
  const riskAtEntry = tradeColumns.riskAtEntry ? parseFloat(trade[tradeColumns.riskAtEntry]) : NaN
  const premiumVal = tradeColumns.premium ? parseFloat(trade[tradeColumns.premium]) : NaN
  const contractsVal = tradeColumns.contracts ? parseFloat(trade[tradeColumns.contracts]) : NaN
  const entryPriceVal = isOptions ? premiumVal : (tradeColumns.entryPrice ? parseFloat(trade[tradeColumns.entryPrice]) : NaN)

  const partialsPending = Boolean(tables.partialExits) && partialsStatus === 'loading'
  const partialsFailed = Boolean(tables.partialExits) && partialsStatus === 'error'

  const tiles = []

  if (partialsPending) {
    tiles.push(<StatTile key="pnl" label="Trade P&L" value="..." big />)
  } else if (partialsFailed) {
    const closing = parseFloat(trade[tradeColumns.pnl])
    if (!isNaN(closing)) {
      tiles.push(
        <StatTile key="pnl" label="Trade P&L" value={formatMoney(closing)}
          valueClassName={closing >= 0 ? 'text-emerald-400' : 'text-red-400'} sub="Closing leg only" big />
      )
    }
  } else if (summary && summary.pnl !== null && summary.pnl !== undefined) {
    tiles.push(
      <StatTile key="pnl" label="Trade P&L" value={formatMoney(summary.pnl)}
        valueClassName={summary.pnl >= 0 ? 'text-emerald-400' : 'text-red-400'} big />
    )
  }

  if (isOptions && !isShort) {
    if (partialsPending) {
      tiles.push(<StatTile key="roi" label="Return on Premium" value="..." />)
    } else if (!partialsFailed && summary) {
      const roi = returnOnPremiumPct(summary.pnl, premiumVal, contractsVal)
      if (roi !== null) {
        tiles.push(
          <StatTile key="roi" label="Return on Premium" value={`${roi >= 0 ? '+' : ''}${roi.toFixed(1)}%`}
            valueClassName={roi >= 0 ? 'text-emerald-400' : 'text-red-400'} />
        )
      }
    }
  }

  if (partialsPending) {
    tiles.push(<StatTile key="r" label="R Multiple" value="..." />)
  } else if (!partialsFailed && summary) {
    const r = rMultiple(summary.pnl, riskAtEntry)
    if (r !== null) {
      tiles.push(
        <StatTile key="r" label="R Multiple" value={`${r >= 0 ? '+' : ''}${r.toFixed(2)}R`}
          valueClassName={r >= 0 ? 'text-emerald-400' : 'text-red-400'}
          sub={!isNaN(riskAtEntry) ? `Risked $${riskAtEntry.toFixed(2)}` : undefined} />
      )
    }
  }

  if (!isNaN(entryPriceVal)) {
    tiles.push(<StatTile key="entryPrice" label="Entry Price" value={`$${entryPriceVal.toFixed(2)}`} />)
  }

  if (tradeColumns.lotSize && trade[tradeColumns.lotSize] != null) {
    tiles.push(<StatTile key="lotSize" label="Lot Size" value={trade[tradeColumns.lotSize]} />)
  }
  if (tradeColumns.stopLossPips && trade[tradeColumns.stopLossPips] != null) {
    tiles.push(<StatTile key="slPips" label="SL Pips" value={trade[tradeColumns.stopLossPips]} />)
  }
  if (tradeColumns.takeProfitPips && trade[tradeColumns.takeProfitPips] != null) {
    tiles.push(<StatTile key="tpPips" label="TP Pips" value={trade[tradeColumns.takeProfitPips]} />)
  }

  if (partialsPending) {
    tiles.push(<StatTile key="exitPrice" label="Exit Price" value="..." />)
  } else if (!partialsFailed && summary && summary.exit_price !== null && summary.exit_price !== undefined) {
    tiles.push(
      <StatTile key="exitPrice" label="Exit Price"
        value={`$${summary.exit_price.toFixed(2)}${summary.exit_price_source === 'derived' ? ' (est.)' : ''}`} />
    )
  }

  if (tradeColumns.contracts && trade[tradeColumns.contracts] != null) {
    tiles.push(<StatTile key="contracts" label="Contracts" value={trade[tradeColumns.contracts]} />)
  }

  if (partialsPending) {
    tiles.push(<StatTile key="fees" label="Fees" value="..." />)
  } else if (!partialsFailed && summary && summary.fees !== null && summary.fees !== undefined) {
    tiles.push(<StatTile key="fees" label="Fees" value={`$${summary.fees.toFixed(2)}`} />)
  }

  const hold = holdDuration(trade[tradeColumns.entryDate], trade[tradeColumns.exitDate])
  if (hold) tiles.push(<StatTile key="hold" label="Hold Time" value={hold} />)

  if (trade[tradeColumns.exitDate]) {
    const closedDate = new Date(trade[tradeColumns.exitDate])
    if (!isNaN(closedDate.getTime())) {
      tiles.push(
        <StatTile key="closed" label="Closed"
          value={closedDate.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })} />
      )
    }
  }

  const setupFields = [
    tradeColumns.entryStockPrice && trade[tradeColumns.entryStockPrice] != null &&
      { label: 'Entry Stock Price', value: `$${parseFloat(trade[tradeColumns.entryStockPrice]).toFixed(2)}` },
    tradeColumns.slStockPrice && trade[tradeColumns.slStockPrice] != null &&
      { label: 'SL Stock Price', value: `$${parseFloat(trade[tradeColumns.slStockPrice]).toFixed(2)}` },
    tradeColumns.tpStockPrice && trade[tradeColumns.tpStockPrice] != null &&
      { label: 'TP Stock Price', value: `$${parseFloat(trade[tradeColumns.tpStockPrice]).toFixed(2)}` },
    tradeColumns.entryOrderType && trade[tradeColumns.entryOrderType] != null &&
      { label: 'Entry Order Type', value: String(trade[tradeColumns.entryOrderType]) },
    tradeColumns.entryTriggerStockPrice && trade[tradeColumns.entryTriggerStockPrice] != null &&
      { label: 'Entry Trigger Price', value: `$${parseFloat(trade[tradeColumns.entryTriggerStockPrice]).toFixed(2)}` },
    tradeColumns.quotedPremium && trade[tradeColumns.quotedPremium] != null &&
      { label: 'Quoted Premium', value: `$${parseFloat(trade[tradeColumns.quotedPremium]).toFixed(2)}` },
    tradeColumns.delta && trade[tradeColumns.delta] != null && { label: 'Delta', value: trade[tradeColumns.delta] },
    tradeColumns.gamma && trade[tradeColumns.gamma] != null && { label: 'Gamma', value: trade[tradeColumns.gamma] },
    tradeColumns.theta && trade[tradeColumns.theta] != null && { label: 'Theta', value: trade[tradeColumns.theta] },
    tradeColumns.vega && trade[tradeColumns.vega] != null && { label: 'Vega', value: trade[tradeColumns.vega] },
  ].filter(Boolean)

  const closingLegPnl = parseFloat(trade[tradeColumns.pnl]) || 0
  const partialsPnlSum = partials.reduce((s, p) => s + (parseFloat(p.pnl) || 0), 0)
  const tradeTotalPnl = closingLegPnl + partialsPnlSum

  const hasNotesSection = Boolean(tradeColumns.notes && trade[tradeColumns.notes]) || ('journal_notes' in trade)

  return (
    <div>
      <div className="flex items-center justify-between gap-4 flex-wrap mb-4">
        <button onClick={onBack} className="px-3 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors text-sm">
          ← Back to {dayLabel || 'day'}
        </button>
        <div className="flex items-center gap-1 text-slate-400">
          <button onClick={onPrev} disabled={position <= 1} aria-label="Previous trade"
            className="px-2 py-1 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors text-lg leading-none">‹</button>
          <span className="text-xs text-slate-500 w-16 text-center">{position} of {total}</span>
          <button onClick={onNext} disabled={position >= total} aria-label="Next trade"
            className="px-2 py-1 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors text-lg leading-none">›</button>
        </div>
      </div>

      <div className="mb-4">
        <h2 className="text-2xl font-bold text-white">{instrumentVal || '—'}</h2>
        {summaryLine && <p className="text-sm text-slate-400 mt-0.5">{summaryLine}</p>}
        <div className="flex flex-wrap gap-1.5 mt-2">
          {accountLabel && (
            <span className="px-2 py-0.5 rounded-full text-xs font-medium border border-zinc-700 text-slate-300">{accountLabel}</span>
          )}
          {playTypeVal && (
            <span className="px-2 py-0.5 rounded-full text-xs font-medium border border-zinc-700 text-slate-300">{playTypeVal}</span>
          )}
          {tagsStatus === 'loading' && <span className="text-xs text-slate-600">Loading tags...</span>}
          {tagsStatus === 'done' && tags.map(tag => (
            <span key={tag.id} className="px-2 py-0.5 rounded-full text-xs font-medium text-white" style={{ backgroundColor: tag.color }}>
              {tag.name}
            </span>
          ))}
        </div>
      </div>

      {chartLinkDefs.length > 0 && (
        <div className="flex flex-wrap gap-4 mb-6">
          {chartLinkDefs.map(def => renderChartLink(trade[def.urlKey], def.linkLabel, def.noLabel, def.key))}
        </div>
      )}

      {tiles.length > 0 && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
          {tiles}
        </div>
      )}

      <div className="space-y-4">
        {tables.partialExits && (
          partialsStatus === 'loading' ? (
            <p className="text-xs text-slate-500">Loading partial exits...</p>
          ) : partialsStatus === 'done' && partials.length > 0 ? (
            <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
              <p className="text-sm font-semibold text-slate-200 mb-3">Partial Exits</p>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-slate-500 border-b border-zinc-800">
                      <th className="text-left font-normal py-1 pr-2">Date</th>
                      <th className="text-right font-normal py-1 pr-2">Contracts</th>
                      <th className="text-right font-normal py-1 pr-2">Exit Price</th>
                      <th className="text-right font-normal py-1 pr-2">P&L</th>
                      <th className="text-right font-normal py-1 pr-2">Fees</th>
                      <th className="text-right font-normal py-1">Chart</th>
                    </tr>
                  </thead>
                  <tbody>
                    {partials.map(p => {
                      const pPnl = parseFloat(p.pnl) || 0
                      return (
                        <tr key={p.id} className="border-b border-zinc-900/60 last:border-b-0">
                          <td className="py-1.5 pr-2 text-slate-300">{p.exit_date ? new Date(p.exit_date).toLocaleDateString() : '—'}</td>
                          <td className="py-1.5 pr-2 text-right text-slate-300">{p.contracts_exited ?? '—'}</td>
                          <td className="py-1.5 pr-2 text-right text-slate-300">{p.exit_premium != null ? `$${parseFloat(p.exit_premium).toFixed(2)}` : '—'}</td>
                          <td className={`py-1.5 pr-2 text-right font-mono ${pPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatMoney(pPnl)}</td>
                          <td className="py-1.5 pr-2 text-right text-slate-300">{p.fees != null ? `$${parseFloat(p.fees).toFixed(2)}` : '—'}</td>
                          <td className="py-1.5 text-right">{renderChartLink(p.exit_url, 'Chart ↗', 'No chart', p.id)}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              <div className="text-xs text-slate-300 space-y-1 pt-3 mt-3 border-t border-zinc-800">
                <p>Closing leg P&L: <span className={closingLegPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}>{formatMoney(closingLegPnl)}</span></p>
                <p>Partial exits P&L: <span className={partialsPnlSum >= 0 ? 'text-emerald-400' : 'text-red-400'}>{formatMoney(partialsPnlSum)}</span></p>
                <p>Trade total: <span className={tradeTotalPnl >= 0 ? 'text-emerald-400' : 'text-red-400'}>{formatMoney(tradeTotalPnl)}</span></p>
              </div>
              <p className="text-xs text-slate-600 mt-2">The calendar day figure counts the closing leg only.</p>
            </div>
          ) : null
        )}

        {setupFields.length > 0 && (
          <details className="rounded-lg border border-zinc-800 bg-zinc-900/40">
            <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-200">Setup at Entry</summary>
            <div className="px-4 pb-4 grid grid-cols-2 gap-3">
              {setupFields.map(f => (
                <div key={f.label}>
                  <p className="text-xs text-slate-500">{f.label}</p>
                  <p className="text-sm text-slate-200">{f.value}</p>
                </div>
              ))}
            </div>
          </details>
        )}

        {checklist.tables?.logs && (
          checklistStatus === 'loading' ? (
            <p className="text-xs text-slate-500">Loading checklist...</p>
          ) : checklistStatus === 'done' && checklistLog ? (
            <details className="rounded-lg border border-zinc-800 bg-zinc-900/40">
              <summary className="cursor-pointer select-none px-4 py-3 text-sm font-semibold text-slate-200">
                Checklist at Entry — Zone: {checklistLog[checklistCols.zone] || 'N/A'}
              </summary>
              <div className="px-4 pb-4">
                <ChecklistAnswersList snapshot={checklistLog[checklistCols.answers]} />
              </div>
            </details>
          ) : null
        )}

        {hasNotesSection && (
          <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4 space-y-4">
            {tradeColumns.notes && trade[tradeColumns.notes] && (
              <div>
                <p className="text-xs text-slate-500 uppercase tracking-wide mb-1">Entry Notes</p>
                <p className="text-sm text-slate-200 whitespace-pre-wrap">{trade[tradeColumns.notes]}</p>
              </div>
            )}
            {'journal_notes' in trade && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <p className="text-xs text-slate-500 uppercase tracking-wide">
                    Self Review{trade.journal_reviewed_at ? ` — ${new Date(trade.journal_reviewed_at).toLocaleDateString()}` : ''}
                  </p>
                  {reviewDraft === undefined && (
                    trade.journal_notes && trade.journal_notes.trim() ? (
                      <button
                        onClick={() => onReviewDraftChange(id, trade.journal_notes?.trim() ? trade.journal_notes : '')}
                        className="text-xs px-2 py-1 rounded border transition-colors border-emerald-600 text-emerald-400 hover:bg-emerald-600/10"
                      >
                        Edit
                      </button>
                    ) : (
                      <button
                        onClick={() => onReviewDraftChange(id, trade.journal_notes?.trim() ? trade.journal_notes : '')}
                        className="text-xs px-2 py-1 rounded border transition-colors border-zinc-700 text-slate-400 hover:border-slate-400"
                      >
                        Write review
                      </button>
                    )
                  )}
                </div>
                {reviewDraft === undefined ? (
                  trade.journal_notes && trade.journal_notes.trim() ? (
                    <p className="text-sm text-slate-200 whitespace-pre-wrap">{trade.journal_notes}</p>
                  ) : (
                    <p className="text-sm text-slate-500">No review yet.</p>
                  )
                ) : (
                  <div>
                    <textarea
                      rows={4}
                      autoFocus
                      disabled={reviewSaving}
                      value={reviewDraft}
                      onChange={(e) => onReviewDraftChange(id, e.target.value)}
                      placeholder="What went well? What didn&apos;t? How can you do better?"
                      className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm placeholder-slate-600 focus:border-zinc-600 focus:outline-none resize-none leading-relaxed"
                    />
                    <div className="flex items-center gap-2 mt-2">
                      <button
                        onClick={handleReviewSave}
                        disabled={reviewSaving || !reviewDraft.trim()}
                        className="px-4 py-1.5 bg-white hover:bg-zinc-100 text-black text-sm font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        Save
                      </button>
                      <button
                        onClick={() => { onReviewDraftChange(id, null); setReviewError('') }}
                        disabled={reviewSaving}
                        className="px-3 py-1.5 text-sm text-slate-400 hover:text-white transition-colors"
                      >
                        Cancel
                      </button>
                      {reviewError && <p className="text-xs text-red-400">{reviewError}</p>}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const TradingCalendarView = ({ config, onBack }) => {
  const { tables, tradeColumns } = config
  const [trades, setTrades] = useState([])
  const [loading, setLoading] = useState(true)
  const [cursor, setCursor] = useState(() => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() } })
  const [selectedDay, setSelectedDay] = useState(null)
  const [selectedTradeId, setSelectedTradeId] = useState(null)
  const [reviewDrafts, setReviewDrafts] = useState({})

  const handleReviewDraftChange = (id, text) => {
    setReviewDrafts(d => {
      const next = { ...d }
      if (text === null) delete next[id]
      else next[id] = text
      return next
    })
  }

  const handleReviewSaved = (id, fields) => {
    setTrades(prev => prev.map(t => t[tradeColumns.id] === id ? { ...t, ...fields } : t))
    setReviewDrafts(d => {
      if (d[id] !== fields.journal_notes) return d
      const next = { ...d }
      delete next[id]
      return next
    })
  }

  useEffect(() => {
    (async () => {
      setLoading(true)
      const { data } = await supabase.from(tables.trades).select('*')
        .eq(tradeColumns.status, 'closed')
      setTrades((data || []).filter(t => t[tradeColumns.pnl] != null && t[tradeColumns.exitDate]))
      setLoading(false)
    })()
  }, [tables.trades, tradeColumns.status, tradeColumns.pnl, tradeColumns.exitDate])

  const byDay = useMemo(() => {
    const map = {} // 'YYYY-MM-DD' -> { pnl, count, trades: [] }
    for (const t of trades) {
      const d = new Date(t[tradeColumns.exitDate])
      if (isNaN(d)) continue
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      if (!map[key]) map[key] = { pnl: 0, count: 0, trades: [] }
      map[key].pnl += parseFloat(t[tradeColumns.pnl]) || 0
      map[key].count += 1
      map[key].trades.push(t)
    }
    for (const entry of Object.values(map)) {
      entry.trades.sort((a, b) => {
        const diff = new Date(a[tradeColumns.exitDate]) - new Date(b[tradeColumns.exitDate])
        if (diff !== 0) return diff
        const aId = String(a[tradeColumns.id] ?? '')
        const bId = String(b[tradeColumns.id] ?? '')
        return aId < bId ? -1 : aId > bId ? 1 : 0
      })
    }
    return map
  }, [trades, tradeColumns])

  const { y, m } = cursor
  const monthLabel = new Date(y, m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
  const firstWeekday = new Date(y, m, 1).getDay()
  const daysInMonth = new Date(y, m + 1, 0).getDate()

  const cells = []
  for (let i = 0; i < firstWeekday; i++) cells.push(null)
  for (let day = 1; day <= daysInMonth; day++) cells.push(day)

  const monthStats = useMemo(() => {
    let total = 0, tradingDays = 0, winDays = 0, lossDays = 0
    for (let day = 1; day <= daysInMonth; day++) {
      const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
      const entry = byDay[key]
      if (!entry) continue
      total += entry.pnl
      tradingDays += 1
      if (entry.pnl >= 0) winDays += 1
      else lossDays += 1
    }
    return { total, tradingDays, winDays, lossDays }
  }, [byDay, y, m, daysInMonth])

  const stepMonth = (delta) => {
    setCursor(prev => {
      let newM = prev.m + delta
      let newY = prev.y
      if (newM < 0) { newM = 11; newY -= 1 }
      else if (newM > 11) { newM = 0; newY += 1 }
      return { y: newY, m: newM }
    })
    setSelectedDay(null)
    setSelectedTradeId(null)
  }

  const goToday = () => {
    const d = new Date()
    setCursor({ y: d.getFullYear(), m: d.getMonth() })
    setSelectedDay(null)
    setSelectedTradeId(null)
  }

  const selectDay = (key) => {
    setSelectedDay(prev => prev === key ? null : key)
    setSelectedTradeId(null)
  }

  const weekdayLabels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

  const selectedEntry = selectedDay ? byDay[selectedDay] : null
  const openTradeIndex = (selectedTradeId && selectedEntry)
    ? selectedEntry.trades.findIndex(t => t[tradeColumns.id] === selectedTradeId)
    : -1

  const handlePrevTrade = useCallback(() => {
    if (!selectedEntry) return
    const idx = selectedEntry.trades.findIndex(t => t[tradeColumns.id] === selectedTradeId)
    if (idx > 0) setSelectedTradeId(selectedEntry.trades[idx - 1][tradeColumns.id])
  }, [selectedEntry, selectedTradeId, tradeColumns.id])

  const handleNextTrade = useCallback(() => {
    if (!selectedEntry) return
    const idx = selectedEntry.trades.findIndex(t => t[tradeColumns.id] === selectedTradeId)
    if (idx !== -1 && idx < selectedEntry.trades.length - 1) setSelectedTradeId(selectedEntry.trades[idx + 1][tradeColumns.id])
  }, [selectedEntry, selectedTradeId, tradeColumns.id])

  const prevNextRef = useRef({ onPrev: handlePrevTrade, onNext: handleNextTrade })
  useEffect(() => {
    prevNextRef.current = { onPrev: handlePrevTrade, onNext: handleNextTrade }
  }, [handlePrevTrade, handleNextTrade])

  const isTradeOpen = Boolean(selectedTradeId)
  useEffect(() => {
    if (!isTradeOpen) return
    const handleKeyDown = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const target = e.target
      const tag = target?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (target?.closest && target.closest('summary')) return
      if (e.key === 'Escape') {
        setSelectedTradeId(null)
      } else if (e.key === 'ArrowLeft') {
        prevNextRef.current.onPrev()
      } else if (e.key === 'ArrowRight') {
        prevNextRef.current.onNext()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [isTradeOpen])

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-4xl mx-auto">
        <h1 className="text-3xl font-bold mb-8">Trading Calendar</h1>

        {loading ? <p className="text-slate-400">Loading trades...</p> : (
          <>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <button onClick={() => stepMonth(-1)} className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded text-slate-300">‹</button>
                <h2 className="text-xl font-semibold w-48 text-center">{monthLabel}</h2>
                <button onClick={() => stepMonth(1)} className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded text-slate-300">›</button>
              </div>
              <button onClick={goToday} className="px-3 py-1.5 bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 rounded text-xs text-slate-400">Today</button>
            </div>

            <div className="grid grid-cols-4 gap-4 mb-6">
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-xs text-slate-400 mb-1">Month P&L</p>
                <p className={`text-xl font-bold ${monthStats.total >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                  {monthStats.total >= 0 ? '+' : '-'}${Math.abs(monthStats.total).toFixed(2)}
                </p>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-xs text-slate-400 mb-1">Trading Days</p>
                <p className="text-xl font-bold text-slate-100">{monthStats.tradingDays}</p>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-xs text-slate-400 mb-1">Win Days</p>
                <p className="text-xl font-bold text-emerald-400">{monthStats.winDays}</p>
              </div>
              <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                <p className="text-xs text-slate-400 mb-1">Loss Days</p>
                <p className="text-xl font-bold text-red-400">{monthStats.lossDays}</p>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1 mb-2">
              {weekdayLabels.map(w => (
                <div key={w} className="text-center text-xs text-slate-500 font-medium py-1">{w}</div>
              ))}
            </div>
            <div className="grid grid-cols-7 gap-1">
              {cells.map((day, i) => {
                if (day === null) return <div key={`blank-${i}`} className="aspect-square rounded-lg" />
                const key = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
                const entry = byDay[key]
                const isProfit = entry && entry.pnl >= 0
                const bg = entry ? (isProfit ? 'bg-emerald-500/15 border-emerald-500/40' : 'bg-red-500/15 border-red-500/40') : 'bg-zinc-950 border-zinc-800/60'
                return (
                  <button
                    key={key}
                    onClick={() => entry && selectDay(key)}
                    className={`aspect-square rounded-lg border p-1.5 flex flex-col items-start text-left ${bg} ${entry ? 'cursor-pointer hover:border-zinc-600' : 'cursor-default'} ${selectedDay === key ? 'ring-1 ring-slate-400' : ''}`}
                  >
                    <span className="text-xs text-slate-500">{day}</span>
                    {entry && (
                      <>
                        <span className={`text-xs font-mono font-semibold mt-auto ${isProfit ? 'text-emerald-400' : 'text-red-400'}`}>
                          {isProfit ? '+' : '-'}${Math.abs(entry.pnl).toFixed(0)}
                        </span>
                        <span className="text-[10px] text-slate-600">{entry.count} trade{entry.count !== 1 ? 's' : ''}</span>
                      </>
                    )}
                  </button>
                )
              })}
            </div>

            {selectedEntry && (
              <div className="mt-6 bg-zinc-900 border border-zinc-800 rounded-lg p-4">
                {openTradeIndex === -1 ? (
                  <>
                    <p className="text-sm font-semibold text-slate-300 mb-2">{selectedDay} — {selectedEntry.count} closed trade{selectedEntry.count !== 1 ? 's' : ''}</p>
                    <div className="space-y-1">
                      {selectedEntry.trades.map(t => {
                        const pnl = parseFloat(t[tradeColumns.pnl]) || 0
                        const tId = t[tradeColumns.id]
                        let contractLabel = null
                        if (tradeColumns.strike && tradeColumns.optionType && tradeColumns.expiry) {
                          const strike = t[tradeColumns.strike]
                          const optType = t[tradeColumns.optionType]
                          const expiryShort = formatDateOnly(t[tradeColumns.expiry])?.slice(0, 5)
                          if (strike != null && optType && expiryShort) {
                            contractLabel = `${strike} ${String(optType)[0].toUpperCase()} ${expiryShort}`
                          }
                        }
                        return (
                          <button
                            key={tId}
                            onClick={() => setSelectedTradeId(tId)}
                            aria-label={`Review ${t[tradeColumns.instrument] || 'trade'} trade`}
                            className="w-full flex items-center justify-between text-xs py-1.5 border-t border-zinc-800/60 first:border-t-0 hover:bg-zinc-800/40 transition-colors text-left"
                          >
                            <span className="text-slate-300">
                              {t[tradeColumns.instrument] || '—'}
                              {contractLabel && <span className="text-slate-500 ml-1.5">{contractLabel}</span>}
                            </span>
                            <span className="flex items-center gap-2">
                              <span className={`font-mono ${pnl >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                                {pnl >= 0 ? '+' : '-'}${Math.abs(pnl).toFixed(2)}
                              </span>
                              <span className="text-slate-600">›</span>
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </>
                ) : (
                  <TradeReviewPanel
                    key={selectedTradeId}
                    trade={selectedEntry.trades[openTradeIndex]}
                    config={config}
                    position={openTradeIndex + 1}
                    total={selectedEntry.trades.length}
                    onBack={() => setSelectedTradeId(null)}
                    onPrev={handlePrevTrade}
                    onNext={handleNextTrade}
                    reviewDraft={reviewDrafts[selectedTradeId]}
                    onReviewDraftChange={handleReviewDraftChange}
                    onReviewSaved={handleReviewSaved}
                  />
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const FuturesPositionSizer = ({ config, onBack }) => {
  const [mode, setMode] = useState('stopFromContracts')
  const [currentBalance, setCurrentBalance] = useState(0)
  const [loading, setLoading] = useState(true)
  const [contracts, setContracts] = useState('')
  const [riskPercent, setRiskPercent] = useState('1')
  const [dollarPerTick, setDollarPerTick] = useState('')
  const [stopLossTicks, setStopLossTicks] = useState('')
  const [selectedPreset, setSelectedPreset] = useState('')
  const [result, setResult] = useState(null)

  const { tables, balanceColumns, labels, tickPresets = [] } = config

  useEffect(() => {
    const loadBalance = async () => {
      setLoading(true)
      try {
        const { data, error } = await supabase
          .from(tables.balance)
          .select('*')
          .order(balanceColumns.createdAt, { ascending: false })
          .limit(1)
        if (error) throw error
        const latest = data?.[0]
        setCurrentBalance(latest ? parseFloat(latest[balanceColumns.balance]) || 0 : 0)
      } catch (err) {
        console.error('Error loading balance:', err.message)
      }
      setLoading(false)
    }
    loadBalance()
  }, [tables.balance, balanceColumns.createdAt, balanceColumns.balance])

  const handlePresetChange = (presetSymbol) => {
    setSelectedPreset(presetSymbol)
    const preset = tickPresets.find(p => p.symbol === presetSymbol)
    if (preset) {
      setDollarPerTick(preset.dollarPerTick.toString())
    }
  }

  useEffect(() => {
    const balance = currentBalance
    const risk = parseFloat(riskPercent) / 100
    const tickValue = parseFloat(dollarPerTick)

    if (mode === 'stopFromContracts') {
      const numContracts = parseInt(contracts)
      if (!balance || !risk || !tickValue || !numContracts || numContracts <= 0) {
        setResult(null)
        return
      }
      const riskDollars = balance * risk
      const maxStopTicks = Math.floor(riskDollars / (tickValue * numContracts))
      const actualRiskDollars = maxStopTicks * tickValue * numContracts
      setResult({
        type: 'stopFromContracts',
        maxStopTicks,
        riskDollars: actualRiskDollars,
        riskPercent: (actualRiskDollars / balance) * 100,
        contracts: numContracts
      })
    } else {
      const stopTicks = parseInt(stopLossTicks)
      if (!balance || !risk || !tickValue || !stopTicks || stopTicks <= 0) {
        setResult(null)
        return
      }
      const riskDollars = balance * risk
      const maxContracts = Math.floor(riskDollars / (tickValue * stopTicks))
      const actualRiskDollars = maxContracts * tickValue * stopTicks
      setResult({
        type: 'contractsFromStop',
        maxContracts,
        riskDollars: actualRiskDollars,
        riskPercent: (actualRiskDollars / balance) * 100,
        stopTicks
      })
    }
  }, [contracts, riskPercent, dollarPerTick, stopLossTicks, mode, currentBalance])

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button
        onClick={onBack}
        className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors"
      >
        ← Back to Menu
      </button>

      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-2">{labels.positionSizerButton || 'Position Sizing Calculator'}</h1>
        <p className="text-slate-400 mb-8">Calculate optimal position size or maximum stop loss based on your risk parameters.</p>

        <div className="bg-zinc-900 border border-zinc-800 p-4 rounded-lg mb-6">
          <div className="flex justify-between items-center">
            <span className="text-slate-400">{labels.balanceHeroLabel || 'Account Balance:'}</span>
            {loading ? (
              <span className="text-slate-400">Loading...</span>
            ) : (
              <span className="text-2xl font-bold text-emerald-400">${currentBalance.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
            )}
          </div>
        </div>

        <div className="flex gap-2 mb-6">
          <button
            onClick={() => setMode('stopFromContracts')}
            className={`flex-1 px-4 py-3 rounded-lg border transition-colors ${
              mode === 'stopFromContracts'
                ? 'bg-white text-black border-white'
                : 'bg-zinc-900 text-slate-300 border-zinc-800 hover:border-zinc-700'
            }`}
          >
            <div className="font-semibold">Calculate Max Stop</div>
            <div className="text-xs opacity-80">Given # of contracts</div>
          </button>
          <button
            onClick={() => setMode('contractsFromStop')}
            className={`flex-1 px-4 py-3 rounded-lg border transition-colors ${
              mode === 'contractsFromStop'
                ? 'bg-white text-black border-white'
                : 'bg-zinc-900 text-slate-300 border-zinc-800 hover:border-zinc-700'
            }`}
          >
            <div className="font-semibold">Calculate Max Contracts</div>
            <div className="text-xs opacity-80">Given stop loss ticks</div>
          </button>
        </div>

        <div className="bg-zinc-900 border border-zinc-800 p-6 rounded-lg space-y-4">
          <div className="mb-4">
            <label className="block text-sm font-medium mb-2 text-slate-300">Risk Percentage (%)</label>
            <div className="flex gap-2 mb-2">
              {['0.25', '0.5', '1', '2'].map(pct => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => setRiskPercent(pct)}
                  className={`px-3 py-1 rounded text-sm border transition-colors ${
                    riskPercent === pct
                      ? 'bg-white text-black border-white'
                      : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'
                  }`}
                >
                  {pct}%
                </button>
              ))}
            </div>
            <input
              type="number"
              step="0.01"
              value={riskPercent}
              onChange={(e) => setRiskPercent(e.target.value)}
              className="w-full p-3 bg-zinc-950 border border-zinc-700 rounded-lg text-slate-100 focus:border-amber-500 focus:outline-none"
              placeholder="Enter custom %"
            />
          </div>

          {tickPresets.length > 0 && (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-slate-300">Quick Select Instrument</label>
              <div className="flex flex-wrap gap-2">
                {tickPresets.map(preset => (
                  <button
                    key={preset.symbol}
                    type="button"
                    onClick={() => handlePresetChange(preset.symbol)}
                    className={`px-3 py-2 rounded text-sm border transition-colors ${
                      selectedPreset === preset.symbol
                        ? 'bg-white text-black border-white'
                        : 'bg-zinc-800 text-slate-300 border-zinc-700 hover:border-slate-500'
                    }`}
                  >
                    <div className="font-semibold">{preset.symbol}</div>
                    <div className="text-xs opacity-80">${preset.dollarPerTick}/tick</div>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mb-4">
            <label className="block text-sm font-medium mb-2 text-slate-300">{labels.dollarPerTickLabel || 'Dollar per Tick ($)'}</label>
            <input
              type="number"
              step="0.01"
              value={dollarPerTick}
              onChange={(e) => { setDollarPerTick(e.target.value); setSelectedPreset(''); }}
              className="w-full p-3 bg-zinc-950 border border-zinc-700 rounded-lg text-slate-100 focus:border-amber-500 focus:outline-none"
              placeholder="e.g., 12.50 for ES"
            />
          </div>

          {mode === 'stopFromContracts' ? (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-slate-300">{labels.contractsLabel || 'Number of Contracts'}</label>
              <input
                type="number"
                step="1"
                value={contracts}
                onChange={(e) => setContracts(e.target.value)}
                className="w-full p-3 bg-zinc-950 border border-zinc-700 rounded-lg text-slate-100 focus:border-amber-500 focus:outline-none"
                placeholder="e.g., 2"
              />
            </div>
          ) : (
            <div className="mb-4">
              <label className="block text-sm font-medium mb-2 text-slate-300">{labels.stopLossTicksLabel || 'Stop Loss (Ticks)'}</label>
              <input
                type="number"
                step="1"
                value={stopLossTicks}
                onChange={(e) => setStopLossTicks(e.target.value)}
                className="w-full p-3 bg-zinc-950 border border-zinc-700 rounded-lg text-slate-100 focus:border-amber-500 focus:outline-none"
                placeholder="e.g., 10"
              />
            </div>
          )}
        </div>

        {result && (
          <div className="mt-6 bg-zinc-950 border border-amber-500/30 p-6 rounded-lg">
            <h3 className="text-xl font-bold text-amber-300 mb-4">Calculation Result</h3>

            {result.type === 'stopFromContracts' ? (
              <div className="space-y-3">
                <div className="flex justify-between items-center p-3 bg-zinc-900 rounded-lg">
                  <span className="text-slate-300">Maximum Stop Loss:</span>
                  <span className="text-3xl font-bold text-emerald-400">{result.maxStopTicks} ticks</span>
                </div>
                <div className="flex justify-between items-center p-3 bg-zinc-900/50 rounded-lg">
                  <span className="text-slate-400">Risk Amount:</span>
                  <span className="text-lg font-semibold text-slate-100">${result.riskDollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center p-3 bg-zinc-900/50 rounded-lg">
                  <span className="text-slate-400">Actual Risk %:</span>
                  <span className="text-lg font-semibold text-slate-100">{result.riskPercent.toFixed(3)}%</span>
                </div>
                <p className="text-sm text-slate-500 mt-4">
                  With {result.contracts} contract(s), you can risk up to {result.maxStopTicks} ticks before exceeding your risk limit.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex justify-between items-center p-3 bg-zinc-900 rounded-lg">
                  <span className="text-slate-300">Maximum Contracts:</span>
                  <span className="text-3xl font-bold text-emerald-400">{result.maxContracts}</span>
                </div>
                <div className="flex justify-between items-center p-3 bg-zinc-900/50 rounded-lg">
                  <span className="text-slate-400">Risk Amount:</span>
                  <span className="text-lg font-semibold text-slate-100">${result.riskDollars.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center p-3 bg-zinc-900/50 rounded-lg">
                  <span className="text-slate-400">Actual Risk %:</span>
                  <span className="text-lg font-semibold text-slate-100">{result.riskPercent.toFixed(3)}%</span>
                </div>
                <p className="text-sm text-slate-500 mt-4">
                  With a {result.stopTicks}-tick stop, you can trade up to {result.maxContracts} contract(s) within your risk limit.
                </p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const WeeklyReviewView = ({ config, onBack }) => {
  const { tables, tradeColumns } = config

  const [weekOffset, setWeekOffset] = useState(0)
  const { from, to } = useMemo(() => getWeekBounds(weekOffset), [weekOffset])

  const weekLabel = useMemo(() => {
    const fmt = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    return `${fmt(from)} – ${fmt(to)}`
  }, [from, to])

  const weekRelLabel = weekOffset === 0 ? 'Last week' : weekOffset === 1 ? 'This week' : `${Math.abs(weekOffset)} weeks ago`

  const [trades, setTrades] = useState([])
  const [notes, setNotes] = useState({})
  const [saving, setSaving] = useState({})
  const [saved, setSaved] = useState({})
  const [saveErrors, setSaveErrors] = useState({})
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      setSaved({})
      const { data } = await supabase
        .from(tables.trades)
        .select('*')
        .eq(tradeColumns.status, 'closed')
        .gte(tradeColumns.exitDate, from.toISOString())
        .lte(tradeColumns.exitDate, to.toISOString())
        .order(tradeColumns.exitDate, { ascending: true })
      const rows = data || []
      setTrades(rows)
      const init = {}
      rows.forEach(t => { init[t[tradeColumns.id]] = t.journal_notes || '' })
      setNotes(init)
      setLoading(false)
    }
    load()
  }, [tables.trades, tradeColumns.status, tradeColumns.exitDate, tradeColumns.id, from, to])

  const handleSave = async (id) => {
    setSaving(s => ({ ...s, [id]: true }))
    setSaveErrors(s => ({ ...s, [id]: '' }))
    const { error } = await saveSelfReview(supabase, tables.trades, tradeColumns.id, id, notes[id])
    setSaving(s => ({ ...s, [id]: false }))
    if (error) { setSaveErrors(s => ({ ...s, [id]: error.message })); return }
    setSaved(s => ({ ...s, [id]: true }))
  }

  const reviewedCount = Object.entries(saved).filter(([, v]) => v).length +
    trades.filter(t => t.journal_notes?.trim() && !saved[t[tradeColumns.id]]).length
  const allDone = trades.length > 0 && reviewedCount >= trades.length

  if (loading) return (
    <div className="min-h-screen bg-black text-slate-100 flex items-center justify-center">
      <p className="text-slate-400">Loading trades...</p>
    </div>
  )

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-3xl mx-auto">
        <div className="flex items-start justify-between mb-8 gap-4 flex-wrap">
          <div>
            <h1 className="text-3xl font-bold mb-1">Weekly Review</h1>
            <div className="flex items-center gap-3 mt-1">
              <button onClick={() => setWeekOffset(o => o - 1)}
                className="px-2 py-1 text-slate-500 hover:text-white transition-colors text-lg leading-none">&#8592;</button>
              <div className="text-center">
                <p className="text-slate-400 text-sm">{weekLabel}</p>
                <p className="text-xs text-slate-500">{weekRelLabel}</p>
              </div>
              <button onClick={() => setWeekOffset(o => o + 1)}
                disabled={weekOffset >= 1}
                className="px-2 py-1 text-slate-500 hover:text-white disabled:opacity-30 disabled:cursor-not-allowed transition-colors text-lg leading-none">&#8594;</button>
            </div>
          </div>
          {trades.length > 0 && (
            <span className={`px-3 py-1.5 rounded-full text-sm font-medium border ${allDone ? 'bg-emerald-900/30 text-emerald-400 border-emerald-700' : 'bg-amber-900/20 text-amber-400 border-amber-700/50'}`}>
              {reviewedCount} / {trades.length} reviewed
            </span>
          )}
        </div>

        {allDone && (
          <div className="mb-6 p-4 bg-emerald-900/20 border border-emerald-700 rounded-lg text-emerald-300 text-sm font-medium">
            Week complete — you&apos;re clear to trade next week.
          </div>
        )}

        {trades.length === 0 ? (
          <div className="bg-zinc-950 border border-zinc-900 rounded-xl p-8 text-center">
            <p className="text-slate-400">No closed trades that week. Nothing to review.</p>
          </div>
        ) : (
          <div className="space-y-6">
            {trades.map(trade => {
              const id = trade[tradeColumns.id]
              const instrument = trade[tradeColumns.instrument] || '—'
              const direction = (trade[tradeColumns.direction] || '').toUpperCase()
              const pnl = trade[tradeColumns.pnl]
              const exitDateStr = trade[tradeColumns.exitDate] ? new Date(trade[tradeColumns.exitDate]).toLocaleDateString() : '—'
              const entryUrl = tradeColumns.entryUrl ? trade[tradeColumns.entryUrl] : null
              const forecastUrl = tradeColumns.forecastUrl ? trade[tradeColumns.forecastUrl] : null
              const exitUrl = tradeColumns.exitUrl ? trade[tradeColumns.exitUrl] : null
              const isSaved = saved[id] || (trade.journal_notes?.trim() && !saved[id] === false)
              const noteValue = notes[id] ?? ''
              const hasNote = noteValue.trim().length > 0

              return (
                <div key={id} className="bg-zinc-950 border border-zinc-900 rounded-xl p-6">
                  <div className="flex items-start justify-between mb-4 gap-3 flex-wrap">
                    <div>
                      <div className="flex items-center gap-2 mb-1">
                        <span className="text-lg font-bold text-white">{instrument}</span>
                        <span className="text-sm text-slate-400">{direction}</span>
                        {saved[id] && <span className="text-xs text-emerald-400 font-medium">✓ Reviewed</span>}
                        {!saved[id] && trade.journal_notes?.trim() && <span className="text-xs text-emerald-400 font-medium">✓ Previously reviewed</span>}
                      </div>
                      <p className="text-xs text-slate-500">Closed {exitDateStr}</p>
                    </div>
                    <div className="text-right">
                      {pnl !== null && pnl !== undefined && (
                        <p className={`text-xl font-bold ${parseFloat(pnl) >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                          {parseFloat(pnl) >= 0 ? '+' : ''}${parseFloat(pnl).toFixed(2)}
                        </p>
                      )}
                    </div>
                  </div>

                  {(tradeColumns.entryPrice || tradeColumns.lotSize || tradeColumns.premium || tradeColumns.contracts) && (
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400 mb-3">
                      {tradeColumns.entryPrice && trade[tradeColumns.entryPrice] != null && (
                        <span>Entry: <span className="text-slate-200">{trade[tradeColumns.entryPrice]}</span></span>
                      )}
                      {tradeColumns.lotSize && trade[tradeColumns.lotSize] != null && (
                        <span>Lot: <span className="text-slate-200">{trade[tradeColumns.lotSize]}</span></span>
                      )}
                      {tradeColumns.stopLossPips && trade[tradeColumns.stopLossPips] != null && (
                        <span>SL: <span className="text-slate-200">{trade[tradeColumns.stopLossPips]}p</span></span>
                      )}
                      {tradeColumns.takeProfitPips && trade[tradeColumns.takeProfitPips] != null && (
                        <span>TP: <span className="text-slate-200">{trade[tradeColumns.takeProfitPips]}p</span></span>
                      )}
                      {tradeColumns.premium && trade[tradeColumns.premium] != null && (
                        <span>Premium: <span className="text-slate-200">${trade[tradeColumns.premium]}</span></span>
                      )}
                      {tradeColumns.contracts && trade[tradeColumns.contracts] != null && (
                        <span>Contracts: <span className="text-slate-200">{trade[tradeColumns.contracts]}</span></span>
                      )}
                      {tradeColumns.strike && trade[tradeColumns.strike] != null && (
                        <span>Strike: <span className="text-slate-200">${trade[tradeColumns.strike]}</span></span>
                      )}
                    </div>
                  )}

                  {(entryUrl || forecastUrl || exitUrl) && (
                    <div className="flex gap-3 mb-4">
                      {forecastUrl && <a href={forecastUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-400 hover:text-emerald-400 underline transition-colors">Forecast ↗</a>}
                      {entryUrl && <a href={entryUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-400 hover:text-emerald-400 underline transition-colors">Entry Chart ↗</a>}
                      {exitUrl && <a href={exitUrl} target="_blank" rel="noopener noreferrer" className="text-xs text-slate-400 hover:text-emerald-400 underline transition-colors">Exit Chart ↗</a>}
                    </div>
                  )}

                  <div className="border-t border-zinc-800 pt-4">
                    <label className="block text-xs text-slate-500 mb-2 uppercase tracking-wide">Self Review</label>
                    <textarea
                      value={noteValue}
                      onChange={e => setNotes(n => ({ ...n, [id]: e.target.value }))}
                      placeholder="What went well? What didn't? How can you do better?"
                      rows={4}
                      className="w-full p-3 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm placeholder-slate-600 focus:border-zinc-600 focus:outline-none resize-none leading-relaxed"
                    />
                    <div className="flex items-center gap-3 mt-2">
                      <button
                        onClick={() => handleSave(id)}
                        disabled={saving[id] || !hasNote}
                        className="px-4 py-1.5 bg-brand-600 hover:bg-brand-500 text-white text-sm font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                      >
                        {saving[id] ? 'Saving...' : 'Save Note'}
                      </button>
                      {saved[id] && <span className="text-xs text-emerald-400">✓ Saved</span>}
                      {saveErrors[id] && <span className="text-xs text-red-400">{saveErrors[id]}</span>}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Next Week Forecast: the 5-6 ideas for the coming week. Rows marked
// "approved" are picked up by the Telegram/X publisher.
// ---------------------------------------------------------------------------
const getNextWeekStart = (offset = 0) => {
  const d = new Date()
  const day = d.getDay() // 0=Sun
  const daysToNextMon = ((8 - day) % 7) || 7
  d.setDate(d.getDate() + daysToNextMon + offset * 7)
  const y = d.getFullYear(), m = String(d.getMonth() + 1).padStart(2, '0'), dd = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${dd}`
}

const EMPTY_FORECAST = { ticker: '', bias: 'bullish', option_idea: '', tradingview_url: '', entry_price: '', tp_price: '', sl_price: '', commentary: '' }
const MAX_FORECASTS = 6

const ForecastView = ({ onBack }) => {
  const [weekOffset, setWeekOffset] = useState(0)
  const weekStart = useMemo(() => getNextWeekStart(weekOffset), [weekOffset])
  const weekLabel = useMemo(() => {
    const mon = new Date(weekStart + 'T00:00:00'); const fri = new Date(mon); fri.setDate(mon.getDate() + 4)
    const f = d => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    return `${f(mon)} – ${f(fri)}`
  }, [weekStart])

  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState({})
  const [msg, setMsg] = useState({})

  const load = useCallback(async () => {
    setLoading(true)
    const { data, error } = await supabase.from('weekly_forecasts').select('*').eq('week_start', weekStart).order('sort_order').order('created_at')
    if (error) setMsg({ _page: `Could not load: ${error.message}` })
    else setMsg({})
    setRows((data || []).map(r => ({ ...r, entry_price: r.entry_price ?? '', tp_price: r.tp_price ?? '', sl_price: r.sl_price ?? '', option_idea: r.option_idea ?? '', tradingview_url: r.tradingview_url ?? '', commentary: r.commentary ?? '' })))
    setLoading(false)
  }, [weekStart])
  useEffect(() => { load() }, [load])

  const setField = (key, field, value) => setRows(rs => rs.map(r => (r._key ?? r.id) === key ? { ...r, [field]: value } : r))
  const addRow = () => setRows(rs => [...rs, { ...EMPTY_FORECAST, _key: `new-${Date.now()}`, status: 'draft', sort_order: rs.length }])

  const num = v => (v === '' || v == null ? null : Number(v))
  const save = async (row, nextStatus) => {
    const key = row._key ?? row.id
    if (!row.ticker.trim()) { setMsg(m => ({ ...m, [key]: 'Ticker is required.' })); return }
    for (const f of ['entry_price', 'tp_price', 'sl_price']) {
      if (row[f] !== '' && Number.isNaN(Number(row[f]))) { setMsg(m => ({ ...m, [key]: `${f.replace('_price', '').toUpperCase()} must be a number.` })); return }
    }
    if (row.tradingview_url.trim() && !/^https:\/\/(www\.)?tradingview\.com\//i.test(row.tradingview_url.trim())) {
      setMsg(m => ({ ...m, [key]: 'Chart link should be a tradingview.com URL.' })); return
    }
    setBusy(b => ({ ...b, [key]: true }))
    const payload = {
      week_start: weekStart, sort_order: row.sort_order ?? 0,
      ticker: row.ticker.trim().toUpperCase(), bias: row.bias,
      option_idea: row.option_idea.trim() || null, tradingview_url: row.tradingview_url.trim() || null,
      entry_price: num(row.entry_price), tp_price: num(row.tp_price), sl_price: num(row.sl_price),
      commentary: row.commentary.trim() || null,
      status: nextStatus ?? row.status ?? 'draft', updated_at: new Date().toISOString(),
    }
    const { error } = row.id
      ? await supabase.from('weekly_forecasts').update(payload).eq('id', row.id)
      : await supabase.from('weekly_forecasts').insert(payload)
    setBusy(b => ({ ...b, [key]: false }))
    if (error) { setMsg(m => ({ ...m, [key]: `Save failed: ${error.message}` })); return }
    await load()
  }
  const remove = async (row) => {
    const key = row._key ?? row.id
    if (!row.id) { setRows(rs => rs.filter(r => r._key !== key)); return }
    if (!window.confirm(`Delete the ${row.ticker} idea?`)) return
    const { error } = await supabase.from('weekly_forecasts').delete().eq('id', row.id)
    if (error) { setMsg(m => ({ ...m, [key]: `Delete failed: ${error.message}` })); return }
    await load()
  }

  const inputCls = 'w-full p-2 bg-zinc-900 border border-zinc-800 rounded-lg text-slate-100 text-sm placeholder-slate-600 focus:border-zinc-600 focus:outline-none'
  const lbl = 'block text-xs text-slate-500 mb-1 uppercase tracking-wide'

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-3xl mx-auto">
        <h1 className="text-3xl font-bold mb-1">Next Week Forecast</h1>
        <div className="flex items-center gap-3 mt-1 mb-2">
          <button onClick={() => setWeekOffset(o => Math.max(o - 1, -4))} className="px-2 py-1 text-slate-500 hover:text-white text-lg leading-none">&#8592;</button>
          <div className="text-center">
            <p className="text-slate-400 text-sm">{weekLabel}</p>
            <p className="text-xs text-slate-500">{weekOffset === 0 ? 'Upcoming week' : weekOffset > 0 ? `${weekOffset} week(s) ahead` : `${-weekOffset} week(s) earlier`}</p>
          </div>
          <button onClick={() => setWeekOffset(o => Math.min(o + 1, 2))} className="px-2 py-1 text-slate-500 hover:text-white text-lg leading-none">&#8594;</button>
        </div>
        <p className="text-xs text-slate-500 mb-6">Prices are for the underlying stock. <span className="text-amber-400">Draft</span> ideas stay private. <span className="text-emerald-400">Approved</span> ideas are picked up by the Telegram/X publisher.</p>
        {msg._page && <p className="mb-4 text-sm text-red-400">{msg._page}</p>}

        {loading ? <p className="text-slate-400">Loading...</p> : (
          <div className="space-y-5">
            {rows.length === 0 && <div className="bg-zinc-950 border border-zinc-900 rounded-xl p-8 text-center text-slate-400">No ideas yet for this week.</div>}
            {rows.map((r, i) => {
              const key = r._key ?? r.id
              const approved = r.status === 'approved'
              return (
                <div key={key} className="bg-zinc-950 border border-zinc-900 rounded-xl p-5">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm text-slate-400">Idea {i + 1}</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full border ${approved ? 'text-emerald-400 border-emerald-700 bg-emerald-900/20' : 'text-amber-400 border-amber-700/50 bg-amber-900/20'}`}>
                      {approved ? (r.published_telegram_at ? 'Approved · posted' : 'Approved') : 'Draft'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                    <div><label className={lbl}>Ticker</label><input className={inputCls} value={r.ticker} onChange={e => setField(key, 'ticker', e.target.value)} placeholder="QQQ" /></div>
                    <div><label className={lbl}>Bias</label>
                      <select className={inputCls} value={r.bias} onChange={e => setField(key, 'bias', e.target.value)}>
                        <option value="bullish">Bullish</option><option value="bearish">Bearish</option><option value="neutral">Neutral</option>
                      </select></div>
                    <div className="col-span-2"><label className={lbl}>Option idea (optional)</label><input className={inputCls} value={r.option_idea} onChange={e => setField(key, 'option_idea', e.target.value)} placeholder="640 put, Dec 24" /></div>
                  </div>
                  <div className="grid grid-cols-3 gap-3 mb-3">
                    <div><label className={lbl}>Entry</label><input className={inputCls} inputMode="decimal" value={r.entry_price} onChange={e => setField(key, 'entry_price', e.target.value)} /></div>
                    <div><label className={lbl}>Take profit</label><input className={inputCls} inputMode="decimal" value={r.tp_price} onChange={e => setField(key, 'tp_price', e.target.value)} /></div>
                    <div><label className={lbl}>Stop loss</label><input className={inputCls} inputMode="decimal" value={r.sl_price} onChange={e => setField(key, 'sl_price', e.target.value)} /></div>
                  </div>
                  <div className="mb-3"><label className={lbl}>TradingView link</label><input className={inputCls} value={r.tradingview_url} onChange={e => setField(key, 'tradingview_url', e.target.value)} placeholder="https://www.tradingview.com/x/..." /></div>
                  <div className="mb-3"><label className={lbl}>Why I see it this way</label>
                    <textarea rows={3} className={inputCls + ' resize-none leading-relaxed'} value={r.commentary} onChange={e => setField(key, 'commentary', e.target.value)} /></div>
                  <div className="flex items-center gap-3 flex-wrap">
                    <button disabled={busy[key]} onClick={() => save(r, r.status)} className="px-4 py-1.5 bg-brand-600 hover:bg-brand-500 text-white text-sm font-semibold rounded-lg disabled:opacity-40">{busy[key] ? 'Saving...' : 'Save'}</button>
                    {approved
                      ? <button disabled={busy[key]} onClick={() => save(r, 'draft')} className="px-4 py-1.5 bg-zinc-800 hover:bg-zinc-700 text-slate-200 text-sm rounded-lg border border-zinc-700">Move back to draft</button>
                      : <button disabled={busy[key]} onClick={() => save(r, 'approved')} className="px-4 py-1.5 bg-brand-600 hover:bg-brand-500 text-white text-sm font-semibold rounded-lg disabled:opacity-40">Save &amp; approve</button>}
                    <button onClick={() => remove(r)} className="ml-auto text-xs text-slate-500 hover:text-red-400">Delete</button>
                  </div>
                  {approved && r.published_telegram_at && <p className="mt-2 text-xs text-amber-400">Already posted. Editing now will not change what was sent.</p>}
                  {msg[key] && <p className="mt-2 text-sm text-red-400">{msg[key]}</p>}
                </div>
              )
            })}
            {rows.length < MAX_FORECASTS && (
              <button onClick={addRow} className="w-full py-3 rounded-xl border border-dashed border-zinc-700 text-slate-400 hover:text-white hover:border-zinc-500 text-sm">+ Add idea ({rows.length}/{MAX_FORECASTS})</button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const DailyJournalView = ({ onBack }) => {
  const today = new Date().toISOString().split('T')[0]
  const displayDate = new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })
  const [entry, setEntry] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [showHistory, setShowHistory] = useState(false)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)

  useEffect(() => {
    const load = async () => {
      const { data } = await supabase.from('daily_journal_entries').select('content').eq('date', today).single()
      if (data) setEntry(data.content || '')
    }
    load()
  }, [today])

  const handleSave = async () => {
    if (!entry.trim()) return
    setSaving(true)
    setSaveMessage('')
    try {
      const { error } = await supabase.from('daily_journal_entries').upsert(
        { date: today, content: entry, updated_at: new Date().toISOString() },
        { onConflict: 'date' }
      )
      if (error) throw error
      setSaveMessage('Saved!')
      setTimeout(() => setSaveMessage(''), 3000)
    } catch (err) {
      setSaveMessage(`Error: ${err.message}`)
    }
    setSaving(false)
  }

  const handleToggleHistory = async () => {
    if (!showHistory && history.length === 0) {
      setHistoryLoading(true)
      const { data } = await supabase.from('daily_journal_entries').select('date, content').order('date', { ascending: false }).limit(60)
      setHistory(data || [])
      setHistoryLoading(false)
    }
    setShowHistory(prev => !prev)
  }

  return (
    <div className="min-h-screen bg-black text-slate-100 p-8">
      <button onClick={onBack} className="mb-6 px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded border border-zinc-700 transition-colors">← Back to Menu</button>
      <div className="max-w-2xl mx-auto">
        <h1 className="text-3xl font-bold mb-1">Daily Journal</h1>
        <p className="text-slate-400 text-sm mb-6">{displayDate}</p>

        <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-6 mb-4">
          <textarea
            value={entry}
            onChange={e => setEntry(e.target.value)}
            placeholder="How are you feeling today? What are you looking to accomplish? Any key levels or setups on your radar?"
            rows={8}
            className="w-full bg-transparent border-none outline-none text-slate-100 placeholder-slate-600 resize-none text-sm leading-relaxed"
          />
        </div>

        <div className="flex items-center gap-4 mb-8">
          <button
            onClick={handleSave}
            disabled={saving || !entry.trim()}
            className="px-6 py-2 bg-brand-600 hover:bg-brand-500 text-white font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            {saving ? 'Saving...' : 'Save Entry'}
          </button>
          {saveMessage && (
            <span className={`text-sm ${saveMessage.startsWith('Error') ? 'text-red-400' : 'text-emerald-400'}`}>{saveMessage}</span>
          )}
          <button
            onClick={handleToggleHistory}
            className="ml-auto text-sm text-slate-400 hover:text-slate-200 transition-colors"
          >
            {showHistory ? 'Hide Journal ▲' : 'View Journal ▾'}
          </button>
        </div>

        {showHistory && (
          <div className="space-y-4">
            {historyLoading ? (
              <p className="text-slate-400 text-sm">Loading...</p>
            ) : history.length === 0 ? (
              <p className="text-slate-500 text-sm">No past entries yet.</p>
            ) : (
              history
                .filter(h => h.date !== today)
                .map(h => (
                  <div key={h.date} className="bg-zinc-950 border border-zinc-900 rounded-lg p-4">
                    <p className="text-xs text-slate-500 mb-2 font-medium uppercase tracking-wide">
                      {new Date(h.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </p>
                    <p className="text-slate-300 text-sm whitespace-pre-wrap leading-relaxed">{h.content}</p>
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const DashboardView = ({ config, onBack }) => {
  const { tables, tradeColumns } = config
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [account, setAccount] = useState(() => String(resolveDefaultAccount(config) || 'all').toLowerCase())
  const [tickerRange, setTickerRange] = useState('all')
  const [showAllTickers, setShowAllTickers] = useState(false)
  const [cursor, setCursor] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })

  useEffect(() => {
    const load = async () => {
      setLoading(true)
      const { data, error: err } = await supabase.from(tables.trades).select('*')
        .eq(tradeColumns.status, 'closed').order(tradeColumns.exitDate, { ascending: true }).limit(3000)
      if (err) setError(err.message)
      setRows(data || [])
      setLoading(false)
    }
    load()
  }, [tables.trades, tradeColumns.status, tradeColumns.exitDate])

  const accounts = useMemo(() => {
    if (!tradeColumns.account) return []
    return [...new Set(rows.map(r => (r[tradeColumns.account] || '').toLowerCase().trim()).filter(Boolean))]
  }, [rows, tradeColumns.account])

  const trades = useMemo(() => rows
    .filter(r => r[tradeColumns.exitDate] && (account === 'all' || !tradeColumns.account || (r[tradeColumns.account] || '').toLowerCase().trim() === account))
    .map(r => {
      const d = new Date(r[tradeColumns.exitDate])
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      return { key, d, pnl: parseFloat(r[tradeColumns.pnl]) || 0, ticker: String(r[tradeColumns.instrument] || '—').toUpperCase().trim() }
    }), [rows, account, tradeColumns])

  const money = (n, plus) => `${n < 0 ? '−' : plus && n > 0 ? '+' : ''}$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  const tone = (n) => (n > 0 ? 'text-emerald-400' : n < 0 ? 'text-red-400' : 'text-slate-300')

  const byDay = useMemo(() => {
    const m = {}
    trades.forEach(t => { const x = m[t.key] || (m[t.key] = { pnl: 0, n: 0 }); x.pnl += t.pnl; x.n += 1 })
    return m
  }, [trades])

  const all = useMemo(() => {
    const wins = trades.filter(t => t.pnl > 0), losses = trades.filter(t => t.pnl < 0)
    const gw = wins.reduce((s, t) => s + t.pnl, 0), gl = Math.abs(losses.reduce((s, t) => s + t.pnl, 0))
    const avgWin = wins.length ? gw / wins.length : 0, avgLoss = losses.length ? gl / losses.length : 0
    let run = 0, best = 0, cur = 0, bestRun = 0
    const curve = trades.map((t, i) => {
      run += t.pnl
      if (t.pnl > 0) { cur += 1; bestRun = Math.max(bestRun, cur) } else if (t.pnl < 0) cur = 0
      return { i: i + 1, equity: Math.round(run * 100) / 100 }
    })
    let streak = 0, streakWin = null
    for (let i = trades.length - 1; i >= 0; i--) {
      const w = trades[i].pnl > 0; const l = trades[i].pnl < 0
      if (!w && !l) continue
      if (streakWin === null) streakWin = w
      if (w === streakWin) streak += 1; else break
    }
    const days = Object.entries(byDay).sort((a, b) => a[1].pnl - b[1].pnl)
    return {
      n: trades.length, wins: wins.length, losses: losses.length,
      winRate: trades.length ? (wins.length / trades.length) * 100 : null,
      avgWin, avgLoss, pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : null),
      total: trades.reduce((s, t) => s + t.pnl, 0), curve,
      streak, streakWin, bestRun,
      worstDay: days[0] && days[0][1].pnl < 0 ? days[0] : null,
      bestDay: days.length && days[days.length - 1][1].pnl > 0 ? days[days.length - 1] : null,
    }
  }, [trades, byDay])

  const byTicker = useMemo(() => {
    const m = {}
    trades.filter(t => tickerRange === 'all' || (t.d.getFullYear() === cursor.getFullYear() && t.d.getMonth() === cursor.getMonth()))
      .forEach(t => { const x = m[t.ticker] || (m[t.ticker] = { ticker: t.ticker, n: 0, wins: 0, pnl: 0 }); x.n += 1; x.pnl += t.pnl; if (t.pnl > 0) x.wins += 1 })
    return Object.values(m).sort((a, b) => b.pnl - a.pnl)
  }, [trades, tickerRange, cursor])
  const tickerMax = Math.max(1, ...byTicker.map(t => Math.abs(t.pnl)))
  const tickerRows = showAllTickers ? byTicker : byTicker.slice(0, 10)

  // ----- month grid -----
  const y = cursor.getFullYear(), mo = cursor.getMonth()
  const first = new Date(y, mo, 1), daysIn = new Date(y, mo + 1, 0).getDate()
  const lead = first.getDay()
  const weeks = []
  let week = Array(lead).fill(null)
  for (let day = 1; day <= daysIn; day++) {
    week.push(day)
    if (week.length === 7) { weeks.push(week); week = [] }
  }
  if (week.length) { while (week.length < 7) week.push(null); weeks.push(week) }
  const keyOf = (day) => `${y}-${String(mo + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const monthTrades = trades.filter(t => t.d.getFullYear() === y && t.d.getMonth() === mo)
  const monthPnl = monthTrades.reduce((s, t) => s + t.pnl, 0)
  const monthWins = monthTrades.filter(t => t.pnl > 0).length
  const monthName = cursor.toLocaleString('en-US', { month: 'long', year: 'numeric' })
  const maxAbs = Math.max(1, ...Object.entries(byDay).filter(([k]) => k.startsWith(`${y}-${String(mo + 1).padStart(2, '0')}`)).map(([, v]) => Math.abs(v.pnl)))
  const shade = (p) => {
    const a = (0.12 + 0.38 * Math.min(1, Math.abs(p) / maxAbs)).toFixed(2)
    return p > 0 ? `rgba(45,212,160,${a})` : `rgba(255,107,122,${a})`
  }
  const todayKey = new Date().toDateString()

  const winRate = all.winRate ?? 0
  const R = 52, C = 2 * Math.PI * R
  const lossShare = all.avgWin + all.avgLoss > 0 ? (all.avgWin / (all.avgWin + all.avgLoss)) * 100 : 50

  return (
    <div className="min-h-screen bg-black text-slate-100">
      <div className="max-w-6xl mx-auto px-6 pt-6 flex items-center justify-between gap-4">
        <button onClick={onBack} className="text-slate-400 hover:text-white text-sm transition-colors">← Back to menu</button>
        <label className="text-sm text-slate-400 flex items-center gap-2">Account
          <select value={account} onChange={e => setAccount(e.target.value)}
            className="bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-slate-100 text-sm">
            <option value="all">All accounts</option>
            {accounts.map(a => <option key={a} value={a}>{a.toUpperCase()}</option>)}
          </select>
        </label>
      </div>

      <div className="max-w-6xl mx-auto px-6 pt-8 pb-16">
        {error && <p className="text-sm text-red-400 mb-4">Could not load trades: {error}</p>}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="display-md text-xl text-slate-300">Dashboard · {monthName}</h1>
            <p className={`display settle text-[clamp(3.5rem,16vw,8rem)] mt-1 whitespace-nowrap ${tone(monthPnl)}`}>{loading ? '…' : money(monthPnl, true)}</p>
            <p className="text-sm text-slate-400 mt-1">{monthTrades.length} closed trades · {monthWins} winners</p>
          </div>
          <div className="flex gap-2">
            <button aria-label="Previous month" onClick={() => setCursor(new Date(y, mo - 1, 1))} className="px-4 py-2 border border-zinc-800 rounded-lg hover:border-zinc-600">←</button>
            <button onClick={() => { const d = new Date(); setCursor(new Date(d.getFullYear(), d.getMonth(), 1)) }} className="px-4 py-2 border border-zinc-800 rounded-lg hover:border-zinc-600 text-sm">This month</button>
            <button aria-label="Next month" onClick={() => setCursor(new Date(y, mo + 1, 1))} className="px-4 py-2 border border-zinc-800 rounded-lg hover:border-zinc-600">→</button>
          </div>
        </header>

        <div className="mt-8 grid gap-5">
          {/* calendar */}
          <section aria-label="P&L calendar" className="bg-zinc-950 border border-zinc-800 rounded-xl p-5 self-start">
            <div className="grid grid-cols-8 gap-1 text-sm text-slate-400 mb-1">
              {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Week'].map(d => <div key={d} className="px-1">{d}</div>)}
            </div>
            <div className="space-y-1">
              {weeks.map((w, wi) => {
                const wk = w.filter(Boolean).reduce((a, day) => { const v = byDay[keyOf(day)]; return v ? { pnl: a.pnl + v.pnl, n: a.n + v.n } : a }, { pnl: 0, n: 0 })
                return (
                  <div key={wi} className="grid grid-cols-8 gap-1">
                    {w.map((day, di) => {
                      if (!day) return <div key={di} className="h-[72px] sm:h-[88px]" />
                      const v = byDay[keyOf(day)]
                      const isToday = new Date(y, mo, day).toDateString() === todayKey
                      return (
                        <div key={di} style={v ? { background: shade(v.pnl) } : undefined}
                          className={`min-w-0 overflow-hidden h-[72px] sm:h-[88px] rounded-lg p-1.5 sm:p-2 flex flex-col justify-between ${v ? '' : 'bg-zinc-950'} ${isToday ? 'ring-1 ring-brand-400' : ''}`}>
                          <span className="text-xs text-slate-400">{day}</span>
                          {v && (<div>
                            <p className={`display-md text-base sm:text-xl whitespace-nowrap tabular-nums ${v.pnl >= 0 ? 'text-emerald-200' : 'text-red-200'}`}>{money(v.pnl, true).replace('.00', '')}</p>
                            <p className="text-[11px] text-slate-300">{v.n} {v.n === 1 ? 'trade' : 'trades'}</p>
                          </div>)}
                        </div>
                      )
                    })}
                    <div className="min-w-0 overflow-hidden h-[72px] sm:h-[88px] rounded-lg p-1.5 sm:p-2 flex flex-col justify-end border border-zinc-800">
                      {wk.n > 0 ? (<>
                        <p className={`display-md text-base sm:text-xl whitespace-nowrap tabular-nums ${tone(wk.pnl)}`}>{money(wk.pnl, true).replace('.00', '')}</p>
                        <p className="text-[11px] text-slate-400">{wk.n} {wk.n === 1 ? 'trade' : 'trades'}</p>
                      </>) : <p className="text-xs text-zinc-700">—</p>}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>

          {/* side stats */}
          <aside className="grid md:grid-cols-3 gap-5">
            <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-5">
              <h2 className="display-md text-xl text-white mb-1">Win rate</h2>
              <div className="flex items-center gap-5 pt-4">
                <svg width="120" height="120" viewBox="0 0 120 120" role="img" aria-label={`Win rate ${winRate.toFixed(1)} percent`}>
                  <circle cx="60" cy="60" r={R} fill="none" stroke="#FF6B7A" strokeOpacity={all.n ? 0.9 : 0.15} strokeWidth="12" />
                  <circle cx="60" cy="60" r={R} fill="none" stroke="#2DD4A0" strokeWidth="12" strokeDasharray={`${(winRate / 100) * C} ${C}`} transform="rotate(-90 60 60)" />
                </svg>
                <div>
                  <p className="display-md text-5xl text-white">{all.winRate === null ? '—' : `${winRate.toFixed(1)}%`}</p>
                  <p className="text-sm text-slate-400 mt-1">{all.wins} wins, {all.losses} losses</p>
                </div>
              </div>
            </section>

            <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-5">
              <h2 className="display-md text-xl text-white mb-1">Average win vs loss</h2>
              <div className="pt-4">
                <div className="flex h-3 rounded overflow-hidden" role="img" aria-label="Average win compared with average loss">
                  <div style={{ width: `${lossShare}%` }} className="bg-emerald-400" /><div className="flex-1 bg-red-400" />
                </div>
                <div className="flex justify-between mt-2 text-sm">
                  <span className="text-emerald-400">{money(all.avgWin)}</span>
                  <span className="text-red-400">{money(all.avgLoss)}</span>
                </div>
                <p className="text-sm text-slate-400 mt-3">Profit factor <span className="text-white font-semibold">{all.pf === null ? '—' : all.pf === Infinity ? '∞' : all.pf.toFixed(2)}</span></p>
              </div>
            </section>

            <section className="bg-zinc-950 border border-zinc-800 rounded-xl p-5">
              <h2 className="display-md text-xl text-white mb-1">Streaks and days</h2>
              <dl className="ruled text-sm">
                <div className="flex justify-between py-2.5"><dt className="text-slate-400">Current streak</dt><dd className={all.streakWin ? 'text-emerald-400' : 'text-red-400'}>{all.streak ? `${all.streak} ${all.streakWin ? (all.streak === 1 ? 'win' : 'wins') : (all.streak === 1 ? 'loss' : 'losses')}` : '—'}</dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-400">Best win streak</dt><dd className="text-white">{all.bestRun || '—'}</dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-400">Best day</dt><dd className="text-emerald-400">{all.bestDay ? money(all.bestDay[1].pnl, true) : '—'}</dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-400">Worst day</dt><dd className="text-red-400">{all.worstDay ? money(all.worstDay[1].pnl, true) : '—'}</dd></div>
              </dl>
            </section>
          </aside>
        </div>

        <section className="mt-6 bg-zinc-950 border border-zinc-800 rounded-xl p-5">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <h2 className="display-md text-2xl text-white">Profit by ticker</h2>
            <div className="flex gap-1 text-sm" role="group" aria-label="Ticker range">
              {[['all', 'All time'], ['month', monthName]].map(([k, label]) => (
                <button key={k} onClick={() => setTickerRange(k)} aria-pressed={tickerRange === k}
                  className={`px-3 py-1.5 rounded-lg border ${tickerRange === k ? 'bg-brand-600 border-brand-500 text-white' : 'border-zinc-800 text-slate-400 hover:text-white'}`}>{label}</button>
              ))}
            </div>
          </div>
          {byTicker.length === 0 ? <p className="text-slate-400 mt-4">No closed trades in this range.</p> : (
            <div className="mt-4">
              <div className="grid grid-cols-[64px_1fr_56px_64px_104px] gap-3 text-xs text-slate-500 pb-2 border-b border-zinc-800">
                <span>Ticker</span><span /><span className="text-right">Trades</span><span className="text-right">Win rate</span><span className="text-right">P&amp;L</span>
              </div>
              <ul className="ruled">
                {tickerRows.map(t => (
                  <li key={t.ticker} className="grid grid-cols-[64px_1fr_56px_64px_104px] gap-3 items-center py-2.5 text-sm">
                    <span className="font-semibold text-white">{t.ticker}</span>
                    <span className="h-2 bg-zinc-900 rounded overflow-hidden" aria-hidden="true">
                      <span className={`block h-full rounded ${t.pnl >= 0 ? 'bg-emerald-500' : 'bg-red-500'}`} style={{ width: `${Math.max(3, (Math.abs(t.pnl) / tickerMax) * 100)}%` }} />
                    </span>
                    <span className="text-right text-slate-300">{t.n}</span>
                    <span className="text-right text-slate-300">{Math.round((t.wins / t.n) * 100)}%</span>
                    <span className={`text-right font-semibold ${tone(t.pnl)}`}>{money(t.pnl, true)}</span>
                  </li>
                ))}
              </ul>
              {byTicker.length > 10 && (
                <button onClick={() => setShowAllTickers(v => !v)} className="mt-3 text-sm text-brand-400 hover:underline">
                  {showAllTickers ? 'Show top 10' : `Show all ${byTicker.length} tickers`}
                </button>
              )}
            </div>
          )}
        </section>

        <section className="mt-6 bg-zinc-950 border border-zinc-800 rounded-xl p-5">
          <div className="flex items-baseline justify-between">
            <h2 className="display-md text-2xl text-white">Cumulative P&amp;L</h2>
            <span className={`display-md text-2xl ${tone(all.total)}`}>{money(all.total, true)}</span>
          </div>
          {all.curve.length > 1 ? (
            <div className="h-64 mt-4">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={all.curve} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
                  <CartesianGrid stroke="var(--chart-grid)" vertical={false} />
                  <XAxis dataKey="i" tick={{ fill: 'var(--chart-text)', fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fill: 'var(--chart-text)', fontSize: 12 }} axisLine={false} tickLine={false} tickFormatter={v => `$${v.toLocaleString()}`} width={70} />
                  <ReferenceLine y={0} stroke="var(--chart-axis)" />
                  <Tooltip contentStyle={{ background: 'var(--chart-tip)', border: '1px solid var(--chart-border)', borderRadius: 4 }} labelFormatter={v => `Trade ${v}`} formatter={v => [money(v), 'Cumulative P&L']} />
                  <Line type="monotone" dataKey="equity" stroke="#6D4AE8" strokeWidth={2} dot={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          ) : <p className="text-slate-400 mt-4">Close a few trades on this account and the curve appears here.</p>}
          <p className="text-xs text-slate-500 mt-2">Built from closed-trade P&amp;L only, so deposits and withdrawals never distort it.</p>
        </section>
      </div>
    </div>
  )
}

const EnvironmentBody = ({ config, onBack, currentView, setCurrentView }) => {
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [formData, setFormData] = useState({ ...config.formDefaults })
  const [dashStats, setDashStats] = useState(null)
  const [pendingStopOrderId, setPendingStopOrderId] = useState(null)
  const features = config.features || {}
  const supportsMissedTrades = features.missedTrades && config.tables?.missed
  const supportsTradingPlan = features.tradingPlan !== false && config.tables?.plan
  const supportsPositionSizer = features.positionSizer && config.tables?.balance
  const supportsGreeksCalculator = config.key === 'options'
  const supportsForexTools = Boolean(config.features?.forexTools)
  const supportsPartialExits = Boolean(config.tables?.partialExits)
  const supportsTagLinks = Boolean(config.tables?.tagLinks)
  const supportsEquityCurve = Boolean(config.tables?.balance)
  const [accountsList, setAccountsList] = useState(config.accounts || [])
  const liveConfig = useMemo(() => ({ ...config, accounts: accountsList }), [config, accountsList])

  useEffect(() => {
    setCurrentView('menu')
    setMessage('')
    setIsSubmitting(false)
    setFormData({ ...config.formDefaults })
    setDashStats(null)
    setAccountsList(config.accounts || [])
  }, [config])

  useEffect(() => {
    if (!config.key || currentView !== 'menu') return
    let cancelled = false
    supabase.from('trading_accounts')
      .select('*')
      .eq('workspace', config.key)
      .eq('archived', false)
      .order('sort_order', { ascending: true })
      .then(({ data }) => {
        if (cancelled) return
        if (data && data.length > 0) {
          setAccountsList(data.map(r => ({ value: r.value, label: r.label })))
        }
      })
    return () => { cancelled = true }
  }, [config.key, currentView])

  useEffect(() => {
    if (currentView !== 'menu') return
    const load = async () => {
      const { tradeColumns, balanceColumns } = config
      let balQuery = supabase.from(config.tables.balance).select('*')
      if (balanceColumns.currency) balQuery = balQuery.eq(balanceColumns.currency, resolveDefaultAccount(liveConfig))
      const [tradesRes, balRes] = await Promise.all([
        supabase.from(config.tables.trades).select('*').order(tradeColumns.entryDate, { ascending: false }).limit(3000),
        balQuery.order(balanceColumns.createdAt, { ascending: false }).limit(1)
      ])
      const trades = (tradesRes.data || []).filter(t => !tradeColumns.account || (t[tradeColumns.account] || '').toLowerCase().trim() === String(resolveDefaultAccount(liveConfig)).toLowerCase())
      const balance = balRes.data?.[0] ? parseFloat(balRes.data[0][balanceColumns.balance]) || 0 : 0
      const closed = trades.filter(t => t[tradeColumns.status] === 'closed')
      const open = trades.filter(t => t[tradeColumns.status] === 'open')
      const wins = closed.filter(t => parseFloat(t[tradeColumns.pnl] ?? 0) > 0)
      const totalPnL = closed.reduce((s, t) => s + (parseFloat(t[tradeColumns.pnl] ?? 0)), 0)
      const winRate = closed.length > 0 ? ((wins.length / closed.length) * 100).toFixed(1) : null
      const avgPnL = closed.length > 0 ? (totalPnL / closed.length).toFixed(2) : null
      setDashStats({ balance, openCount: open.length, winRate, avgPnL, totalPnL })
    }
    load()
  }, [currentView, config, liveConfig])

  if (currentView === 'menu') {
    const { tradeColumns } = config
    const money = (n) => `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    const signed = (n) => `${n >= 0 ? '+' : '−'}${money(n)}`
    const tone = (n) => (n > 0 ? 'text-emerald-400' : n < 0 ? 'text-red-400' : 'text-slate-300')
    const avg = dashStats && dashStats.avgPnL !== null ? parseFloat(dashStats.avgPnL) : null
    const win = dashStats && dashStats.winRate !== null ? parseFloat(dashStats.winRate) : null
    const stats = dashStats ? [
      { label: 'Open trades', value: dashStats.openCount, cls: 'text-white' },
      { label: 'Win rate', value: win !== null ? `${win}%` : '—', cls: win === null ? 'text-slate-400' : win >= 50 ? 'text-emerald-400' : 'text-red-400' },
      { label: 'Average trade', value: avg !== null ? signed(avg) : '—', cls: avg === null ? 'text-slate-400' : tone(avg) },
      { label: 'Closed P&L', value: signed(dashStats.totalPnL), cls: tone(dashStats.totalPnL) },
    ] : []

    return (
      <div className="min-h-screen bg-black text-slate-100">
        <div className="max-w-6xl mx-auto px-6 pt-6">
          <span className="text-sm text-slate-500">Overview</span>
        </div>

        <div className="max-w-6xl mx-auto px-6 pt-4 pb-16">
          <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-8">
            <div>
              <h1 className="display-md text-xl text-slate-300">{config.environmentTitle}</h1>
              <p className="text-sm text-slate-500 mt-1">Account balance</p>
              <p className="display settle text-[clamp(3.5rem,20vw,10rem)] text-white mt-1 whitespace-nowrap">
                {dashStats ? money(dashStats.balance) : <span className="text-zinc-800">$——</span>}
              </p>
            </div>
            <button onClick={() => setCurrentView('new-trade')}
              className={`md:hidden shrink-0 px-8 py-5 rounded-lg border text-base ${config.classes.primaryButton}`}>
              {config.labels.newTradeButton}
            </button>
          </header>

          {dashStats && (
            <div className="mt-12 border-y border-zinc-800">
              <div className="stat-row grid grid-cols-2 md:grid-cols-4">
                {stats.map(({ label, value, cls }) => (
                  <div key={label} className="px-0 md:px-6 first:md:pl-0 py-5">
                    <p className="text-sm text-slate-400">{label}</p>
                    <p className={`display-md text-4xl mt-1 tabular-nums ${cls}`}>{value}</p>
                  </div>
                ))}
              </div>
            </div>
          )}
          {dashStats && <p className="text-xs text-slate-500 mt-2">{tradeColumns.account ? `${String(resolveDefaultAccount(liveConfig)).toUpperCase()} account, all closed trades.` : 'All closed trades.'}</p>}

          {config.checklist?.tables?.attempts && <div className="mt-12"><ChecklistAnalyticsCard config={config} /></div>}

        </div>
      </div>
    )
  }

  if (currentView === 'new-trade') {
    return (
      <NewTradeView
        setCurrentView={setCurrentView}
        formData={formData}
        setFormData={setFormData}
        isSubmitting={isSubmitting}
        setIsSubmitting={setIsSubmitting}
        message={message}
        setMessage={setMessage}
        config={liveConfig}
        onTradeLogged={pendingStopOrderId ? async () => {
          await supabase.from('stop_market_orders')
            .update({ status: 'executed', executed_at: new Date().toISOString() })
            .eq('id', pendingStopOrderId)
          setPendingStopOrderId(null)
        } : undefined}
      />
    )
  }

  if (currentView === 'stop-market-new' && supportsGreeksCalculator) {
    return <StopMarketOrderView onBack={() => setCurrentView('menu')} />
  }

  if (currentView === 'stop-market-list' && supportsGreeksCalculator) {
    return <StopMarketOrdersListView
      onBack={() => setCurrentView('menu')}
      onExecute={(order) => {
        setFormData({
          instrument: order.ticker || '',
          optionType: order.option_type || 'call',
          direction: 'long',
          strike: order.strike_price != null ? String(order.strike_price) : '',
          expiry: order.expiry_date || '',
          contracts: order.contracts != null ? String(order.contracts) : '',
          premium: order.stop_option_price != null ? String(order.stop_option_price) : '',
          entryStockPrice: (order.entry_trigger_stock_price ?? order.target_underlying_price) != null ? String(order.entry_trigger_stock_price ?? order.target_underlying_price) : '',
          delta: order.delta != null ? String(order.delta) : '',
          gamma: order.gamma != null ? String(order.gamma) : '',
          theta: order.theta != null ? String(order.theta) : '',
          vega: order.vega != null ? String(order.vega) : '',
          slStockPrice: '',
          tpStockPrice: '',
          entryUrl: '',
          forecastUrl: '',
          notes: order.notes || '',
          riskAtEntry: order.max_risk != null ? String(order.max_risk) : '',
          account: resolveDefaultAccount(liveConfig),
        })
        setPendingStopOrderId(order.id)
        setCurrentView('new-trade')
      }}
    />
  }

  if (currentView === 'update-trade') {
    return (
      <UpdateTradeView
        setCurrentView={setCurrentView}
        setMessage={setMessage}
        message={message}
        isSubmitting={isSubmitting}
        setIsSubmitting={setIsSubmitting}
        config={liveConfig}
      />
    )
  }

  if (currentView === 'edit-trade') return <EditTradeView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'partial-exit' && supportsPartialExits) return <PartialExitView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'manage-tags' && supportsTagLinks) return <ManageTagsView setCurrentView={setCurrentView} />
  if (currentView === 'dashboard') return <DashboardView config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'manage-accounts' && config.balanceColumns?.currency) return <ManageAccountsView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'equity-curve' && supportsEquityCurve) return <EquityCurveView config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'view-data') return <ViewHistoricalData setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'missed-trades' && supportsMissedTrades) return <MissedTradesView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'missed-trade' && supportsMissedTrades) return <MissedTradesView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'missed-data' && supportsMissedTrades) return <MissedTradesView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'trading-plan' && supportsTradingPlan) return <TradingPlanView setCurrentView={setCurrentView} config={liveConfig} />
  if (currentView === 'position-sizer' && supportsPositionSizer) return <FuturesPositionSizer config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'options-tools' && supportsGreeksCalculator) return <OptionsToolsView onBack={() => setCurrentView('menu')} />
  if (currentView === 'forex-tools' && supportsForexTools) return <ForexToolsView config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'forecast') return <ForecastView onBack={() => setCurrentView('menu')} />
  if (currentView === 'weekly-review') return <WeeklyReviewView config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'trading-calendar') return <TradingCalendarView config={liveConfig} onBack={() => setCurrentView('menu')} />
  if (currentView === 'daily-journal') return <DailyJournalView onBack={() => setCurrentView('menu')} />
  return null
}

const ThemeToggle = ({ className = '' }) => {
  const [theme, setTheme] = useState('light')
  useEffect(() => { setTheme(document.documentElement.dataset.theme || 'light') }, [])
  const flip = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('theme', next) } catch (e) {}
    setTheme(next)
  }
  return <button onClick={flip} className={className}>{theme === 'light' ? 'Dark theme' : 'Light theme'}</button>
}

const AppSidebar = ({ config, current, onNavigate, onBack, open, setOpen }) => {
  const f = config.features || {}
  const isOptions = config.key === 'options'
  const [theme, setTheme] = useState('light')
  useEffect(() => { setTheme(document.documentElement.dataset.theme || 'light') }, [])
  const toggleTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light'
    document.documentElement.dataset.theme = next
    try { localStorage.setItem('theme', next) } catch (e) {}
    setTheme(next)
  }
  const groups = [
    { title: null, items: [{ label: 'Overview', view: 'menu' }, { label: 'Dashboard', view: 'dashboard' }, { label: 'Trading Calendar', view: 'trading-calendar' }] },
    { title: 'Trades', items: [
      { label: config.labels.updateTradeButton, view: 'update-trade' },
      { label: config.labels.viewDataButton, view: 'view-data' },
      ...(isOptions ? [{ label: 'Log Stop Market Order', view: 'stop-market-new' }, { label: 'Stop Market Orders', view: 'stop-market-list' }] : []),
    ] },
    { title: 'Plan', items: [
      ...(isOptions ? [{ label: 'Next Week Forecast', view: 'forecast' }, { label: 'Options Tools', view: 'options-tools' }] : []),
      ...(f.forexTools ? [{ label: 'Forex Tools', view: 'forex-tools' }] : []),
      ...(f.positionSizer && config.tables?.balance ? [{ label: config.labels.positionSizerButton, view: 'position-sizer' }] : []),
      ...(f.missedTrades && config.tables?.missed ? [{ label: 'Missed Trades', view: 'missed-trades' }] : []),
      ...(f.tradingPlan !== false && config.tables?.plan ? [{ label: config.labels.tradingPlanButton, view: 'trading-plan' }] : []),
    ] },
    { title: 'Review', items: [
      ...(config.tables?.balance ? [{ label: 'Equity Curve', view: 'equity-curve' }] : []),
      { label: 'Weekly Review', view: 'weekly-review' },
      { label: 'Daily Journal', view: 'daily-journal' },
    ] },
    ...(config.balanceColumns?.currency ? [{ title: 'Accounts', items: [{ label: 'Manage Accounts', view: 'manage-accounts' }] }] : []),
  ].filter(g => g.items.length)
  const go = (v) => { onNavigate(v); setOpen(false) }
  return (
    <>
      <div className="md:hidden sticky top-0 z-30 flex items-center justify-between px-4 h-12 bg-[#0F1224] text-[#fff]">
        <span className="display-md text-lg">Otherside Capital</span>
        <button onClick={() => setOpen(!open)} aria-expanded={open} aria-label="Menu" className="px-3 py-1.5 text-sm border border-white/20 rounded-lg">{open ? 'Close' : 'Menu'}</button>
      </div>
      <aside className={`${open ? 'flex' : 'hidden'} md:flex fixed z-20 inset-y-0 left-0 top-12 md:top-0 w-full md:w-60 flex-col bg-[#0F1224] text-[#AEB4CF] overflow-y-auto`}>
        <div className="hidden md:block px-5 pt-6 pb-4">
          <p className="display-md text-2xl text-[#fff]">Otherside Capital</p>
          <p className="text-xs text-[#6F7696] mt-0.5">{config.environmentTitle}</p>
        </div>
        <div className="px-4 pt-4 md:pt-2 pb-3">
          <button onClick={() => go('new-trade')} className="w-full py-2.5 rounded-lg bg-brand-600 hover:bg-brand-500 text-[#fff] text-sm font-semibold">+ {config.labels.newTradeButton}</button>
        </div>
        <nav className="flex-1 px-3 pb-4 space-y-4">
          {groups.map((g, gi) => (
            <div key={gi}>
              {g.title && <p className="px-3 pb-1 text-xs text-[#6F7696]">{g.title}</p>}
              <ul>
                {g.items.map(({ label, view }) => (
                  <li key={view}>
                    <button onClick={() => go(view)} aria-current={current === view ? 'page' : undefined}
                      className={`w-full text-left px-3 py-2 text-sm rounded-lg border-l-2 transition-colors ${current === view ? 'bg-[#6D4AE8]/25 text-[#fff] border-[#A78BFA]' : 'border-transparent hover:bg-white/5 hover:text-[#fff]'}`}>
                      {label}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>
        <div className="px-3 py-3 border-t border-white/10 text-sm space-y-1">
          <button onClick={toggleTheme} className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/5 hover:text-[#fff]">{theme === 'light' ? 'Dark theme' : 'Light theme'}</button>
          <button onClick={onBack} className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/5 hover:text-[#fff]">Switch workspace</button>
          <button onClick={() => supabase.auth.signOut()} className="w-full text-left px-3 py-2 rounded-lg hover:bg-white/5 hover:text-[#fff]">Sign out</button>
        </div>
      </aside>
    </>
  )
}

const TradingEnvironment = ({ config, onBack }) => {
  const [currentView, setCurrentView] = useState('menu')
  const [open, setOpen] = useState(false)
  return (
    <div className="min-h-screen bg-black">
      <AppSidebar config={config} current={currentView} onNavigate={setCurrentView} onBack={onBack} open={open} setOpen={setOpen} />
      <div className="md:pl-60">
        <EnvironmentBody config={config} onBack={onBack} currentView={currentView} setCurrentView={setCurrentView} />
      </div>
    </div>
  )
}

const LoginScreen = () => {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    setBusy(true); setError('')
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
    if (error) setError('Sign-in failed. Check your email and password.')
    setBusy(false)
  }
  return (
    <div className="min-h-screen bg-black text-slate-100 flex items-center px-6">
      <form onSubmit={submit} className="w-full max-w-sm mx-auto md:mx-0 md:ml-[12vw] space-y-5">
        <div>
          <p className="text-sm text-slate-400">Otherside Capital</p>
          <h1 className="display text-7xl text-white mt-1">Journal</h1>
        </div>
        <ThemeToggle className="text-sm text-slate-400 hover:text-white" />
        <label className="block text-sm text-slate-300">Email
          <input type="email" autoComplete="email" required value={email} onChange={e => setEmail(e.target.value)}
            className="mt-1.5 w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-slate-100 text-base focus:border-brand-500 focus:outline-none" />
        </label>
        <label className="block text-sm text-slate-300">Password
          <input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)}
            className="mt-1.5 w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-slate-100 text-base focus:border-brand-500 focus:outline-none" />
        </label>
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        <button disabled={busy} className="w-full py-3 bg-brand-600 hover:bg-brand-500 text-white font-semibold rounded-lg disabled:opacity-40">{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  )
}

export default function Home() {
  const [activeMode, setActiveMode] = useState(null)
  // undefined = still checking, null = signed out, object = signed in
  const [session, setSession] = useState(undefined)
  // Dev only: open /?login=1 once to test with a real Supabase sign-in; /?login=0 goes back to the bypass.
  const [forceLogin, setForceLogin] = useState(false)
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('login')
      if (q === '1') localStorage.setItem('dev_login', '1')
      if (q === '0') localStorage.removeItem('dev_login')
      setForceLogin(localStorage.getItem('dev_login') === '1')
    } catch (e) {}
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setSession(data.session ?? null))
    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => setSession(s ?? null))
    return () => sub.subscription.unsubscribe()
  }, [])

  // Local `next dev` skips the login so the UI can be reviewed without a Supabase user.
  // NODE_ENV is 'production' on Vercel, so this never applies there.
  const devBypass = process.env.NODE_ENV === 'development' && !forceLogin
  if (!devBypass && session === undefined) return <div className="min-h-screen bg-black" />
  if (!devBypass && !session) return <LoginScreen />

  if (!activeMode) {
    return (
      <div className="min-h-screen bg-black text-slate-100 flex flex-col">
        <div className="flex items-center justify-between px-6 pt-6 text-sm">
          <span className="text-slate-300 font-semibold">Otherside Capital</span>
          <div className="flex gap-5"><ThemeToggle className="text-slate-400 hover:text-white" /><button onClick={() => supabase.auth.signOut()} className="text-slate-400 hover:text-white">Sign out</button></div>
        </div>
        <div className="flex-1 grid md:grid-cols-2 gap-px bg-zinc-800 mt-6">
          {[
            { key: 'options', title: 'Options', sub: 'Log, size and review every contract.' },
            { key: 'forex', title: 'Forex', sub: 'FTMO challenge trades.' },
          ].map(w => (
            <button key={w.key} onClick={() => setActiveMode(w.key)}
              className="group bg-black hover:bg-brand-600 transition-colors duration-200 text-left p-8 md:p-12 flex flex-col justify-end min-h-[40vh]">
              <span className="display text-[clamp(4rem,18vw,9rem)] text-slate-100 group-hover:text-[#fff]">{w.title}</span>
              <span className="text-base text-slate-400 group-hover:text-[#fff] mt-3">{w.sub}</span>
            </button>
          ))}
        </div>
      </div>
    )
  }

  return <TradingEnvironment config={MODE_CONFIG[activeMode]} onBack={() => setActiveMode(null)} />
}
