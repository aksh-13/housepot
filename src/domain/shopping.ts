import type { Db } from "@/db";
import { memberById } from "./houses";

/**
 * The house's shopping list. Anyone in the house adds what it is out of, and whoever buys something
 * ticks it off. It is only a list: no money moves and nobody is told. Whoever paid for the shop adds
 * a bill for it, the same as any other shared cost.
 *
 * Something still to buy is on the list once, however it is capitalised. Once bought it can be added
 * again for next time.
 */

export const MAX_ITEM_LENGTH = 80;
/** How many things can be waiting to be bought at once. */
export const MAX_NEEDED = 100;
/** Bought things stay on the page this long, so a tick made by mistake can be put back. */
export const BOUGHT_SHOWN_MS = 7 * 24 * 60 * 60_000;

type Fail = { ok: false; error: string };
const fail = (error: string): Fail => ({ ok: false, error });
const NOT_HOUSEMATE = "Only housemates can do that.";

export type ShoppingItem = {
  id: string;
  name: string;
  addedByMemberId: string;
  addedByName: string;
  addedAt: Date;
  boughtByMemberId: string | null;
  boughtByName: string | null;
  boughtAt: Date | null;
};

const NEEDED = "bought_at is null and removed_at is null";

/** "eggs,  oat   milk\n soap" is three things: split on commas and lines, spaces tidied, no repeats. */
function parseNames(text: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  for (const part of text.split(/[,\n]/)) {
    const name = part.trim().replace(/\s+/g, " ");
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return names;
}

async function activeIn(db: Db, houseId: string, memberId: string): Promise<boolean> {
  const member = await memberById(db, memberId);
  return Boolean(member && member.houseId === houseId && member.status === "active");
}

/**
 * Adds one thing, or several separated by commas or lines. Things already waiting to be bought are
 * left as they are and reported in `already`, so the page can say so.
 */
export async function addItems(
  db: Db,
  a: { houseId: string; memberId: string; text: string; now: Date },
): Promise<{ ok: true; added: string[]; already: string[] } | Fail> {
  if (!(await activeIn(db, a.houseId, a.memberId))) return fail(NOT_HOUSEMATE);
  const names = parseNames(a.text);
  if (names.length === 0) return fail("Say what the house needs.");
  if (names.some((n) => n.length > MAX_ITEM_LENGTH)) {
    return fail(`Keep each thing to ${MAX_ITEM_LENGTH} letters or fewer.`);
  }
  return db.tx(async (t) => {
    // One add at a time per house, so two people cannot take the list past its limit together.
    await t.query("select pg_advisory_xact_lock(hashtext($1))", [`shopping:${a.houseId}`]);
    const waiting = await t.query<{ name: string }>(
      `select lower(name) as name from shopping_items where house_id = $1 and ${NEEDED}`,
      [a.houseId],
    );
    const have = new Set(waiting.rows.map((r) => r.name));
    const fresh = names.filter((n) => !have.has(n.toLowerCase()));
    if (have.size + fresh.length > MAX_NEEDED) {
      return fail("The list is full. Tick off or remove something first.");
    }
    for (const [i, name] of fresh.entries()) {
      await t.query(
        "insert into shopping_items (house_id, name, added_by_member_id, added_at) values ($1, $2, $3, $4)",
        // A millisecond apart, so things typed together stay in the order they were typed.
        [a.houseId, name, a.memberId, new Date(a.now.getTime() + i)],
      );
    }
    return { ok: true as const, added: fresh, already: names.filter((n) => have.has(n.toLowerCase())) };
  });
}

type ItemRow = {
  id: string;
  house_id: string;
  name: string;
  bought_at: Date | null;
  removed_at: Date | null;
};

/** Reads an item and locks it, after checking the person asking lives in its house. */
async function lockItem(t: Db, itemId: string, memberId: string): Promise<ItemRow | null> {
  const { rows } = await t.query<ItemRow>(
    "select id, house_id, name, bought_at, removed_at from shopping_items where id::text = $1 for update",
    [itemId],
  );
  const item = rows[0];
  if (!item || !(await activeIn(t, item.house_id, memberId))) return null;
  return item;
}

type ItemArgs = { itemId: string; memberId: string; now: Date };

/** Ticks something off. If a housemate already did, it stays theirs. */
export async function markBought(db: Db, a: ItemArgs): Promise<{ ok: true } | Fail> {
  return db.tx(async (t) => {
    const item = await lockItem(t, a.itemId, a.memberId);
    if (!item) return fail(NOT_HOUSEMATE);
    if (item.removed_at) return fail(`${item.name} was taken off the list.`);
    if (!item.bought_at) {
      await t.query("update shopping_items set bought_at = $2, bought_by_member_id = $3 where id = $1", [
        item.id,
        a.now,
        a.memberId,
      ]);
    }
    return { ok: true as const };
  });
}

/** Undoes a tick made by mistake. */
export async function putBack(db: Db, a: ItemArgs): Promise<{ ok: true } | Fail> {
  return db.tx(async (t) => {
    const item = await lockItem(t, a.itemId, a.memberId);
    if (!item) return fail(NOT_HOUSEMATE);
    if (item.removed_at) return fail(`${item.name} was taken off the list.`);
    if (!item.bought_at) return { ok: true as const };
    const again = await t.query(
      `select 1 from shopping_items where house_id = $1 and lower(name) = lower($2) and ${NEEDED}`,
      [item.house_id, item.name],
    );
    if (again.rows.length > 0) return fail(`${item.name} is already on the list.`);
    await t.query("update shopping_items set bought_at = null, bought_by_member_id = null where id = $1", [
      item.id,
    ]);
    return { ok: true as const };
  });
}

/** Takes something off the list without it being bought. Any housemate can, as with adding. */
export async function removeItem(db: Db, a: ItemArgs): Promise<{ ok: true } | Fail> {
  return db.tx(async (t) => {
    const item = await lockItem(t, a.itemId, a.memberId);
    if (!item) return fail(NOT_HOUSEMATE);
    await t.query("update shopping_items set removed_at = coalesce(removed_at, $2) where id = $1", [
      item.id,
      a.now,
    ]);
    return { ok: true as const };
  });
}

/** What is left to buy, oldest first, and what was bought in the last week, newest first. */
export async function shoppingList(
  db: Db,
  houseId: string,
  now: Date,
): Promise<{ needed: ShoppingItem[]; bought: ShoppingItem[] }> {
  const { rows } = await db.query<ShoppingItem>(
    `select s.id, s.name, s.added_by_member_id as "addedByMemberId",
            coalesce(au.name, 'Housemate') as "addedByName", s.added_at as "addedAt",
            s.bought_by_member_id as "boughtByMemberId", s.bought_at as "boughtAt",
            case when s.bought_at is not null then coalesce(bu.name, 'Housemate') end as "boughtByName"
     from shopping_items s
     join members am on am.id = s.added_by_member_id join users au on au.id = am.user_id
     left join members bm on bm.id = s.bought_by_member_id left join users bu on bu.id = bm.user_id
     where s.house_id = $1 and s.removed_at is null and (s.bought_at is null or s.bought_at > $2)
     order by s.added_at, s.id`,
    [houseId, new Date(now.getTime() - BOUGHT_SHOWN_MS)],
  );
  const bought = rows
    .filter((r) => r.boughtAt)
    .sort((x, y) => (y.boughtAt?.getTime() ?? 0) - (x.boughtAt?.getTime() ?? 0));
  return { needed: rows.filter((r) => !r.boughtAt), bought };
}
