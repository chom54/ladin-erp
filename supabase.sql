-- LADİN ERP · Supabase kurulumu
-- Supabase'de SQL Editor'e bu dosyanın tamamını yapıştırıp "Run" deyin. Bir kez çalıştırmak yeterli.
-- Tekrar çalıştırmak zarar vermez.

-- 1) Kim girebilir: e-posta listesi
create table if not exists public.ladin_members (
  email      text primary key,
  role       text not null default 'member' check (role in ('owner','member')),
  app_user   text,
  created_at timestamptz not null default now()
);

-- 2) Sistemin bütün kayıtları
create table if not exists public.ladin_docs (
  col        text not null,
  id         text not null,
  data       jsonb,
  updated_at timestamptz not null default now(),
  primary key (col, id)
);

alter table public.ladin_members enable row level security;
alter table public.ladin_docs    enable row level security;

-- 3) Yetki kontrolü
create or replace function public.ladin_is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.ladin_members
                 where email = lower(coalesce(auth.jwt() ->> 'email', '')));
$$;

create or replace function public.ladin_is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.ladin_members
                 where email = lower(coalesce(auth.jwt() ->> 'email', '')) and role = 'owner');
$$;

-- 4) Kurallar: kayıtları sadece listedeki kişiler görür ve değiştirir
drop policy if exists ladin_docs_rw on public.ladin_docs;
create policy ladin_docs_rw on public.ladin_docs
  for all to authenticated
  using (public.ladin_is_member())
  with check (public.ladin_is_member());

-- e-posta listesini herkes sadece kendi satırını görür; sahip hepsini görür ve düzenler
drop policy if exists ladin_members_read on public.ladin_members;
create policy ladin_members_read on public.ladin_members
  for select to authenticated
  using (email = lower(coalesce(auth.jwt() ->> 'email', '')) or public.ladin_is_owner());

drop policy if exists ladin_members_write on public.ladin_members;
create policy ladin_members_write on public.ladin_members
  for all to authenticated
  using (public.ladin_is_owner())
  with check (public.ladin_is_owner());

-- 5) Ana kaydı tek seferde güvenli güncelleyen yardımcı
create or replace function public.ladin_merge_doc(p_col text, p_id text, p_patch jsonb) returns void
language plpgsql security invoker set search_path = public as $$
declare cur jsonb; k text; v jsonb; ks jsonb; dropk text[];
begin
  select data into cur from public.ladin_docs where col = p_col and id = p_id for update;
  if not found then raise exception 'not-found'; end if;
  cur := coalesce(cur, '{}'::jsonb);
  for k, v in select key, value from jsonb_each(p_patch) loop
    if k = 'keys' and jsonb_typeof(v) = 'object' then
      ks := coalesce(cur -> 'keys', '{}'::jsonb);
      select coalesce(array_agg(key), '{}') into dropk from jsonb_each(v) where value = 'null'::jsonb;
      ks := (ks - dropk) || jsonb_strip_nulls(v);
      cur := jsonb_set(cur, '{keys}', ks, true);
    else
      cur := jsonb_set(cur, array[k], v, true);
    end if;
  end loop;
  update public.ladin_docs set data = cur, updated_at = now() where col = p_col and id = p_id;
end $$;

-- 6) Erişim izinleri (giriş yapmamış kimse hiçbir şeye erişemez)
revoke all on public.ladin_members, public.ladin_docs from anon;
grant select, insert, update, delete on public.ladin_members, public.ladin_docs to authenticated;
revoke all on function public.ladin_merge_doc(text, text, jsonb) from public, anon;
grant execute on function public.ladin_merge_doc(text, text, jsonb) to authenticated;
grant execute on function public.ladin_is_member(), public.ladin_is_owner() to authenticated;

-- 7) Başka telefonda yapılan değişiklik anında görünsün
do $$ begin
  alter publication supabase_realtime add table public.ladin_docs;
exception when duplicate_object then null; when undefined_object then null;
end $$;

-- 8) Sistem sahibi
insert into public.ladin_members (email, role)
values ('bedirhanarslan111@gmail.com', 'owner')
on conflict (email) do update set role = 'owner';
