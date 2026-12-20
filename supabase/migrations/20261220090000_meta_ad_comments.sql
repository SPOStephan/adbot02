-- Anzeigen-Kommentare (Stufe 1, nur lesen).
--
-- Rein additiv: zwei neue Tabellen und eine RPC zum Abhaken.
-- Der stündliche Meta-Sync (Service-Role) schreibt Kommentare der Beiträge,
-- die hinter aktuellen Anzeigen stehen, ordnet sie ein und markiert, was
-- Aufmerksamkeit braucht. Kunden lesen nur ihre eigenen Zeilen (RLS).
-- Keine bestehende Tabelle, Policy, kein Trigger und kein Meta-Write-,
-- Launch-, Kill-Switch- oder Organic-Pfad wird verändert.
-- Es werden keine Tokens gespeichert; Autorname und Text sind gekürzt.

begin;

create table if not exists public.meta_ad_comments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  platform_account_id uuid not null references public.platform_accounts (id) on delete cascade,
  surface text not null,
  object_id text not null,
  comment_id text not null,
  parent_comment_id text,
  platform_ad_id text,
  author_name text,
  message text not null default '',
  permalink_url text,
  comment_created_at timestamptz,
  like_count integer not null default 0,
  is_hidden boolean not null default false,
  category text not null default 'neutral',
  category_reason text,
  needs_attention boolean not null default false,
  acknowledged_at timestamptz,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint meta_ad_comments_surface_check
    check (surface in ('facebook', 'instagram')),
  constraint meta_ad_comments_category_check
    check (category in ('positive', 'question', 'criticism', 'abusive', 'spam', 'neutral')),
  constraint meta_ad_comments_ids_len
    check (
      char_length(object_id) between 1 and 128
      and char_length(comment_id) between 1 and 128
      and (parent_comment_id is null or char_length(parent_comment_id) <= 128)
      and (platform_ad_id is null or char_length(platform_ad_id) <= 64)
    ),
  constraint meta_ad_comments_text_len
    check (
      char_length(message) <= 2000
      and (author_name is null or char_length(author_name) <= 200)
      and (category_reason is null or char_length(category_reason) <= 300)
      and (permalink_url is null or char_length(permalink_url) <= 2048)
    ),
  constraint meta_ad_comments_like_count_check check (like_count >= 0),
  constraint meta_ad_comments_connector_comment_key unique (platform_account_id, comment_id)
);

create index if not exists meta_ad_comments_user_recent_idx
  on public.meta_ad_comments (user_id, comment_created_at desc);

create index if not exists meta_ad_comments_user_attention_idx
  on public.meta_ad_comments (user_id, comment_created_at desc)
  where needs_attention and acknowledged_at is null;

create table if not exists public.meta_ad_comment_sync_state (
  platform_account_id uuid primary key references public.platform_accounts (id) on delete cascade,
  user_id uuid not null references public.users (id) on delete cascade,
  status text not null,
  detail text,
  posts_checked integer not null default 0,
  comments_seen integer not null default 0,
  instagram_status text not null default 'not_checked',
  -- Rückmeldung von Meta je Plattform: was geklappt hat oder warum nicht.
  facebook_result text,
  facebook_error_code integer,
  facebook_error_subcode integer,
  instagram_result text,
  instagram_error_code integer,
  instagram_error_subcode integer,
  author_names_visible boolean,
  last_run_at timestamptz not null default now(),
  constraint meta_ad_comment_sync_state_status_check
    check (status in ('ok', 'missing_permission', 'error', 'no_ads')),
  constraint meta_ad_comment_sync_state_ig_status_check
    check (instagram_status in ('ok', 'missing_permission', 'error', 'not_checked')),
  constraint meta_ad_comment_sync_state_detail_len
    check (
      (detail is null or char_length(detail) <= 500)
      and (facebook_result is null or char_length(facebook_result) <= 500)
      and (instagram_result is null or char_length(instagram_result) <= 500)
    ),
  constraint meta_ad_comment_sync_state_counts_check
    check (posts_checked >= 0 and comments_seen >= 0)
);

alter table public.meta_ad_comments enable row level security;
alter table public.meta_ad_comment_sync_state enable row level security;

revoke all on table public.meta_ad_comments from anon, authenticated;
revoke all on table public.meta_ad_comment_sync_state from anon, authenticated;
grant select on table public.meta_ad_comments to authenticated;
grant select on table public.meta_ad_comment_sync_state to authenticated;

drop policy if exists meta_ad_comments_select_own on public.meta_ad_comments;
create policy meta_ad_comments_select_own
  on public.meta_ad_comments
  for select
  to authenticated
  using (user_id = auth.uid());

drop policy if exists meta_ad_comment_sync_state_select_own on public.meta_ad_comment_sync_state;
create policy meta_ad_comment_sync_state_select_own
  on public.meta_ad_comment_sync_state
  for select
  to authenticated
  using (user_id = auth.uid());

-- Kunde hakt einen markierten Kommentar ab ("gesehen"). Nur eigene Zeilen.
create or replace function public.acknowledge_meta_ad_comment(p_comment uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user uuid := auth.uid();
  v_count integer;
begin
  if v_user is null then
    raise exception 'not_authenticated' using errcode = '42501';
  end if;

  update public.meta_ad_comments
  set acknowledged_at = now()
  where id = p_comment
    and user_id = v_user
    and acknowledged_at is null;

  get diagnostics v_count = row_count;
  return v_count > 0;
end;
$$;

revoke all on function public.acknowledge_meta_ad_comment(uuid) from public, anon;
grant execute on function public.acknowledge_meta_ad_comment(uuid) to authenticated;

commit;
