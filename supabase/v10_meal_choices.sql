-- v10: meal choices (e.g. Bacon: beef / turkey / none) + delivery settings sent to the order page.
-- meals.options = [{ "id": "bacon", "label": "Bacon", "choices": [
--   { "id": "beef",   "label": "Beef bacon" },
--   { "id": "turkey", "label": "Turkey bacon", "price": 0, "macros": { "cal": -30, "protein": 2, "fat": -2 },
--     "swap": { "item": "crumbled beef bacon", "to": "crumbled turkey bacon" } },
--   { "id": "none",   "label": "No bacon", "macros": { "cal": -90, "protein": -8, "fat": -5 },
--     "swap": { "item": "crumbled beef bacon", "to": "" } } ] }]
-- Only the first option group is used. The first choice is the default and matches the meal's own
-- price, macros and ingredients; others list changes: price (+/- $), macros (+/-), swap (ingredient).
-- Order items carry "choice": { "mealId": "...", "qty": 2, "choice": "turkey" }.
-- Quantity deals and weekly limits count all choices of a meal together.
-- Same rules as FuelLogic (js/logic.js): mealChoices, itemPrice, itemMacros, orderTotals.

-- 1) Order page gets the delivery settings (v9) ---------------------------------------------
do $$
declare d text;
begin
  d := pg_get_functiondef('public.get_shop(text)'::regprocedure);
  if position('freeDeliveryMeals' in d) = 0 then
    d := replace(d,
$o$      'qtyTierMinPrice',   coalesce((v_s ->> 'qtyTierMinPrice')::numeric, 0)
    ),$o$,
$n$      'qtyTierMinPrice',   coalesce((v_s ->> 'qtyTierMinPrice')::numeric, 0),
      'pickupOnline',      coalesce((v_s ->> 'pickupOnline')::boolean, true),
      'minMeals',          coalesce(round((v_s ->> 'minMeals')::numeric), 0),
      'freeDeliveryMeals', coalesce(round((v_s ->> 'freeDeliveryMeals')::numeric), 0),
      'deliveryWindow',    coalesce(v_s ->> 'deliveryWindow', '')
    ),$n$);
    if position('freeDeliveryMeals' in d) = 0 then raise exception 'v10: get_shop settings did not match'; end if;
    execute d;
  end if;
end $$;

-- 2) Column + helpers ------------------------------------------------------------------------
alter table public.meals add column if not exists options jsonb not null default '[]'::jsonb;

create or replace function fuel_private.meal_choices(p_options jsonb)
returns jsonb
language sql
immutable
set search_path to ''
as $$
  select case when jsonb_typeof(p_options) = 'array' and jsonb_typeof(p_options -> 0 -> 'choices') = 'array'
              then p_options -> 0 -> 'choices' else '[]'::jsonb end;
$$;

create or replace function fuel_private.choice_label(p_options jsonb, p_choice text)
returns text
language sql
immutable
set search_path to ''
as $$
  select e.value ->> 'label' from jsonb_array_elements(fuel_private.meal_choices(p_options)) e where e.value ->> 'id' = p_choice limit 1;
$$;

-- 3) get_shop: send each meal's options ------------------------------------------------------
do $$
declare d text;
begin
  d := pg_get_functiondef('public.get_shop(text)'::regprocedure);
  if position('''options''' in d) = 0 then
    d := replace(d, $o$'photo', m.photo_url,$o$, $n$'photo', m.photo_url, 'options', m.options,$n$);
    if position('''options''' in d) = 0 then raise exception 'v10: get_shop menu did not match'; end if;
    execute d;
  end if;
end $$;

