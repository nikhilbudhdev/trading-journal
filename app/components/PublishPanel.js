'use client'
import { useEffect, useState } from 'react'
import { authedFetch } from '../../lib/authedFetch'
import { xLength } from '../../lib/posts'

// Preview, send and copy for one post. Nothing is sent until the owner clicks
// "Publish to Telegram" and then confirms the exact text shown here.
//   telegramParts: string[]   one message per entry (usually one)
//   xPosts: string[]          a thread, one post per entry
//   onTelegramSent(): called after every part was sent
//   onBeforeTelegramSend(): runs first; throw to stop the send
//   onTelegramFailed(): called if the send failed after that
//   telegramSent: text shown instead of the button once it can't be sent again
//   onXMarked(): called when the owner says they posted the thread on X
//   alreadyTelegram / alreadyX: already published, shown as a warning
export default function PublishPanel({ title, telegramParts, xPosts, onTelegramSent, onXMarked, alreadyTelegram = false, alreadyX = false, disabledReason = '', onBeforeTelegramSend, onTelegramFailed, telegramSent = '' }) {
  const [configured, setConfigured] = useState(null)
  const [confirming, setConfirming] = useState(false)
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState('')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    authedFetch('/api/telegram').then(r => r.json()).then(d => setConfigured(Boolean(d.configured))).catch(() => setConfigured(false))
  }, [])

  const send = async () => {
    setSending(true)
    setNote('')
    let claimed = false, delivered = 0
    try {
      await onBeforeTelegramSend?.()
      claimed = true
      for (let i = 0; i < telegramParts.length; i++) {
        const res = await authedFetch('/api/telegram', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: telegramParts[i] }) })
        const data = await res.json()
        if (!res.ok) throw new Error(`${data.error || 'Send failed.'}${i > 0 ? ` (${i} of ${telegramParts.length} messages were already sent.)` : ''}`)
        delivered++
      }
      setNote(`Sent to Telegram (${telegramParts.length} message${telegramParts.length === 1 ? '' : 's'}).`)
      setConfirming(false)
      await onTelegramSent?.()
    } catch (e) {
      // Nothing reached the channel, so allow another try.
      if (claimed && delivered === 0) await onTelegramFailed?.()
      setNote(`Not sent: ${e.message}`)
    }
    setSending(false)
  }

  const copyX = async () => {
    await navigator.clipboard.writeText(xPosts.join('\n\n---\n\n'))
    setCopied(true)
    setTimeout(() => setCopied(false), 2500)
  }

  const btn = 'px-4 py-2 text-sm font-semibold rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed'
  const blocked = Boolean(disabledReason)

  return (
    <section className="bg-zinc-950 border border-zinc-900 rounded-xl p-5 space-y-4" aria-label={title}>
      <h2 className="text-lg font-bold">{title}</h2>
      {blocked && <p className="text-sm text-amber-400">{disabledReason}</p>}

      {!blocked && (
        <>
          <div>
            <p className="text-xs text-slate-500 mb-1">Telegram preview{telegramParts.length > 1 ? ` (${telegramParts.length} messages)` : ''}</p>
            {telegramParts.map((t, i) => (
              <pre key={i} className="whitespace-pre-wrap break-words text-sm bg-zinc-900 border border-zinc-800 rounded-lg p-3 mb-2 text-slate-200 font-sans">{t}</pre>
            ))}
            {alreadyTelegram && <p className="text-xs text-amber-400">This has already been sent to Telegram. Sending again will post it a second time.</p>}
            <div className="flex items-center gap-3 flex-wrap mt-2">
              {telegramSent ? (
                <span className="text-sm text-emerald-400">{telegramSent}</span>
              ) : !confirming ? (
                <button className={`${btn} bg-brand-600 hover:bg-brand-500 text-white`} disabled={configured === false || sending} onClick={() => setConfirming(true)}>Publish to Telegram</button>
              ) : (
                <>
                  <span className="text-sm text-slate-300">Send this to your public channel now?</span>
                  <button className={`${btn} bg-brand-600 hover:bg-brand-500 text-white`} disabled={sending} onClick={send}>{sending ? 'Sending...' : 'Yes, send it'}</button>
                  <button className={`${btn} bg-zinc-800 hover:bg-zinc-700 text-slate-200 border border-zinc-700`} disabled={sending} onClick={() => setConfirming(false)}>Cancel</button>
                </>
              )}
              {configured === false && <span className="text-xs text-amber-400">Telegram is not set up yet. Add TELEGRAM_BOT_TOKEN and TELEGRAM_FREE_CHAT_ID in Vercel (and .env.local for local use).</span>}
            </div>
            {note && <p className={`text-sm mt-2 ${note.startsWith('Sent') ? 'text-emerald-400' : 'text-red-400'}`} role="status">{note}</p>}
          </div>

          <div className="border-t border-zinc-900 pt-4">
            <p className="text-xs text-slate-500 mb-1">X thread ({xPosts.length} posts, copy and paste them in order)</p>
            {xPosts.map((t, i) => (
              <div key={i} className="mb-2">
                <pre className="whitespace-pre-wrap break-words text-sm bg-zinc-900 border border-zinc-800 rounded-lg p-3 text-slate-200 font-sans">{t}</pre>
                <p className={`text-xs mt-0.5 ${xLength(t) > 280 ? 'text-red-400' : 'text-slate-500'}`}>{i + 1}/{xPosts.length} · {xLength(t)}/280</p>
              </div>
            ))}
            {alreadyX && <p className="text-xs text-amber-400">Marked as already posted to X.</p>}
            <div className="flex items-center gap-3 flex-wrap mt-2">
              <button className={`${btn} bg-zinc-800 hover:bg-zinc-700 text-slate-100 border border-zinc-700`} onClick={copyX}>{copied ? 'Copied' : 'Copy X thread'}</button>
              {onXMarked && <button className={`${btn} bg-zinc-800 hover:bg-zinc-700 text-slate-200 border border-zinc-700`} onClick={() => onXMarked()}>I posted it on X</button>}
            </div>
          </div>
        </>
      )}
    </section>
  )
}
