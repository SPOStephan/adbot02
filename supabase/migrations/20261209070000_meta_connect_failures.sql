-- Meta-Connect: fehlgeschlagene Verbindungsversuche protokollieren.
--
-- Rein additiv: eine neue Tabelle, nur über den Service-Role-Client
-- (Callback schreibt, Admin-Übersicht liest). Keine bestehende Tabelle,
-- Policy, kein Trigger und kein Meta-Write-/Launch-Pfad wird verändert.
-- Enthält keine Tokens oder Namen, nur Fehlergrund, Schritt und Diagnose.

begin;

create table if not exists public.meta_connect_failures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users (id) on delete set null,
  reason text not null,
  stage text,
  diagnostics text not null default '',
  created_at timestamptz not null default now(),
  constraint meta_connect_failures_reason_len check (char_length(reason) <= 80),
  constraint meta_connect_failures_stage_len check (stage is null or char_length(stage) <= 80),
  constraint meta_connect_failures_diag_len check (char_length(diagnostics) <= 1000)
);

create index if not exists meta_connect_failures_created_idx
  on public.meta_connect_failures (created_at desc);

alter table public.meta_connect_failures enable row level security;
revoke all on table public.meta_connect_failures from anon, authenticated;

commit;
