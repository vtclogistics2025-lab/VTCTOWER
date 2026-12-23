-- Stores each PO line as a few numbers that point at shared lists of POs, products and reasons,
-- so many months of 25,000+ lines stay small. The old po_lines table is dropped in the next migration.

alter table public.customers add column id smallint generated always as identity unique;
alter table public.uploads add column notes jsonb not null default '[]'::jsonb;

create table public.reasons (
  id smallint generated always as identity primary key,
  name text not null unique
);

-- Empty text means "not in the workbook", so the natural keys can be compared with plain equality.
create table public.products (
  id integer generated always as identity primary key,
  article_number text not null default '',
  pcode text not null default '',
  sku text not null default '',
  category text not null default '',
  brand text not null default '',
  description text not null default '',
  unique (article_number, pcode, sku, category, brand)
);

create table public.pos (
  id integer generated always as identity primary key,
  po_number text not null,
  customer_id smallint not null references public.customers (id),
  branch text not null default '',
  po_date date,
  expiry_date date,
  appointment_date date,
  unique (po_number, customer_id)
);
create index pos_customer_idx on public.pos (customer_id);

-- Columns run from widest to narrowest to avoid padding. A PO may list an article twice, so there is no unique key.
create table public.lines (
  month date not null,
  po_id integer not null references public.pos (id),
  product_id integer not null references public.products (id),
  po_qty integer not null check (po_qty >= 0),
  supplied_qty integer not null check (supplied_qty >= 0),
  rate real,
  reason_id smallint not null references public.reasons (id)
);
create index lines_month_idx on public.lines (month);

alter table public.reasons enable row level security;
alter table public.products enable row level security;
alter table public.pos enable row level security;
alter table public.lines enable row level security;
revoke all on public.reasons, public.products, public.pos, public.lines from anon, authenticated;
grant select, insert on public.reasons, public.products, public.pos, public.lines to authenticated;
grant update on public.products, public.pos to authenticated;
grant delete on public.lines to authenticated;

create policy "members read" on public.reasons for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.reasons for insert to authenticated with check ((select private.is_admin()));
create policy "members read" on public.products for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.products for insert to authenticated with check ((select private.is_admin()));
create policy "admins edit" on public.products for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "members read" on public.pos for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.pos for insert to authenticated with check ((select private.is_admin()));
create policy "admins edit" on public.pos for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "members read" on public.lines for select to authenticated using ((select private.is_member()));
create policy "admins add" on public.lines for insert to authenticated with check ((select private.is_admin()));
create policy "admins delete" on public.lines for delete to authenticated using ((select private.is_admin()));

-- Replaces one month in a single transaction. p_data holds each list once, and lines point into them by position:
--   customers [[name, display_name, channel]], reasons [name],
--   products [[article, pcode, sku, category, brand, description]],
--   pos [[po_number, customer, branch, po_date, expiry_date, appointment_date]],
--   lines [[po, product, reason, po_qty, supplied_qty, rate]]
create function public.save_month(p_month date, p_file_name text, p_notes jsonb, p_data jsonb)
returns bigint language plpgsql security invoker
set search_path = '' set statement_timeout = '60s' as $$
declare
  v_upload bigint;
  v_lines integer := jsonb_array_length(p_data -> 'lines');
  v_saved integer;
  v_customers smallint[];
  v_reasons smallint[];
  v_products integer[];
  v_pos integer[];
begin
  if not private.is_admin() then
    raise exception 'Only an admin can upload a workbook';
  end if;
  if coalesce(v_lines, 0) = 0 then
    raise exception 'The workbook has no PO lines';
  end if;

  insert into public.customers (name, display_name, channel)
  select v ->> 0, v ->> 1, v ->> 2 from jsonb_array_elements(p_data -> 'customers') as t(v)
  on conflict (name) do nothing;
  select array_agg(c.id order by t.n) into v_customers
  from jsonb_array_elements(p_data -> 'customers') with ordinality as t(v, n)
  join public.customers c on c.name = v ->> 0;

  insert into public.reasons (name)
  select v from jsonb_array_elements_text(p_data -> 'reasons') as t(v)
  on conflict (name) do nothing;
  select array_agg(r.id order by t.n) into v_reasons
  from jsonb_array_elements_text(p_data -> 'reasons') with ordinality as t(v, n)
  join public.reasons r on r.name = v;

  insert into public.products (article_number, pcode, sku, category, brand, description)
  select v ->> 0, v ->> 1, v ->> 2, v ->> 3, v ->> 4, v ->> 5 from jsonb_array_elements(p_data -> 'products') as t(v)
  on conflict (article_number, pcode, sku, category, brand) do nothing;
  select array_agg(p.id order by t.n) into v_products
  from jsonb_array_elements(p_data -> 'products') with ordinality as t(v, n)
  join public.products p on p.article_number = v ->> 0 and p.pcode = v ->> 1 and p.sku = v ->> 2
    and p.category = v ->> 3 and p.brand = v ->> 4;

  -- The same PO can appear in two months. Keep the latest dates, whichever file is uploaded last.
  insert into public.pos as o (po_number, customer_id, branch, po_date, expiry_date, appointment_date)
  select v ->> 0, v_customers[(v ->> 1)::integer + 1], v ->> 2, (v ->> 3)::date, (v ->> 4)::date, (v ->> 5)::date
  from jsonb_array_elements(p_data -> 'pos') as t(v)
  on conflict (po_number, customer_id) do update set
    branch = coalesce(nullif(excluded.branch, ''), o.branch),
    po_date = coalesce(o.po_date, excluded.po_date),
    expiry_date = greatest(o.expiry_date, excluded.expiry_date),
    appointment_date = greatest(o.appointment_date, excluded.appointment_date);
  select array_agg(o.id order by t.n) into v_pos
  from jsonb_array_elements(p_data -> 'pos') with ordinality as t(v, n)
  join public.pos o on o.po_number = v ->> 0 and o.customer_id = v_customers[(v ->> 1)::integer + 1];

  delete from public.lines where month = p_month;
  insert into public.lines (month, po_id, product_id, reason_id, po_qty, supplied_qty, rate)
  select p_month, v_pos[(v ->> 0)::integer + 1], v_products[(v ->> 1)::integer + 1],
    v_reasons[(v ->> 2)::integer + 1], (v ->> 3)::integer, (v ->> 4)::integer, (v ->> 5)::real
  from jsonb_array_elements(p_data -> 'lines') as t(v);
  get diagnostics v_saved = row_count;
  if v_saved <> v_lines then
    raise exception 'Only % of % lines could be saved', v_saved, v_lines;
  end if;

  insert into public.uploads (month, file_name, line_count, po_units, supplied_units, notes)
  select p_month, p_file_name, count(*), sum(po_qty), sum(supplied_qty), p_notes
  from public.lines where month = p_month
  returning id into v_upload;
  return v_upload;
