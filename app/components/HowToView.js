'use client'

// The weekly routine, from weekend streams to trades. Keep the button names here in step
// with the ones on screen.
const STAGES = [
  {
    id: 'review', name: 'Prepare the recap', when: 'Saturday, before the stream',
    view: 'weekly-review', open: 'Open Weekly Review',
    steps: [
      'Check the week shown is the one that just ended.',
      'Under each closed trade, write your self review and press "Save Note".',
      'Look over the Equity Curve and Dashboard for anything to talk about.',
      'Do not publish yet. The post goes out after the stream.',
    ],
  },
  {
    id: 'live-recap', name: 'Live recap', when: 'Saturday',
    view: 'weekly-review', open: 'Open Weekly Review',
    steps: [
      'Schedule the stream on YouTube, then post a teaser on X and Telegram with the time and link. No results in the teaser.',
      'Check your screen: hide account balances, account numbers and notifications.',
      'Say "not financial advice" at the start, then go through the week’s trades, wins and losses.',
      'End the stream and copy the replay link.',
    ],
  },
  {
    id: 'post-review', name: 'Post the review', when: 'After the recap stream',
    view: 'weekly-review', open: 'Open Weekly Review',
    steps: [
      'Telegram: press "Publish to Telegram", then "Yes, send it". The review can only be sent once.',
      'X: press "Copy X thread" and paste the posts in order.',
      'Add the replay link as a last reply on X and as its own Telegram message.',
    ],
    note: 'Keep weekly auto posting off for the review, or the bot may send it before you have gone live.',
  },
  {
    id: 'forecast', name: 'Forecast', when: 'Sunday, before the stream',
    view: 'forecast', open: 'Open Next Week Forecast',
    steps: [
      'Press "+ Add idea" for each setup you are watching.',
      'Fill in ticker, bias, entry, take profit, stop loss, TradingView link and why you see it that way. The option idea is optional.',
      'Save drafts while you work. Drafts stay private.',
      'Press "Save & approve" on the ideas you want to talk about and publish. Do not publish yet.',
    ],
  },
  {
    id: 'live-forecast', name: 'Live forecast', when: 'Sunday',
    view: 'forecast', open: 'Open Next Week Forecast',
    steps: [
      'Schedule the stream on YouTube, then post a teaser on X and Telegram with the time and link. No tickers or levels in the teaser.',
      'Check your screen: hide drafts, account balances, account numbers and notifications.',
      'Say "not financial advice" at the start, then walk through each approved idea and its stop loss.',
      'End the stream and copy the replay link.',
    ],
  },
  {
    id: 'watchlist', name: 'Post the watchlist', when: 'After the forecast stream, before Monday’s open',
    view: 'forecast', open: 'Open the publish panel',
    steps: [
      'Scroll to "Publish this week’s watchlist" and read the Telegram preview.',
      'Telegram: press "Publish to Telegram", then "Yes, send it". This posts to your public channel.',
      'X: press "Copy X thread", then paste the posts on X one at a time, in order.',
      'Press "I posted it on X" so the journal remembers.',
      'Add the replay link as a last reply on X and as its own Telegram message.',
    ],
    note: 'Keep weekly auto posting off for the watchlist. If it is on, the bot sends approved ideas from Sunday 5:00 pm Pacific, which may be before your stream.',
  },
  {
    id: 'enter', name: 'Enter a trade', when: 'During the week',
    view: 'new-trade', open: 'Log a trade',
    steps: [
      'Write today’s Daily Journal. New trades and stop orders stay locked until it is saved.',
      'Complete the Pre-Trade Checklist, then press "Confirm & Log Trade".',
      'For long calls and puts, keep the full premium at 5% of the account or less, and still record your stock stop loss.',
      'If the idea came from your forecast, choose it in "From my watchlist".',
      'Using a buy-stop? Use "Log Stop Market Order" instead, then press "Execute" in Stop Market Orders when it fills.',
    ],
  },
  {
    id: 'manage', name: 'Manage and close', when: 'As it happens',
    view: 'update-trade', open: 'Close a trade',
    steps: [
      'Took some off? Use "Log Partial Exit".',
      'Fully out? Use "Close Existing Option Trade".',
      'Passed on or missed a setup? Record it in "Missed Trades".',
    ],
  },
  {
    id: 'recap', name: 'Trade recap', when: 'At least 24 hours after you close',
    steps: [
      'Nothing to do for Telegram: the bot posts a recap of each closed RRSP trade on its own. It runs every few hours, so allow for a delay.',
      'No X text is prepared for single trades. Write one yourself if you want it there.',
      'Trades closed late in the week can be posted before your Saturday stream.',
    ],
  },
]

export default function HowToView({ onNavigate }) {
  const jump = (id) => document.getElementById(`howto-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return (
    <div className="min-h-screen bg-black text-slate-100 p-4 md:p-8">
      <div className="max-w-3xl mx-auto">
        <h1 className="text-3xl font-bold mb-1">How to</h1>
        <p className="text-sm text-slate-400 mb-6">Your week in order, starting Saturday. Teasers go out before each stream, full posts after it. Pick a stage to jump to it.</p>

        <nav aria-label="Weekly flow" className="mb-8">
          <ol className="flex flex-wrap items-center gap-2">
            {STAGES.map((s, i) => (
              <li key={s.id} className="flex items-center gap-2">
                <button onClick={() => jump(s.id)} className="px-3 py-2 text-sm rounded-lg bg-zinc-950 border border-zinc-800 hover:border-brand-500">
                  {s.name}
                </button>
                <span aria-hidden="true" className="text-slate-500">{i < STAGES.length - 1 ? '→' : '↺'}</span>
              </li>
            ))}
          </ol>
        </nav>

        <ol className="space-y-4">
          {STAGES.map((s, i) => (
            <li key={s.id} id={`howto-${s.id}`} className="scroll-mt-16 bg-zinc-950 border border-zinc-900 rounded-xl p-5">
              <div className="flex items-baseline justify-between gap-3 flex-wrap mb-3">
                <h2 className="text-lg font-bold">{i + 1}. {s.name}</h2>
                <span className="text-xs text-slate-500">{s.when}</span>
              </div>
              <ul className="list-disc pl-5 space-y-1.5 text-sm text-slate-300">
                {s.steps.map(step => <li key={step}>{step}</li>)}
              </ul>
              {s.note && <p className="mt-3 text-xs text-amber-400">{s.note}</p>}
              {s.view && (
                <button onClick={() => onNavigate(s.view)} className="mt-4 px-4 py-2 text-sm font-semibold rounded-lg bg-zinc-800 hover:bg-zinc-700 border border-zinc-700">
                  {s.open}
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </div>
  )
}
