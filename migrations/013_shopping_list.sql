-- The house's shopping list: what it is out of, who put it on the list, and who bought it.
-- No money moves here. Whoever pays for the shop adds a bill for it.
create table shopping_items (
  id uuid primary key default gen_random_uuid(),
  house_id uuid not null references houses(id) on delete cascade,
  name text not null check (length(name) between 1 and 80),
  added_by_member_id uuid not null references members(id),
  added_at timestamptz not null,
  bought_by_member_id uuid references members(id),
  bought_at timestamptz,
  -- Taken off the list without being bought (added by mistake).
  removed_at timestamptz,
  check ((bought_at is null) = (bought_by_member_id is null))
);
create index shopping_items_house on shopping_items (house_id, added_at);
-- One line for each thing still to buy, whatever its capitals. Two people adding "milk" at the same
-- moment make one line.
create unique index shopping_items_needed on shopping_items (house_id, lower(name))
  where bought_at is null and removed_at is null;
