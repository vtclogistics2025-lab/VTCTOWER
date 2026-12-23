-- VTC Control Tower: monthly PO lines, who may see them, and the read functions behind each page.

create schema if not exists private;

create table public.members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  email text not null,
  role text not null check (role in ('admin', 'viewer')),
  created_at timestamptz not null default now()
);

-- Raw customer name in the workbook -> name and channel shown on the panel.
create table public.customers (
  name text primary key,
  display_name text not null,
  channel text not null check (channel in ('MR', 'Q-Com', 'E-Com'))
);

-- One row per upload, kept as the record even after a newer file replaces the month.
create table public.uploads (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  file_name text not null,
  line_count integer not null,
  po_units bigint not null,
  supplied_units bigint not null,
  uploaded_by uuid default auth.uid() references auth.users (id) on delete set null,
  uploaded_at timestamptz not null default now()
);
create index uploads_uploaded_by_idx on public.uploads (uploaded_by);

create table public.po_lines (
  id bigint generated always as identity primary key,
  upload_id bigint not null references public.uploads (id) on delete cascade,
  month date not null,
  customer text not null references public.customers (name),
  branch text,
  po_number text not null,
  po_date date,
  expiry_date date,
  appointment_date date,
  category text,
  brand text,
  sku text,
  pcode text,
  article_number text not null,
  description text,
  po_qty integer not null check (po_qty >= 0),
  supplied_qty integer not null check (supplied_qty >= 0),
  rate numeric,
  reason text not null,
  unique (month, po_number, article_number)
);
create index po_lines_upload_idx on public.po_lines (upload_id);
create index po_lines_customer_idx on public.po_lines (customer);

-- One-time code for creating the first admin. Only the service role can read it.
create table public.setup_codes (code_hash text primary key);

create function private.is_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()));
$$;
create function private.is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where user_id = (select auth.uid()) and role = 'admin');
$$;
revoke all on function private.is_member(), private.is_admin() from public;
grant usage on schema private to authenticated;
grant execute on function private.is_member(), private.is_admin() to authenticated;

alter table public.members enable row level security;
alter table public.customers enable row level security;
alter table public.uploads enable row level security;
alter table public.po_lines enable row level security;
alter table public.setup_codes enable row level security;

revoke all on public.members, public.customers, public.uploads, public.po_lines, public.setup_codes from anon, authenticated;
grant select on public.members, public.customers, public.uploads, public.po_lines to authenticated;
grant insert, update on public.customers to authenticated;
grant insert on public.uploads to authenticated;
grant insert, delete on public.po_lines to authenticated;
grant select, insert, update, delete on public.members, public.setup_codes to service_role;

create policy "own row, or all for admins" on public.members for select to authenticated
  using (user_id = (select auth.uid()) or (select private.is_admin()));
create policy "members read" on public.customers for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.customers for insert to authenticated with check ((select private.is_admin()));
create policy "admins edit" on public.customers for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "members read" on public.uploads for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.uploads for insert to authenticated with check ((select private.is_admin()));
create policy "members read" on public.po_lines for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.po_lines for insert to authenticated with check ((select private.is_admin()));
create policy "admins delete" on public.po_lines for delete to authenticated using ((select private.is_admin()));

-- Replaces one month in a single transaction, so a failed upload leaves the old figures in place.
create function public.replace_month(p_month date, p_file_name text, p_customers jsonb, p_lines jsonb)
returns bigint language plpgsql security invoker set search_path = '' as $$
declare v_upload bigint;
begin
  if not private.is_admin() then
    raise exception 'Only an admin can upload a workbook';
  end if;
  if jsonb_array_length(p_lines) = 0 then
    raise exception 'The workbook has no PO lines';
  end if;

  insert into public.customers (name, display_name, channel)
  select name, display_name, channel
  from jsonb_to_recordset(p_customers) as c(name text, display_name text, channel text)
  on conflict (name) do nothing;

  insert into public.uploads (month, file_name, line_count, po_units, supplied_units)
  select p_month, p_file_name, count(*), sum(po_qty), sum(supplied_qty)
  from jsonb_to_recordset(p_lines) as l(po_qty integer, supplied_qty integer)
  returning id into v_upload;

  delete from public.po_lines where month = p_month;

  insert into public.po_lines (upload_id, month, customer, branch, po_number, po_date, expiry_date,
    appointment_date, category, brand, sku, pcode, article_number, description, po_qty, supplied_qty, rate, reason)
  select v_upload, p_month, customer, branch, po_number, po_date, expiry_date,
    appointment_date, category, brand, sku, pcode, article_number, description, po_qty, supplied_qty, rate, reason
  from jsonb_to_recordset(p_lines) as l(customer text, branch text, po_number text, po_date date,
    expiry_date date, appointment_date date, category text, brand text, sku text, pcode text,
    article_number text, description text, po_qty integer, supplied_qty integer, rate numeric, reason text);

  return v_upload;
