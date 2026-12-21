import { createClient } from '@supabase/supabase-js'

// Sends one message to the free Telegram channel. Signed-in users only.
// The journal previews and confirms the exact text before calling this.
async function requireUser(req) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (!token) return false
  const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY)
  const { data, error } = await sb.auth.getUser(token)
  return !error && !!data?.user
}

export async function GET(req) {
  // Lets the UI know whether publishing is set up, without revealing the values.
  if (!(await requireUser(req))) return Response.json({ error: 'Sign in required.' }, { status: 401 })
  return Response.json({ configured: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_FREE_CHAT_ID) })
}

export async function POST(req) {
  if (!(await requireUser(req))) return Response.json({ error: 'Sign in required.' }, { status: 401 })

  const botToken = process.env.TELEGRAM_BOT_TOKEN
  const chatId = process.env.TELEGRAM_FREE_CHAT_ID
  if (!botToken || !chatId) {
    return Response.json({ error: 'Telegram is not set up. Add TELEGRAM_BOT_TOKEN and TELEGRAM_FREE_CHAT_ID to the environment variables.' }, { status: 501 })
  }

  let body
  try { body = await req.json() } catch { return Response.json({ error: 'Invalid request.' }, { status: 400 }) }
  const text = typeof body?.text === 'string' ? body.text.trim() : ''
  if (!text) return Response.json({ error: 'Nothing to send.' }, { status: 400 })
  if (text.length > 4096) return Response.json({ error: 'Message is over Telegram\'s 4096 character limit.' }, { status: 400 })

  const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok || !data.ok) {
    return Response.json({ error: `Telegram rejected the message: ${data.description || res.status}` }, { status: 502 })
  }
  return Response.json({ ok: true, messageId: data.result?.message_id })
}
