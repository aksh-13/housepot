import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, expect, test, vi } from "vitest";

// A visit is a page or an action: both start at requireMember. Only the request plumbing is faked.
const jar = new Map<string, string>();
// Work the app leaves for after the response. The tests wait for it with afterResponse().
const deferred = vi.hoisted(() => [] as Promise<unknown>[]);
const afterResponse = () => Promise.all(deferred.splice(0));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
  headers: async () => new Headers({ host: "housepot.test" }),
}));
vi.mock("next/server", () => ({
  after: (fn: () => unknown) => void deferred.push(Promise.resolve(fn())),
}));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import { APPROVAL_WINDOW_MS, submitDone, voteOnSubmission } from "@/domain/approvals";
import { requestCode, verifyCode } from "@/domain/auth";
import { ensureTurns, updateChore } from "@/domain/chores";
import { getHouse, setPaused } from "@/domain/houses";
import { choreBounty, memberBalance } from "@/domain/ledger";
import { savePhoto } from "@/domain/photos";
import { catchUp, runTick, textMisses } from "@/domain/tick";
import { houseTurns } from "@/domain/views";
import { requireMember } from "@/lib/current";
import { SESSION_COOKIE } from "@/lib/session";
import { fakePayments } from "@/providers/payments";
import { fakeSms } from "@/providers/sms";
import { diskStorage } from "@/providers/storage";
import { addChore, db, makeHouse, resetDb, type TestHouse } from "./helpers";

const BASE = "https://housepot.test";
const WED_NOON = new Date("2026-11-11T17:00:00Z"); // garbage is due Thu 21:00 Toronto = Fri 02:00Z
const LATE = new Date("2026-11-13T02:00:01Z");
const sms = fakeSms(db);
const storage = diskStorage(mkdtempSync(path.join(tmpdir(), "housepot-catchup-")));

let house: TestHouse;
let ids: string[];
let choreId: string;

beforeEach(async () => {
  await resetDb();
  jar.clear();
  await afterResponse();
  house = await makeHouse(3);
  ids = house.members.map((m) => m.memberId);
  const chore = await addChore(db, {
    houseId: house.houseId,
    memberId: ids[0],
    name: "Garbage",
    schedule: { kind: "weekly", weekday: 4 },
    deadlineTime: "21:00",
    now: WED_NOON,
  });
  if (!chore.ok) throw new Error(chore.error);
  choreId = chore.choreId;
  await ensureTurns(db, house.houseId, WED_NOON);
});

const theHouse = async () => (await getHouse(db, house.houseId))!;
const statuses = async () =>
  (await db.query("select status from turns order by due_at")).rows.map((r) => r.status);
const texts = async () => (await db.query("select to_phone, body from sms_outbox order by id")).rows;
const waitingTurnId = async () =>
  (await db.query<{ id: string }>("select id from turns where status = 'assigned'")).rows[0].id;
async function photo(memberId: string): Promise<string> {
  const r = await savePhoto(db, storage, {
    houseId: house.houseId,
    memberId,
    bytes: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]),
    contentType: "image/jpeg",
    now: WED_NOON,
  });
  if (!r.ok) throw new Error(r.error);
  return r.photoId;
}

test("catching up charges a turn past its deadline, opens it and hands out the next one, once", async () => {
  const missed = await catchUp(db, await theHouse(), LATE);
  expect(missed).toHaveLength(1);
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await choreBounty(db, choreId)).toBe(500);
  expect(await statuses()).toEqual(["open", "assigned"]);

  expect(await catchUp(db, await theHouse(), LATE)).toEqual([]);
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await statuses()).toEqual(["open", "assigned"]);
});

test("catching up leaves a turn alone until its deadline has passed", async () => {
  expect(await catchUp(db, await theHouse(), new Date("2026-11-13T02:00:00Z"))).toEqual([]);
  expect(await statuses()).toEqual(["assigned"]);
  expect(await memberBalance(db, ids[0])).toBe(2000);
});

test("a miss already charged by a visit is not charged or announced again by the scheduler", async () => {
  await db.query("update turns set reminded_morning_at = now(), reminded_final_at = now()");
  const missed = await catchUp(db, await theHouse(), LATE);
  await textMisses(db, sms, await theHouse(), missed, `${BASE}/house`);
  const told = await texts();
  expect(told).toHaveLength(3);
  expect(told[0]).toEqual({
    to_phone: house.members[0].phone,
    body: expect.stringMatching(/missed Garbage.*\$5.*\$15.*https:\/\/housepot\.test\/house/s),
  });
  for (const t of told.slice(1)) expect(t.body).toMatch(/Garbage is open.*\$5/s);

  const tick = await runTick(db, { sms, payments: fakePayments() }, new Date(LATE.getTime() + 60_000), BASE);
  expect(tick).toMatchObject({ misses: 0 });
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await texts()).toHaveLength(3);
});

