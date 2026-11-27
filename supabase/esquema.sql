-- Esquema de la base compartida del Mapa Santa Fe (Supabase).
-- Pegar completo en Supabase → SQL Editor → New query → Run.
-- Antes de ejecutar, reemplazá TU_EMAIL@ejemplo.com por tu email (abajo de todo).

-- Todos los datos del mapa: puntos, defensas, categorías, campos, escenarios, capas y configuración.
create table if not exists public.elementos (
  coleccion  text not null check (coleccion in ('pois', 'defensas', 'categorias', 'campos', 'escenarios', 'capas', 'config')),
  id         text not null,
  datos      jsonb not null,
  actualizado timestamptz not null default now(),
  autor      text,
  primary key (coleccion, id)
);

-- Emails de las personas autorizadas a editar.
create table if not exists public.editores (
  email text primary key
);

alter table public.elementos enable row level security;
alter table public.editores enable row level security;

create or replace function public.es_editor()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (
    select 1 from public.editores
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))
  );
$$;

-- Cualquiera puede ver el mapa; solo los editores pueden cambiarlo.
drop policy if exists "lectura publica" on public.elementos;
create policy "lectura publica" on public.elementos for select using (true);

drop policy if exists "editores insertan" on public.elementos;
create policy "editores insertan" on public.elementos for insert to authenticated
  with check (public.es_editor());

drop policy if exists "editores actualizan" on public.elementos;
create policy "editores actualizan" on public.elementos for update to authenticated
  using (public.es_editor()) with check (public.es_editor());

drop policy if exists "editores borran" on public.elementos;
create policy "editores borran" on public.elementos for delete to authenticated
  using (public.es_editor());

-- Cada persona puede consultar solo si ella misma es editora.
drop policy if exists "consulta propia" on public.editores;
create policy "consulta propia" on public.editores for select to authenticated
  using (lower(email) = lower(auth.jwt() ->> 'email'));

-- Cambios en tiempo real para todos los que tengan el mapa abierto.
do $$
begin
  alter publication supabase_realtime add table public.elementos;
exception when duplicate_object then null;
end $$;

-- Editores iniciales. Para sumar más personas, repetí esta línea con su email.
insert into public.editores (email) values ('TU_EMAIL@ejemplo.com') on conflict do nothing;
