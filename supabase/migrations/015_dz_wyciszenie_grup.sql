-- 015: rodzic wycisza całą grupę powiadomień: zadania szkolne (karty z dziennika) albo zadania domowe, np. na święta.
-- Ustawienie jest wspólne dla rodziny: oboje rodzice widzą ten sam suwak, a wyciszenie dotyczy wszystkich dzieci.
-- Nic nie jest kasowane ani zmieniane w zadaniach: karty zostają, dziecko je widzi, tylko serwer (dz-reminders)
-- nie wysyła wtedy przypomnień, powtórek, podsumowań ani wiadomości „zrobione” z tej grupy. Prośba dziecka
-- o pomoc dochodzi zawsze, budziki, komunikaty i wołanie też działają jak dotąd.
-- *_until: ostatni dzień wyciszenia (czas rodziny); null = do ręcznego włączenia. Po tej dacie grupa wraca sama.

alter table public.dz_families add column if not exists mute_school boolean not null default false;
alter table public.dz_families add column if not exists mute_school_until date;
alter table public.dz_families add column if not exists mute_home boolean not null default false;
alter table public.dz_families add column if not exists mute_home_until date;

-- p_group: 'school' albo 'home'; p_mute: true = wycisz; p_until: ostatni dzień wyciszenia albo null
create or replace function public.dz_set_mute(p_group text, p_mute boolean, p_until date default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare fam uuid := dz_my_family();
begin
  if fam is null or not dz_is_parent() then raise exception 'Powiadomienia wycisza tylko rodzic.'; end if;
  if p_until is not null and p_until < dz_today(fam) then raise exception 'Data „do kiedy” już minęła.'; end if;
  if p_group = 'school' then
    update dz_families set mute_school = coalesce(p_mute, false), mute_school_until = case when p_mute then p_until end where id = fam;
  elsif p_group = 'home' then
    update dz_families set mute_home = coalesce(p_mute, false), mute_home_until = case when p_mute then p_until end where id = fam;
  else
    raise exception 'Nieznana grupa powiadomień';
  end if;
  return found;
end $$;
revoke all on function public.dz_set_mute(text, boolean, date) from public, anon;
grant execute on function public.dz_set_mute(text, boolean, date) to authenticated;
