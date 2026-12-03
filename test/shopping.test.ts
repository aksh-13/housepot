import { beforeEach, expect, test } from "vitest";
import { addItems, markBought, putBack, removeItem, shoppingList } from "@/domain/shopping";
import { db, makeHouse, resetDb, type TestHouse } from "./helpers";

const NOW = new Date("2026-12-01T17:00:00Z");
const later = (hours: number) => new Date(NOW.getTime() + hours * 3600_000);

let house: TestHouse;
let ana: string;
let ben: string;

beforeEach(async () => {
  await resetDb();
  house = await makeHouse(2, { moneyMode: "etransfer" });
  [ana, ben] = house.members.map((m) => m.memberId);
});

const add = (text: string, memberId = ana, now = NOW) =>
  addItems(db, { houseId: house.houseId, memberId, text, now });
const list = (now = NOW) => shoppingList(db, house.houseId, now);
const names = async (now = NOW) => {
  const l = await list(now);
  return { needed: l.needed.map((i) => i.name), bought: l.bought.map((i) => i.name) };
};
const idOf = async (name: string) =>
  (
    await db.query<{ id: string }>("select id from shopping_items where name = $1 order by added_at desc", [
      name,
    ])
  ).rows[0].id;

test("anyone in the house adds to the list, and everyone sees it with who added it", async () => {
  expect(await add("Milk")).toEqual({ ok: true, added: ["Milk"], already: [] });
  expect(await add("Bin bags", ben, later(1))).toMatchObject({ ok: true, added: ["Bin bags"] });
  const { needed, bought } = await list();
  expect(needed.map((i) => [i.name, i.addedByName])).toEqual([
    ["Milk", "Ana"],
    ["Bin bags", "Ben"],
  ]);
  expect(bought).toEqual([]);
});

test("several things can be added at once, separated by commas or lines", async () => {
  expect(await add("eggs,  oat   milk\n dish soap ,, ")).toEqual({
    ok: true,
    added: ["eggs", "oat milk", "dish soap"],
    already: [],
  });
  expect((await names()).needed).toEqual(["eggs", "oat milk", "dish soap"]);
});

test("something already waiting to be bought is not listed twice, whatever its capitals", async () => {
  await add("Milk");
  expect(await add("milk, Eggs, EGGS", ben, later(1))).toEqual({
    ok: true,
    added: ["Eggs"],
    already: ["milk"],
  });
  expect((await names()).needed).toEqual(["Milk", "Eggs"]);
});

test("an empty line, or a name that is too long, is refused", async () => {
  expect(await add("  , ")).toEqual({ ok: false, error: "Say what the house needs." });
  const long = await add("x".repeat(81));
  expect(long.ok).toBe(false);
  expect((await names()).needed).toEqual([]);
});

test("the list holds a hundred things to buy at most", async () => {
  const hundred = Array.from({ length: 100 }, (_, i) => `thing ${i}`).join(",");
  expect((await add(hundred)).ok).toBe(true);
  expect(await add("one more")).toEqual({
    ok: false,
    error: "The list is full. Tick off or remove something first.",
  });
});

test("ticking something off moves it to bought, with who bought it", async () => {
  await add("Milk, Eggs");
  expect(await markBought(db, { itemId: await idOf("Milk"), memberId: ben, now: later(2) })).toEqual({
    ok: true,
  });
  const { needed, bought } = await list(later(3));
  expect(needed.map((i) => i.name)).toEqual(["Eggs"]);
  expect(bought.map((i) => [i.name, i.boughtByName, i.boughtAt])).toEqual([["Milk", "Ben", later(2)]]);
});

test("two housemates ticking the same thing: the first one bought it", async () => {
  await add("Milk");
  const itemId = await idOf("Milk");
  await markBought(db, { itemId, memberId: ben, now: later(1) });
  expect(await markBought(db, { itemId, memberId: ana, now: later(2) })).toEqual({ ok: true });
  expect((await list(later(2))).bought.map((i) => i.boughtByName)).toEqual(["Ben"]);
});

test("once bought, the same thing can be added again for next time", async () => {
  await add("Milk");
  await markBought(db, { itemId: await idOf("Milk"), memberId: ben, now: later(1) });
  expect(await add("milk", ana, later(2))).toMatchObject({ ok: true, added: ["milk"] });
  expect(await names(later(2))).toEqual({ needed: ["milk"], bought: ["Milk"] });
});

test("a tick made by mistake can be put back, unless it has been added again since", async () => {
  await add("Milk");
  const itemId = await idOf("Milk");
  await markBought(db, { itemId, memberId: ben, now: later(1) });
  expect(await putBack(db, { itemId, memberId: ana, now: later(2) })).toEqual({ ok: true });
  expect(await names(later(2))).toEqual({ needed: ["Milk"], bought: [] });

  await markBought(db, { itemId, memberId: ben, now: later(3) });
  await add("Milk", ana, later(4));
  expect(await putBack(db, { itemId, memberId: ana, now: later(5) })).toEqual({
    ok: false,
    error: "Milk is already on the list.",
  });
});

test("something added by mistake can be removed by any housemate", async () => {
  await add("Milk, Eggs");
  expect(await removeItem(db, { itemId: await idOf("Milk"), memberId: ben, now: later(1) })).toEqual({
    ok: true,
  });
  expect(await names(later(1))).toEqual({ needed: ["Eggs"], bought: [] });
  expect(await add("Milk", ana, later(2))).toMatchObject({ ok: true, added: ["Milk"] });
});

test("bought things drop off the list after a week", async () => {
  await add("Milk");
  await markBought(db, { itemId: await idOf("Milk"), memberId: ben, now: later(1) });
  expect((await names(later(1 + 7 * 24 - 1))).bought).toEqual(["Milk"]);
  expect((await names(later(1 + 7 * 24 + 1))).bought).toEqual([]);
});

test("only housemates of this house can add, tick, put back or remove", async () => {
  await add("Milk");
  const itemId = await idOf("Milk");
  const other = await makeHouse(1, { moneyMode: "etransfer" });
  const outsider = other.members[0].memberId;
  const refused = { ok: false, error: "Only housemates can do that." };
  expect(await add("Eggs", outsider)).toEqual(refused);
  expect(await markBought(db, { itemId, memberId: outsider, now: NOW })).toEqual(refused);
  expect(await removeItem(db, { itemId, memberId: outsider, now: NOW })).toEqual(refused);
  expect(await putBack(db, { itemId, memberId: outsider, now: NOW })).toEqual(refused);
  expect(await markBought(db, { itemId: "not-an-id", memberId: ana, now: NOW })).toEqual(refused);
  expect(await names()).toEqual({ needed: ["Milk"], bought: [] });
  // The other house's own list is separate.
  expect((await shoppingList(db, other.houseId, NOW)).needed).toEqual([]);
});
