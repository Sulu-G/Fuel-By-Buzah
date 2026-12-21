-- v8: promotion stats.
--  * Checkout asks "How did you hear about us?" → saved in orders.contact.heardFrom.
--  * get_shop returns public stats for social proof: meals served, protein delivered, most-ordered meals.
--    Only confirmed orders from settings.statsSince on count (test orders before launch are left out),
--    and the page shows the counters only once settings.publicStatsMin meals have been served.

create or replace function fuel_private.shop_stats(p_owner uuid, p_s jsonb, p_today date)
returns jsonb
language sql
stable
set search_path to ''
as $$
  with since as (
    select coalesce(nullif(p_s ->> 'statsSince', '')::date, date '2026-12-21') as d
  ),
  lines as (
    select o.week_of, i ->> 'mealId' as meal_id, (i ->> 'qty')::int as qty
      from public.orders o, jsonb_array_elements(o.items) i, since
     where o.owner_id = p_owner and o.status = 'confirmed' and o.week_of >= since.d
  ),
  served as (
    select coalesce(sum(l.qty), 0) as meals,
           coalesce(sum(l.qty * coalesce(nullif(m.macros ->> 'protein', '')::numeric, 0)), 0) as protein
      from lines l left join public.meals m on m.owner_id = p_owner and m.id = l.meal_id
     where l.week_of + 6 <= p_today
  ),
  recent as (
    select l.meal_id, sum(l.qty) as qty
      from lines l
     where l.week_of >= p_today - 28
     group by l.meal_id
    having sum(l.qty) >= 3
     order by sum(l.qty) desc
     limit 2
  )
  select jsonb_build_object(
    'mealsServed', (select meals from served),
    'proteinG',    (select round(protein) from served),
    'topMealIds',  coalesce((select jsonb_agg(meal_id order by qty desc) from recent), '[]'::jsonb),
    'minToShow',   coalesce((p_s ->> 'publicStatsMin')::int, 25)
  );
$$;

-- get_shop: add the stats.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.get_shop(text)'::regprocedure);
  if position('shop_stats' in d) = 0 then
    d := regexp_replace(d,
      '(''today'',\s+\(now\(\) at time zone v_tz\)::date,)',
      E'\\1\n    ''stats'',        fuel_private.shop_stats(v_owner, v_s, (now() at time zone v_tz)::date),');
    if position('shop_stats' in d) = 0 then raise exception 'get_shop: today line not found'; end if;
    execute d;
  end if;
end $$;

-- place_order: keep the "How did you hear about us?" answer with the order.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.place_order(text,jsonb)'::regprocedure);
  if position('heardFrom' in d) = 0 then
    d := replace(d,
      $r$'address', v_address, 'targets', v_targets);$r$,
      $r$'address', v_address, 'targets', v_targets,
                               'heardFrom', case when p_order ->> 'heardFrom' in ('instagram', 'tiktok', 'facebook', 'friend', 'coworker', 'card', 'flyer', 'other')
                                                 then p_order ->> 'heardFrom' else '' end);$r$);
    if position('heardFrom' in d) = 0 then raise exception 'place_order: contact line not found'; end if;
    execute d;
  end if;
end $$;
