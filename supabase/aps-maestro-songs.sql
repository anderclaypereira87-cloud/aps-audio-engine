-- APS Audio Engine — Biblioteca "Minhas músicas" do APS Maestro
-- Projeto Supabase do APS: krvwtndxkicvwpkosbgx (https://krvwtndxkicvwpkosbgx.supabase.co)
-- Aplicar no SQL Editor DESSE projeto (nunca em outro).
--
-- Cada linha é uma música gerada pelo Maestro (Google Lyria) pertencente a um
-- usuário. O áudio em si continua no bucket R2 "aps-lyria-audio" do Worker
-- aps-lyria; aqui fica o ÍNDICE: quem gerou, título, pedido, letra, data,
-- modelo e a chave do objeto no R2 (r2_key). O "id" da linha é o MESMO UUID
-- que o Worker usa como chave do R2, então linha e áudio nunca se perdem um
-- do outro.
--
-- Gerações antigas (anteriores a esta tabela) não têm linha aqui e não têm
-- como ser atribuídas a ninguém: ficam órfãs no R2, sem dono inventado.

create table if not exists public.aps_maestro_songs (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  title text not null,
  prompt text,
  lyrics text,
  estilo text,
  modo text,
  modelo text,
  r2_key text not null unique,
  audio_url text,
  mime text,
  size_bytes bigint,
  duration_sec numeric,
  from_ref boolean not null default false,
  created_at timestamptz not null default now()
);

create index if not exists aps_maestro_songs_user_created_idx
  on public.aps_maestro_songs (user_id, created_at desc);

alter table public.aps_maestro_songs enable row level security;

-- RLS: cada usuário só acessa as próprias músicas (auth.uid() = user_id).
drop policy if exists aps_maestro_songs_select_own on public.aps_maestro_songs;
create policy aps_maestro_songs_select_own on public.aps_maestro_songs
  for select using (auth.uid() = user_id);

drop policy if exists aps_maestro_songs_insert_own on public.aps_maestro_songs;
create policy aps_maestro_songs_insert_own on public.aps_maestro_songs
  for insert with check (auth.uid() = user_id);

drop policy if exists aps_maestro_songs_update_own on public.aps_maestro_songs;
create policy aps_maestro_songs_update_own on public.aps_maestro_songs
  for update using (auth.uid() = user_id) with check (auth.uid() = user_id);

drop policy if exists aps_maestro_songs_delete_own on public.aps_maestro_songs;
create policy aps_maestro_songs_delete_own on public.aps_maestro_songs
  for delete using (auth.uid() = user_id);

-- Sem estes GRANTs o PostgREST responde 42501 mesmo com a RLS certa
-- (foi o que aconteceu com aps_projects em 26/12/2026).
grant select, insert, update, delete on public.aps_maestro_songs to authenticated;
