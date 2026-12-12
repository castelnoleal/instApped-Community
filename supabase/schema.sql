-- instApped Community — Supabase schema
-- Run in Supabase SQL Editor. Then enable email auth and create a private storage bucket named app-builds.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text unique,
  display_name text,
  bio text default '',
  website_url text,
  role text not null default 'member' check (role in ('member','admin')),
  created_at timestamptz not null default now()
);
create table if not exists public.apps (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  name text not null,
  short_description text not null,
  description text default '',
  category text,
  platform text default 'Android',
  version text,
  website_url text,
  download_url text,
  build_path text,
  icon_url text,
  testing_rules text not null,
  testing_open boolean not null default true,
  is_published boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.apps add column if not exists build_path text;

create table if not exists public.test_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references public.profiles(id) on delete cascade,
  creator_id uuid not null references public.profiles(id) on delete cascade,
  target_app_id uuid not null references public.apps(id) on delete cascade,
  mode text not null check (mode in ('test_only','exchange')),
  tester_app_id uuid references public.apps(id) on delete set null,
  status text not null default 'pending' check (status in ('pending','accepted','declined','completed','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint no_self_test check (requester_id <> creator_id),
  constraint exchange_requires_app check ((mode='test_only' and tester_app_id is null) or (mode='exchange' and tester_app_id is not null))
);
create table if not exists public.app_comments (
  id uuid primary key default gen_random_uuid(),
  app_id uuid not null references public.apps(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);
create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references public.test_requests(id) on delete cascade,
  app_id uuid not null references public.apps(id) on delete cascade,
  author_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null default 'General feedback',
  body text not null,
  created_at timestamptz not null default now()
);
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  title text not null,
  body text not null,
  href text,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

-- New profile for each authenticated user. Role is always member; admin elevation is manual.
create or replace function public.handle_new_user() returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.profiles(id, display_name) values(new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email,'@',1)));
  return new;
end; $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute procedure public.handle_new_user();

alter table public.profiles enable row level security;
alter table public.apps enable row level security;
alter table public.test_requests enable row level security;
alter table public.feedback enable row level security;
alter table public.app_comments enable row level security;
alter table public.notifications enable row level security;

