-- A PO can be delivered in two months with a different appointment in each, so the date is kept per month's lines.
alter table public.lines add column appointment_date date;
update public.lines l set appointment_date = o.appointment_date
from public.pos o
where o.id = l.po_id and date_trunc('month', o.appointment_date)::date = l.month;

create or replace function public.save_month(p_month date, p_file_name text, p_notes jsonb, p_data jsonb)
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
  v_appointments date[];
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
  select array_agg(o.id order by t.n), array_agg((v ->> 5)::date order by t.n) into v_pos, v_appointments
  from jsonb_array_elements(p_data -> 'pos') with ordinality as t(v, n)
  join public.pos o on o.po_number = v ->> 0 and o.customer_id = v_customers[(v ->> 1)::integer + 1];

  delete from public.lines where month = p_month;
  insert into public.lines (month, po_id, product_id, reason_id, po_qty, supplied_qty, rate, appointment_date)
  select p_month, v_pos[(v ->> 0)::integer + 1], v_products[(v ->> 1)::integer + 1],
    v_reasons[(v ->> 2)::integer + 1], (v ->> 3)::integer, (v ->> 4)::integer, (v ->> 5)::real,
    v_appointments[(v ->> 0)::integer + 1]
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

-- Week 1 is days 1-7, week 4 is day 22 to the end. Week 0 has no appointment date in this month.
create or replace function public.month_weeks(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
    select c.channel, c.display_name as customer,
      case when date_trunc('month', l.appointment_date)::date = p_month
        then least(4, (extract(day from l.appointment_date)::integer - 1) / 7 + 1) else 0 end as week,
      sum(l.po_qty) as po, sum(l.supplied_qty) as supplied
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name <> 'Open PO'
    group by 1, 2, 3
  ) f;
$$;
