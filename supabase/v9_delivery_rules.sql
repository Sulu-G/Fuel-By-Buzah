-- v9: delivery rules. Same rules as FuelLogic.deliveryRules / orderTotals in js/logic.js.
-- Settings (in settings.data):
--   pickupOnline       false → online orders are delivery only (default true)
--   minMeals           3     → online orders need at least 3 full meals (default 0 = no minimum)
--   freeDeliveryMeals  6     → delivery is free from 6 full meals (default 0 = never free)
--   qtyTierMinPrice    8     → meals under $8 are add-ons: they don't count toward either number
-- Orders you enter yourself in the manager can still be pickup and have no minimum.

create or replace function fuel_private.price_order(p_owner uuid, p_s jsonb, p_items jsonb, p_fulfillment text, p_late numeric, p_week date)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_item      jsonb;
  v_clean     jsonb := '[]'::jsonb;
  v_seen      text[] := '{}';
  v_meal_id   text;
  v_qty       int;
  v_meal      record;
  v_sold      int;
  v_left      int;
  v_total_qty int := 0;
  v_full_qty  int := 0;
  v_free_at   int := greatest(coalesce(round((p_s ->> 'freeDeliveryMeals')::numeric), 0), 0);
  v_subtotal  numeric := 0;
  v_discount  numeric := 0;
  v_taxable   numeric;
  v_tax       numeric;
  v_delivery  numeric := 0;
  v_free      boolean := false;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Add at least one meal.';
  end if;
  if jsonb_array_length(p_items) > 30 then
    raise exception 'Too many different meals in one order.';
  end if;
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_meal_id := v_item ->> 'mealId';
    if coalesce(v_item ->> 'qty', '') !~ '^[0-9]{1,3}$' then
      raise exception 'Meal quantities must be whole numbers.';
    end if;
    v_qty := (v_item ->> 'qty')::int;
    if v_qty < 1 or v_qty > 50 then
      raise exception 'Each meal quantity must be between 1 and 50.';
    end if;
    if v_meal_id = any (v_seen) then
      raise exception 'The same meal is listed twice.';
    end if;
    v_seen := v_seen || v_meal_id;
    select m.name, m.price, m.weekly_limit into v_meal
      from public.meals m where m.owner_id = p_owner and m.id = v_meal_id and m.active
      for update;
    if not found then
      raise exception 'One of the meals is no longer on the menu. Please refresh the page.';
    end if;
    if v_meal.weekly_limit is not null then
      select coalesce(sum((i ->> 'qty')::int), 0) into v_sold
        from public.orders o, jsonb_array_elements(o.items) i
       where o.owner_id = p_owner and o.week_of = p_week and o.status in ('pending', 'confirmed') and i ->> 'mealId' = v_meal_id;
      v_left := greatest(v_meal.weekly_limit - v_sold, 0);
      if v_qty > v_left then
        if v_left = 0 then
          raise exception '% is sold out for this week.', v_meal.name;
        end if;
        raise exception 'Only % % left this week.', v_left, v_meal.name;
      end if;
    end if;
    v_total_qty := v_total_qty + v_qty;
    if v_meal.price >= coalesce((p_s ->> 'qtyTierMinPrice')::numeric, 0) then
      v_full_qty := v_full_qty + v_qty;
    end if;
    v_subtotal  := v_subtotal + round(fuel_private.tier_unit_price(p_s, v_meal.price, v_qty) * v_qty, 2);
    v_clean     := v_clean || jsonb_build_object('mealId', v_meal_id, 'qty', v_qty);
  end loop;
  if v_total_qty > 60 then
    raise exception 'Orders are limited to 60 meals. Please contact us for bigger orders.';
  end if;

  if p_fulfillment = 'pickup' then
    v_discount := round(v_subtotal * coalesce((p_s ->> 'pickupDiscountPct')::numeric, 0) / 100, 2);
  end if;
  v_taxable := v_subtotal - v_discount;
  v_tax     := round(v_taxable * coalesce((p_s ->> 'taxRatePct')::numeric, 0) / 100, 2);
  if p_fulfillment = 'delivery' then
    v_free := v_free_at > 0 and v_full_qty >= v_free_at;
    if not v_free then
      v_delivery := round(coalesce((p_s ->> 'deliveryFee')::numeric, 0), 2);
    end if;
  end if;
  return jsonb_build_object('items', v_clean, 'mealCount', v_total_qty, 'fullMealCount', v_full_qty, 'subtotal', v_subtotal,
                            'discount', v_discount, 'tax', v_tax, 'deliveryFee', v_delivery, 'freeDelivery', v_free,
                            'lateFee', coalesce(p_late, 0),
                            'total', v_taxable + v_tax + v_delivery + coalesce(p_late, 0));
end;
$$;

-- place_order: delivery only when pickupOnline is false, and a minimum number of full meals.
do $$
declare d text;
begin
  d := pg_get_functiondef('public.place_order(text,jsonb)'::regprocedure);
  if position('pickupOnline' in d) = 0 then
    d := replace(d,
$o$  if v_fulfillment = 'delivery' and length(v_address) < 5 then$o$,
$n$  if v_fulfillment = 'pickup' and not coalesce((v_s ->> 'pickupOnline')::boolean, true) then
    raise exception 'We only deliver right now. Please enter a delivery address.';
  end if;
  if v_fulfillment = 'delivery' and length(v_address) < 5 then$n$);
    d := replace(d,
$o$  v_price := fuel_private.price_order(v_owner, v_s, p_order -> 'items', v_fulfillment, v_late, v_week);$o$,
$n$  v_price := fuel_private.price_order(v_owner, v_s, p_order -> 'items', v_fulfillment, v_late, v_week);
  if coalesce(round((v_s ->> 'minMeals')::numeric), 0) > 0
     and (v_price ->> 'fullMealCount')::int < round((v_s ->> 'minMeals')::numeric) then
    raise exception 'Orders need at least % meals. Add-ons don''t count.', round((v_s ->> 'minMeals')::numeric);
  end if;$n$);
    if position('pickupOnline' in d) = 0 or position('fullMealCount' in d) = 0 then
      raise exception 'v9: place_order did not match; nothing changed.';
    end if;
    execute d;
  end if;
end $$;