end $$;

-- Closed PO lines (everything except "Open PO"), summed to the grain the pages filter on.
create function public.fill_facts() returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
    select to_char(l.month, 'YYYY-MM') as month, c.channel, c.display_name as customer,
      coalesce(l.category, 'Unmapped') as category, coalesce(l.brand, 'Unmapped') as brand, l.reason,
      sum(l.po_qty) as po, sum(l.supplied_qty) as supplied
    from public.po_lines l join public.customers c on c.name = l.customer
    where l.reason <> 'Open PO'
    group by 1, 2, 3, 4, 5, 6
  ) f;
$$;

create function public.sku_list(p_month date, p_category text default null, p_brand text default null,
  p_customer text default null) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(s) order by s.short desc, s.sku), '[]'::jsonb) from (
    select coalesce(l.category, 'Unmapped') as category, coalesce(l.brand, 'Unmapped') as brand,
      coalesce(l.sku, l.description, l.article_number) as sku, string_agg(distinct l.pcode, ', ') as pcode,
      sum(l.po_qty) as po, sum(l.supplied_qty) as supplied, sum(l.po_qty - l.supplied_qty) as short,
      coalesce(sum(l.po_qty - l.supplied_qty) filter (where l.reason = 'Allocation Issue'), 0) as allocation_short,
      count(distinct l.customer) as customers
    from public.po_lines l join public.customers c on c.name = l.customer
    where l.month = p_month and l.reason <> 'Open PO'
      and (p_category is null or coalesce(l.category, 'Unmapped') = p_category)
      and (p_brand is null or coalesce(l.brand, 'Unmapped') = p_brand)
      and (p_customer is null or c.display_name = p_customer)
    group by 1, 2, 3
  ) s;
$$;

create function public.open_pos(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(o) order by o.expiry_date, o.po_number), '[]'::jsonb) from (
    select l.po_number, c.display_name as customer, c.channel, min(l.branch) as branch,
      min(l.po_date) as po_date, min(l.expiry_date) as expiry_date, count(*) as lines,
      sum(l.po_qty) as units, round(sum(l.po_qty * l.rate)) as value
    from public.po_lines l join public.customers c on c.name = l.customer
    where l.month = p_month and l.reason = 'Open PO'
    group by l.po_number, c.display_name, c.channel
  ) o;
$$;

revoke all on function public.replace_month(date, text, jsonb, jsonb), public.fill_facts(),
  public.sku_list(date, text, text, text), public.open_pos(date) from public, anon;
grant execute on function public.replace_month(date, text, jsonb, jsonb), public.fill_facts(),
  public.sku_list(date, text, text, text), public.open_pos(date) to authenticated;

insert into public.customers (name, display_name, channel) values
  ('BLINK COMMERCE PRIVATE LIMITED', 'Blinkit', 'Q-Com'),
  ('Innovative retail', 'Innovative Retail', 'E-Com'),
  ('BrainBees Solution Private Limited', 'First Cry', 'E-Com'),
  ('1mg', '1mg', 'E-Com'),
  ('Citymall', 'Citymall', 'E-Com'),
  ('Nykaa B2B', 'Nykaa B2B', 'E-Com'),
  ('Flipkart India Pvt Ltd - Supermart', 'Flipkart Supermart', 'E-Com'),
  ('Apollo', 'Apollo', 'MR'),
  ('Reliance Retail Limited', 'Reliance Retail', 'MR'),
  ('Hypermax City Private Limited (Hypermax Carrefour)', 'Hypermax (Carrefour)', 'MR'),
  ('Vishal', 'Vishal', 'MR'),
  ('Lulu Hypermarket', 'Lulu Hypermarket', 'MR');
