import { supabase } from './supabase'

// fetch() that attaches the signed-in user's Supabase access token, so API
// routes can reject anonymous callers.
export async function authedFetch(url, options = {}) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  return fetch(url, {
    ...options,
    headers: { ...(options.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  })
}
