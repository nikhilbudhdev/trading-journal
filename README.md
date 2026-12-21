# Otherside Capital Trading Journal

Next.js (App Router) + Tailwind v4 + Supabase. Options and forex trading journal with a dashboard, trade review, weekly forecast and equity curve.

## Run locally

```bash
npm install
npm run dev
```

Needs `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and `ANTHROPIC_API_KEY` in `.env.local`. Sign-in is Supabase email and password. In development, `/?login=1` forces the real login screen.

## Checks

```bash
node lib/optionMath.test.mjs
```

SQL migrations are in `migrations/`. Run them in the Supabase SQL editor in file order; `lock_down_rls_to_authenticated.sql` must only run after the login build is live.