create policy "profiles readable by community" on public.profiles for select using (true);
create policy "users update own profile" on public.profiles for update using (auth.uid()=id) with check (auth.uid()=id and role='member' or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "published apps visible, owners see drafts" on public.apps for select using (is_published or owner_id=auth.uid() or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "owners create apps" on public.apps for insert with check (owner_id=auth.uid());
create policy "owners update apps" on public.apps for update using (owner_id=auth.uid() or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin')) with check (owner_id=auth.uid() or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "owners delete apps" on public.apps for delete using (owner_id=auth.uid() or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "participants read requests" on public.test_requests for select using (requester_id=auth.uid() or creator_id=auth.uid());
create policy "admins read all requests" on public.test_requests for select using (exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "read comments on public apps" on public.app_comments for select using (exists(select 1 from public.apps a where a.id=app_id and a.is_published=true) or author_id=auth.uid() or exists(select 1 from public.apps a where a.id=app_id and a.owner_id=auth.uid()));
create policy "signed in users comment on public apps" on public.app_comments for insert with check (author_id=auth.uid() and exists(select 1 from public.apps a where a.id=app_id and a.is_published=true));
create policy "authors delete own comments" on public.app_comments for delete using (author_id=auth.uid() or exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "participants read feedback" on public.feedback for select using (author_id=auth.uid() or exists(select 1 from public.test_requests r where r.id=request_id and (r.requester_id=auth.uid() or r.creator_id=auth.uid())));
create policy "admins read all feedback" on public.feedback for select using (exists(select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'));
create policy "active testers submit feedback" on public.feedback for insert with check (author_id=auth.uid() and exists(select 1 from public.test_requests r where r.id=request_id and r.requester_id=auth.uid() and r.target_app_id=app_id and r.status='accepted'));
create policy "users read own notifications" on public.notifications for select using (user_id=auth.uid());
create policy "users update own notifications" on public.notifications for update using (user_id=auth.uid()) with check (user_id=auth.uid());

-- A request is created only for a live target app, and exchange apps must belong to the requester and be published.
create or replace function public.create_test_request(p_target_app_id uuid,p_mode text,p_tester_app_id uuid default null)
returns uuid language plpgsql security definer set search_path=public as $$
declare target public.apps; own_app public.apps; new_id uuid;
begin
 if auth.uid() is null then raise exception 'Sign in to request a test'; end if;
 select * into target from public.apps where id=p_target_app_id and is_published=true and testing_open=true;
 if not found then raise exception 'This app is not accepting testers'; end if;
 if target.owner_id=auth.uid() then raise exception 'You cannot request to test your own app'; end if;
 if p_mode not in ('test_only','exchange') then raise exception 'Invalid testing mode'; end if;
 if p_mode='exchange' then
   select * into own_app from public.apps where id=p_tester_app_id and owner_id=auth.uid() and is_published=true;
   if not found then raise exception 'Choose one of your own published apps'; end if;
 elsif p_tester_app_id is not null then raise exception 'A tester app is only allowed for exchanges'; end if;
 if exists(select 1 from public.test_requests where requester_id=auth.uid() and target_app_id=p_target_app_id and status in ('pending','accepted')) then raise exception 'You already have an active request for this app'; end if;
 insert into public.test_requests(requester_id,creator_id,target_app_id,mode,tester_app_id,status) values(auth.uid(),target.owner_id,p_target_app_id,p_mode,p_tester_app_id,case when p_mode='test_only' then 'accepted' else 'pending' end) returning id into new_id;
 insert into public.notifications(user_id,title,body,href) values(target.owner_id,'New testing request',case when p_mode='exchange' then 'A tester requested a 1:1 app testing exchange.' else 'A tester wants to test your app.' end,'/requests');
 return new_id;
end; $$;

create or replace function public.respond_test_request(p_request_id uuid,p_accept boolean)
returns void language plpgsql security definer set search_path=public as $$
declare req public.test_requests;
begin
 select * into req from public.test_requests where id=p_request_id for update;
 if not found or req.creator_id<>auth.uid() then raise exception 'Request not found or not yours to manage'; end if;
 if req.status<>'pending' then raise exception 'This request has already been handled'; end if;
 update public.test_requests set status=case when p_accept then 'accepted' else 'declined' end,updated_at=now() where id=p_request_id;
 insert into public.notifications(user_id,title,body,href) values(req.requester_id,case when p_accept then 'Testing request accepted' else 'Testing request declined' end,case when p_accept then 'The creator accepted your testing request.' else 'The creator declined your testing request.' end,'/testing');
 if p_accept and req.mode='exchange' then
   insert into public.test_requests(requester_id,creator_id,target_app_id,mode,status) values(req.creator_id,req.requester_id,req.tester_app_id,'test_only','accepted');
   insert into public.notifications(user_id,title,body,href) values(req.creator_id,'Your reciprocal test is ready','You are now assigned to test the app selected by the requester.','/testing');
   insert into public.notifications(user_id,title,body,href) values(req.requester_id,'Your app is in the exchange','The creator has agreed to test the app you selected. Coordinate testing and feedback in the community.','/myapps');
 end if;
end; $$;

revoke all on function public.create_test_request(uuid,text,uuid) from public, anon;
revoke all on function public.respond_test_request(uuid,boolean) from public, anon;
grant execute on function public.create_test_request(uuid,text,uuid) to authenticated;
grant execute on function public.respond_test_request(uuid,boolean) to authenticated;

-- Create a PRIVATE bucket named app-builds in Storage before applying these policies.
create policy "authenticated testers can read build objects" on storage.objects for select to authenticated using (bucket_id='app-builds');
create policy "owners upload under their user folder" on storage.objects for insert to authenticated with check (bucket_id='app-builds' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "owners update their build objects" on storage.objects for update to authenticated using (bucket_id='app-builds' and (storage.foldername(name))[1]=auth.uid()::text) with check (bucket_id='app-builds' and (storage.foldername(name))[1]=auth.uid()::text);
create policy "owners delete their build objects" on storage.objects for delete to authenticated using (bucket_id='app-builds' and (storage.foldername(name))[1]=auth.uid()::text);

-- Storage: create a PRIVATE bucket named app-builds in Dashboard > Storage.
-- Use signed URLs for downloads in production. Do not make APK/AAB builds public by default.