end $$;

-- Closed PO lines of one month (everything except "Open PO"), summed to the grain the pages filter on.
create function public.month_facts(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
    select to_char(p_month, 'YYYY-MM') as month, c.channel, c.display_name as customer,
      coalesce(nullif(p.category, ''), 'Unmapped') as category, coalesce(nullif(p.brand, ''), 'Unmapped') as brand,
      r.name as reason, sum(l.po_qty) as po, sum(l.supplied_qty) as supplied
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.products p on p.id = l.product_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name <> 'Open PO'
    group by 2, 3, 4, 5, 6
  ) f;
$$;

create function public.month_skus(p_month date, p_category text default null, p_brand text default null,
  p_customer text default null) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(s) order by s.short desc, s.sku), '[]'::jsonb) from (
    select coalesce(nullif(p.category, ''), 'Unmapped') as category, coalesce(nullif(p.brand, ''), 'Unmapped') as brand,
      coalesce(nullif(p.sku, ''), nullif(p.description, ''), p.article_number) as sku,
      string_agg(distinct nullif(p.pcode, ''), ', ') as pcode,
      sum(l.po_qty) as po, sum(l.supplied_qty) as supplied, sum(l.po_qty - l.supplied_qty) as short,
      coalesce(sum(l.po_qty - l.supplied_qty) filter (where r.name = 'Allocation Issue'), 0) as allocation_short
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.products p on p.id = l.product_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name <> 'Open PO'
      and (p_category is null or coalesce(nullif(p.category, ''), 'Unmapped') = p_category)
      and (p_brand is null or coalesce(nullif(p.brand, ''), 'Unmapped') = p_brand)
      and (p_customer is null or c.display_name = p_customer)
    group by 1, 2, 3
  ) s;
$$;

create function public.month_open_pos(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f) order by f.expiry_date, f.po_number), '[]'::jsonb) from (
    select o.po_number, c.display_name as customer, c.channel, nullif(o.branch, '') as branch,
      o.po_date, o.expiry_date, count(*) as lines, sum(l.po_qty) as units,
      round(sum(l.po_qty * l.rate::numeric)) as value
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name = 'Open PO'
    group by o.id, c.display_name, c.channel
  ) f;
$$;

create function public.storage_used() returns bigint
language sql stable security invoker set search_path = '' as $$
  select pg_database_size(current_database());
$$;

revoke all on function public.save_month(date, text, jsonb, jsonb), public.month_facts(date),
  public.month_skus(date, text, text, text), public.month_open_pos(date), public.storage_used() from public, anon;
grant execute on function public.save_month(date, text, jsonb, jsonb), public.month_facts(date),
  public.month_skus(date, text, text, text), public.month_open_pos(date), public.storage_used() to authenticated;

-- Carry over the lines already saved.
insert into public.reasons (name) select distinct reason from public.po_lines;
insert into public.products (article_number, pcode, sku, category, brand, description)
  select article_number, coalesce(pcode, ''), coalesce(sku, ''), coalesce(category, ''), coalesce(brand, ''),
    min(coalesce(description, ''))
  from public.po_lines group by 1, 2, 3, 4, 5;
insert into public.pos (po_number, customer_id, branch, po_date, expiry_date, appointment_date)
  select l.po_number, c.id, coalesce(min(l.branch), ''), min(l.po_date), max(l.expiry_date), max(l.appointment_date)
  from public.po_lines l join public.customers c on c.name = l.customer group by 1, 2;
insert into public.lines (month, po_id, product_id, reason_id, po_qty, supplied_qty, rate)
  select l.month, o.id, p.id, r.id, l.po_qty, l.supplied_qty, l.rate
  from public.po_lines l
  join public.customers c on c.name = l.customer
  join public.pos o on o.po_number = l.po_number and o.customer_id = c.id
  join public.products p on p.article_number = l.article_number and p.pcode = coalesce(l.pcode, '')
    and p.sku = coalesce(l.sku, '') and p.category = coalesce(l.category, '') and p.brand = coalesce(l.brand, '')
  join public.reasons r on r.name = l.reason;

do $$
begin
  if (select row(count(*), sum(po_qty), sum(supplied_qty)) from public.lines)
     is distinct from (select row(count(*), sum(po_qty), sum(supplied_qty)) from public.po_lines) then
    raise exception 'Carried-over lines do not match po_lines';
  end if;
end $$;