-- 4) price_order: choices --------------------------------------------------------------------
create or replace function fuel_private.price_order(p_owner uuid, p_s jsonb, p_items jsonb, p_fulfillment text, p_late numeric, p_week date)
returns jsonb
language plpgsql
set search_path to ''
as $$
declare
  v_item      jsonb;
  v_clean     jsonb := '[]'::jsonb;
  v_seen      text[] := '{}';
  v_meal_qty  jsonb := '{}'::jsonb;   -- mealId -> qty across choices
  v_lines     jsonb := '[]'::jsonb;   -- validated lines
  v_line      jsonb;
  v_meal_id   text;
  v_choice    text;
  v_choices   jsonb;
  v_ch        jsonb;
  v_qty       int;
  v_meal      record;
  v_sold      int;
  v_left      int;
  v_total_qty int := 0;
  v_full_qty  int := 0;
  v_free_at   int := greatest(coalesce(round((p_s ->> 'freeDeliveryMeals')::numeric), 0), 0);
  v_unit      numeric;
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

  -- Pass 1: validate each line and resolve its choice.
  for v_item in select * from jsonb_array_elements(p_items) loop
    v_meal_id := v_item ->> 'mealId';
    if coalesce(v_item ->> 'qty', '') !~ '^[0-9]{1,3}$' then
      raise exception 'Meal quantities must be whole numbers.';
    end if;
    v_qty := (v_item ->> 'qty')::int;
    if v_qty < 1 or v_qty > 50 then
      raise exception 'Each meal quantity must be between 1 and 50.';
    end if;
    select m.name, m.price, m.weekly_limit, m.options into v_meal
      from public.meals m where m.owner_id = p_owner and m.id = v_meal_id and m.active
      for update;
    if not found then
      raise exception 'One of the meals is no longer on the menu. Please refresh the page.';
    end if;
    v_choices := fuel_private.meal_choices(v_meal.options);
    v_choice  := null;
    v_ch      := null;
    if jsonb_array_length(v_choices) > 0 then
      v_choice := coalesce(nullif(v_item ->> 'choice', ''), v_choices -> 0 ->> 'id');
      select e.value into v_ch from jsonb_array_elements(v_choices) e where e.value ->> 'id' = v_choice limit 1;
      if v_ch is null then
        raise exception 'Please pick an option for %.', v_meal.name;
      end if;
    end if;
    if (v_meal_id || '|' || coalesce(v_choice, '')) = any (v_seen) then
      raise exception 'The same meal is listed twice.';
    end if;
    v_seen := v_seen || (v_meal_id || '|' || coalesce(v_choice, ''));
    v_meal_qty := v_meal_qty || jsonb_build_object(v_meal_id, coalesce((v_meal_qty ->> v_meal_id)::int, 0) + v_qty);
    v_lines := v_lines || jsonb_build_object('mealId', v_meal_id, 'qty', v_qty, 'choice', v_choice, 'name', v_meal.name,
                                             'price', v_meal.price + coalesce((v_ch ->> 'price')::numeric, 0),
                                             'basePrice', v_meal.price, 'limit', v_meal.weekly_limit);
  end loop;

  -- Weekly limits: all choices of a meal together.
  for v_line in select * from jsonb_array_elements(v_lines) loop
    v_meal_id := v_line ->> 'mealId';
    if v_line ->> 'limit' is not null then
      select coalesce(sum((i ->> 'qty')::int), 0) into v_sold
        from public.orders o, jsonb_array_elements(o.items) i
       where o.owner_id = p_owner and o.week_of = p_week and o.status in ('pending', 'confirmed') and i ->> 'mealId' = v_meal_id;
      v_left := greatest((v_line ->> 'limit')::int - v_sold, 0);
      if (v_meal_qty ->> v_meal_id)::int > v_left then
        if v_left = 0 then
          raise exception '% is sold out for this week.', v_line ->> 'name';
        end if;
        raise exception 'Only % % left this week.', v_left, v_line ->> 'name';
      end if;
    end if;
  end loop;

  -- Pass 2: price. Quantity deals use the meal's total across choices; add-ons use the meal's own price.
  for v_line in select * from jsonb_array_elements(v_lines) loop
    v_qty := (v_line ->> 'qty')::int;
    v_total_qty := v_total_qty + v_qty;
    if (v_line ->> 'basePrice')::numeric >= coalesce((p_s ->> 'qtyTierMinPrice')::numeric, 0) then
      v_full_qty := v_full_qty + v_qty;
      v_unit := greatest(fuel_private.tier_unit_price(p_s, (v_line ->> 'basePrice')::numeric, (v_meal_qty ->> (v_line ->> 'mealId'))::int)
                         + ((v_line ->> 'price')::numeric - (v_line ->> 'basePrice')::numeric), 0);
    else
      v_unit := (v_line ->> 'price')::numeric;
    end if;
    v_subtotal := v_subtotal + round(v_unit * v_qty, 2);
    v_clean := v_clean || case when v_line ->> 'choice' is null
                               then jsonb_build_object('mealId', v_line ->> 'mealId', 'qty', v_qty)
                               else jsonb_build_object('mealId', v_line ->> 'mealId', 'qty', v_qty, 'choice', v_line ->> 'choice') end;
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

-- 5) Order tracking, weekly plans: show and keep the choice ---------------------------------
do $$
declare d text;
begin
  d := pg_get_functiondef('public.track_order(text,text,text)'::regprocedure);
  if position('choice_label' in d) = 0 then
    d := replace(d, $o$jsonb_build_object('name', coalesce(m.name, 'Meal'), 'qty'$o$,
                    $n$jsonb_build_object('name', coalesce(m.name, 'Meal') || coalesce(' (' || fuel_private.choice_label(m.options, i ->> 'choice') || ')', ''), 'qty'$n$);
    if position('choice_label' in d) = 0 then raise exception 'v10: track_order did not match'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('fuel_private.plan_json(uuid,text)'::regprocedure);
  if position('choice_label' in d) = 0 then
    d := replace(d, $o$jsonb_build_object('name', coalesce(m.name, 'Meal no longer offered'), 'qty'$o$,
                    $n$jsonb_build_object('name', coalesce(m.name || coalesce(' (' || fuel_private.choice_label(m.options, i ->> 'choice') || ')', ''), 'Meal no longer offered'), 'qty'$n$);
    if position('choice_label' in d) = 0 then raise exception 'v10: plan_json did not match'; end if;
    execute d;
  end if;

  d := pg_get_functiondef('fuel_private.generate_plan_orders(boolean)'::regprocedure);
  if position('''choice''' in d) = 0 then
    d := replace(d, $o$jsonb_build_object('mealId', v_item ->> 'mealId', 'qty', least((v_item ->> 'qty')::int, v_left))$o$,
                    $n$jsonb_strip_nulls(jsonb_build_object('mealId', v_item ->> 'mealId', 'qty', least((v_item ->> 'qty')::int, v_left), 'choice', v_item ->> 'choice'))$n$);
    if position('''choice''' in d) = 0 then raise exception 'v10: generate_plan_orders did not match'; end if;
    execute d;
  end if;
end $$;
