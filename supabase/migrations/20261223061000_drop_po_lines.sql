-- Everything in po_lines was copied and checked by the previous migration.
drop function public.replace_month(date, text, jsonb, jsonb);
drop function public.fill_facts();
drop function public.sku_list(date, text, text, text);
drop function public.open_pos(date);
drop table public.po_lines;
