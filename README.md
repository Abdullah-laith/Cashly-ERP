# Cashly

نظام نقاط بيع ومخازن وحسابات للمحلات في العراق: https://cashlyiq.com

Arabic (RTL) point of sale, stock and accounts for shops, built with Next.js 16, React 19, Tailwind 4 and Supabase.

## Run it

```bash
npm install
npm run dev
```

Put these in `.env.local` (never commit it): `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`.

## Before a push

```bash
npx tsc --noEmit
npx eslint app components lib src scripts proxy.ts
npm run build
```

A push to `main` goes live. Database changes live in `supabase/migrations/` and are applied before the code that needs them.

## Read more

- `docs/PROJECT-BRIEF.md`: what the system does and where things are
- `GLOSSARY.md`: the words used in the code
- `docs/backups.md`: backups
- `docs/adr/`: decisions
