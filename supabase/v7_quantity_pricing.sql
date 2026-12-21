-- v7: quantity pricing — the more of ONE meal in an order, the lower the price of each.
-- Settings (in settings.data):
--   qtyTiers        [{"minQty":3,"off":1},{"minQty":5,"off":2}]  → $1 off each at 3+, $2 off each at 5+
--   qtyTierMinPrice 8                                             → meals under $8 (add-ons) stay full price
-- Same rule as FuelLogic.tierUnitPrice in js/logic.js.

create or replace function fuel_private.tier_unit_price(p_s jsonb, p_price numeric, p_qty int)
returns numeric
language sql
immutable
set search_path to ''
as $$
  select case
    when p_price < coalesce((p_s ->> 'qtyTierMinPrice')::numeric, 0) then p_price
    else greatest(p_price - coalesce((
      select max(round((t ->> 'off')::numeric, 2))
        from jsonb_array_elements(case when jsonb_typeof(p_s -> 'qtyTiers') = 'array' then p_s -> 'qtyTiers' else '[]'::jsonb end) t
       where round((t ->> 'minQty')::numeric) >= 2
         and (t ->> 'off')::numeric > 0
         and p_qty >= round((t ->> 'minQty')::numeric)
    ), 0), 0)
  end;
$$;

-- price_order: charge the tiered unit price.
do $$
declare d text;
begin
  d := pg_get_functiondef('fuel_private.price_order(uuid,jsonb,jsonb,text,numeric,date)'::regprocedure);
  if position('tier_unit_price' in d) = 0 then
    d := replace(d, 'round(v_meal.price * v_qty, 2)', 'round(fuel_private.tier_unit_price(p_s, v_meal.price, v_qty) * v_qty, 2)');
    if position('tier_unit_price' in d) = 0 then raise exception 'price_order: pricing line not found'; end if;
    execute d;
  end if;
end $$;

-- get_shop: send the tiers to the ordering page.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.get_shop(text)'::regprocedure);
  if position('qtyTiers' in d) = 0 then
    d := regexp_replace(d,
      '(''plansEnabled'',\s+coalesce\(\(v_s ->> ''plansEnabled''\)::boolean, true\))',
      E'\\1,\n      ''qtyTiers'',          case when jsonb_typeof(v_s -> ''qtyTiers'') = ''array'' then v_s -> ''qtyTiers'' else ''[]''::jsonb end,\n      ''qtyTierMinPrice'',   coalesce((v_s ->> ''qtyTierMinPrice'')::numeric, 0)');
    if position('qtyTiers' in d) = 0 then raise exception 'get_shop: settings block not found'; end if;
    execute d;
  end if;
end $$;
