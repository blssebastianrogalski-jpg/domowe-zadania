-- 016: alarm o niedziałającym kluczu Anthropic (ANTHROPIC_API_KEY, sekret Edge Functions w Supabase).
-- dz-reminders raz dziennie sprawdza klucz (lista modeli Anthropic, bez zużycia tokenów) i zapisuje wynik w dz_config:
--   ai_key_status: ok | bad | missing; ai_key_checked_at; ai_key_error; ai_key_bad_since; ai_key_notified_at.
-- Rodzic czyta stan tą funkcją i widzi czerwony pasek w panelu, dopóki klucz nie działa. Dziecko nie widzi nic.
-- Sam klucz nigdy nie trafia do bazy ani do aplikacji.
create or replace function public.dz_ai_key_status() returns jsonb
language sql stable security definer set search_path = public as $$
  select case when dz_my_family() is null or not dz_is_parent() then null else jsonb_build_object(
    'status',     (select value from dz_config where key = 'ai_key_status'),
    'checked_at', (select nullif(value, '') from dz_config where key = 'ai_key_checked_at'),
    'bad_since',  (select nullif(value, '') from dz_config where key = 'ai_key_bad_since'),
    'error',      (select nullif(value, '') from dz_config where key = 'ai_key_error')
  ) end;
$$;
revoke all on function public.dz_ai_key_status() from public, anon;
grant execute on function public.dz_ai_key_status() to authenticated;
