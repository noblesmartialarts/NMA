-- Scheduled broadcasts: the CRM renders each family's email (and text) when you schedule,
-- and a Netlify scheduled function sends them at send_at. Service role only (no RLS policies).
create table if not exists public.scheduled_broadcasts (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  created_by text,
  send_at timestamptz not null,
  status text not null default 'scheduled' check (status in ('scheduled','sending','sent','cancelled','failed')),
  subject text not null default '',
  emails jsonb not null default '[]'::jsonb,   -- [{to, name, text, html, done?, ok?}]
  texts jsonb not null default '[]'::jsonb,    -- [{to, name, body, done?, ok?}]
  lock_until timestamptz,
  sent_at timestamptz,
  error text
);
create index if not exists scheduled_broadcasts_due on public.scheduled_broadcasts (status, send_at);
alter table public.scheduled_broadcasts enable row level security;
revoke all on public.scheduled_broadcasts from anon, authenticated;