test("a card house on its settlement date is left for the scheduler to settle, with nothing charged", async () => {
  await db.query("update houses set settlement_date = '2026-11-12' where id = $1", [house.houseId]);
  expect(await catchUp(db, await theHouse(), LATE)).toEqual([]);
  expect(await statuses()).toEqual(["assigned"]);
  expect(await memberBalance(db, ids[0])).toBe(2000);
});

test("proof nobody voted on for 48 hours counts at the next visit, and a late 'Not done' cannot undo it", async () => {
  const turnId = await waitingTurnId();
  const sent = await submitDone(db, {
    turnId,
    memberId: ids[0],
    photoIds: [await photo(ids[0])],
    now: WED_NOON,
  });
  if (!sent.ok) throw new Error(sent.error);
  const after48h = new Date(WED_NOON.getTime() + APPROVAL_WINDOW_MS + 60_000);

  expect(await catchUp(db, await theHouse(), after48h)).toEqual([]);
  expect(await statuses()).toEqual(["done", "assigned"]);
  expect(await memberBalance(db, ids[0])).toBe(2000);
  for (const voter of [ids[1], ids[2]]) {
    const late = await voteOnSubmission(db, {
      submissionId: sent.submissionId,
      memberId: voter,
      approve: false,
      now: after48h,
    });
    expect(late.ok).toBe(false);
  }
  expect(await statuses()).toEqual(["done", "assigned"]);
});

test("proof for a chore that has already expired says so plainly", async () => {
  const turnId = await waitingTurnId();
  await catchUp(db, await theHouse(), LATE);
  const sent = await submitDone(db, { turnId, memberId: ids[0], photoIds: [await photo(ids[0])], now: LATE });
  expect(sent).toEqual({
    ok: false,
    error: "The deadline has passed, so this one expired. It is open to the rest of the house now.",
  });
});

/** Signs the first housemate in, as the browser would be. */
async function signIn(): Promise<void> {
  const phone = house.members[0].phone;
  await requestCode(db, sms, phone, new Date());
  const sent = await db.query("select body from sms_outbox order by id desc limit 1");
  const session = await verifyCode(db, phone, sent.rows[0].body.match(/\b(\d{6})\b/)[1], new Date());
  jar.set(SESSION_COOKIE, session!.sessionToken);
  await db.query("truncate sms_outbox");
  // These tests run at the real time of day, so keep the end of term well clear of it.
  await db.query("update houses set settlement_date = '2099-01-01' where id = $1", [house.houseId]);
}

/** Moves the waiting turn's deadline into the past, as if the scheduler had not been round since. */
const makeOverdue = () =>
  db.query("update turns set due_at = now() - interval '1 minute' where status = 'assigned'");

test("opening any page settles an overdue turn first, so it shows as up for grabs and people are told", async () => {
  await signIn();
  await makeOverdue();
  const { member } = await requireMember();
  expect(member.id).toBe(ids[0]);
  const turns = await houseTurns(db, house.houseId);
  expect(turns.map((t) => t.status)).toEqual(["open", "assigned"]);
  expect(await memberBalance(db, ids[0])).toBe(1500);
  await afterResponse();
  expect(await texts()).toHaveLength(3);

  await requireMember();
  await afterResponse();
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await texts()).toHaveLength(3);
});

test("editing a chore just after its deadline does not wipe the miss", async () => {
  await signIn();
  await makeOverdue();
  const { member } = await requireMember("/house/chores");
  await updateChore(db, { choreId, memberId: member.id, deadlineTime: "22:00", now: new Date() });
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await choreBounty(db, choreId)).toBe(500);
});

test("pausing the house just after a deadline does not wipe the miss", async () => {
  await signIn();
  await makeOverdue();
  const { member } = await requireMember("/house/settings");
  await setPaused(db, { houseId: house.houseId, memberId: member.id, paused: true, now: new Date() });
  expect(await memberBalance(db, ids[0])).toBe(1500);
  expect(await choreBounty(db, choreId)).toBe(500);
});

test("a visit to a paused house charges nothing", async () => {
  await signIn();
  await db.query("update houses set paused = true where id = $1", [house.houseId]);
  await makeOverdue();
  await requireMember();
  await afterResponse();
  expect(await memberBalance(db, ids[0])).toBe(2000);
  expect(await texts()).toEqual([]);
});
