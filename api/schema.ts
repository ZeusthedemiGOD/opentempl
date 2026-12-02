export const SCHEMA = `
create table if not exists vault (
  id boolean primary key default true check (id),
  salt text not null,
  created_at timestamptz not null default now()
);

create table if not exists designs (
  id text primary key,
  title text not null default 'Untitled design',
  width integer not null default 1080,
  height integer not null default 1080,
  format_id text,
  pages integer not null default 0,
  starred boolean not null default false,
  folder text,
  revision bigint not null default 0,
  version bigint not null default 0,
  bytes bigint not null default 0,
  blob_key text,
  thumb_key text,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists design_versions (
  design_id text not null references designs (id) on delete cascade,
  revision bigint not null,
  blob_key text not null,
  thumb_key text,
  created_at timestamptz not null default now(),
  primary key (design_id, revision)
);

create table if not exists chat_turns (
  id bigserial primary key,
  design_id text not null,
  thread_id text not null,
  role text not null check (role in ('user', 'assistant', 'system')),
  content text not null,
  ops jsonb,
  created_at timestamptz not null default now()
);

alter table designs add column if not exists revision bigint not null default 0;
alter table design_versions add column if not exists thumb_key text;

create index if not exists designs_updated_idx on designs (updated_at desc);
create index if not exists chat_turns_design_idx on chat_turns (design_id, thread_id, id);
`;
