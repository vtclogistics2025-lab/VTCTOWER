-- Adds rupee values to the monthly figures, and a week-by-week view by appointment date.
create or replace function public.month_facts(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
    select to_char(p_month, 'YYYY-MM') as month, c.channel, c.display_name as customer,
      coalesce(nullif(p.category, ''), 'Unmapped') as category, coalesce(nullif(p.brand, ''), 'Unmapped') as brand,
      r.name as reason, sum(l.po_qty) as po, sum(l.supplied_qty) as supplied,
      coalesce(sum(l.po_qty * l.rate::numeric), 0) as po_value,
      coalesce(sum(l.supplied_qty * l.rate::numeric), 0) as supply_value
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.products p on p.id = l.product_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name <> 'Open PO'
    group by 2, 3, 4, 5, 6
  ) f;
$$;

-- Week 1 is days 1-7, week 4 is day 22 to the end. Week 0 has no appointment date in this month.
create function public.month_weeks(p_month date) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(f)), '[]'::jsonb) from (
    select c.channel, c.display_name as customer,
      case when date_trunc('month', o.appointment_date)::date = p_month
        then least(4, (extract(day from o.appointment_date)::integer - 1) / 7 + 1) else 0 end as week,
      sum(l.po_qty) as po, sum(l.supplied_qty) as supplied
    from public.lines l
    join public.pos o on o.id = l.po_id
    join public.customers c on c.id = o.customer_id
    join public.reasons r on r.id = l.reason_id
    where l.month = p_month and r.name <> 'Open PO'
    group by 1, 2, 3
  ) f;
$$;
revoke all on function public.month_weeks(date) from public, anon;
grant execute on function public.month_weeks(date) to authenticated;
