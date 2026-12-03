import Link from "next/link";
import { shoppingAddAction, shoppingItemAction } from "@/app/actions";
import { SubmitButton } from "@/components/buttons";
import { Flash, Masthead } from "@/components/frame";
import { LiveRefresh } from "@/components/live-refresh";
import { getDb } from "@/db";
import { MAX_ITEM_LENGTH, shoppingList } from "@/domain/shopping";
import { requireMember } from "@/lib/current";
import { ago } from "@/lib/format";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** The house's shopping list: what it is out of, and what was bought this week. */
export default async function ShoppingPage({ searchParams }: Props) {
  const { member, house } = await requireMember("/shopping");
  const now = new Date();
  const { needed, bought } = await shoppingList(getDb(), house.id, now);
  const canEdit = member.status === "active";
  const etransfer = house.moneyMode === "etransfer";
  const who = (memberId: string | null, name: string | null) => (memberId === member.id ? "you" : name);

  return (
    <main className="shell">
      <Masthead current="shopping" settle={etransfer} />
      <LiveRefresh />
      <Flash params={await searchParams} />
      <h1 className="house-name">Shopping list</h1>
      <p className="muted small" style={{ marginTop: "var(--space-2)" }}>
        What the house is out of. Anyone adds to it, and whoever buys something ticks it off.
      </p>

      {canEdit && (
        <form action={shoppingAddAction} className="shopping-add">
          <label htmlFor="items" className="visually-hidden">
            What does the house need?
          </label>
          <input
            id="items"
            name="items"
            className="input"
            placeholder="Milk, eggs, bin bags"
            maxLength={600}
            autoComplete="off"
            enterKeyHint="done"
            required
          />
          <SubmitButton className="btn btn-primary" pendingLabel="Adding…">
            Add
          </SubmitButton>
        </form>
      )}
      {canEdit && (
        <p className="small muted" style={{ marginTop: "var(--space-2)" }}>
          Commas add several at once. Up to {MAX_ITEM_LENGTH} letters each.
        </p>
      )}

      <section className="section">
        <h2 className="label">To buy{needed.length > 0 ? ` · ${needed.length}` : ""}</h2>
        {needed.length === 0 ? (
          <p className="empty">Nothing to buy. Add the first thing the house runs out of.</p>
        ) : (
          needed.map((item) => (
            <div key={item.id} className="row shopping-row">
              <span>
                {item.name}{" "}
                <span className="muted small">· {who(item.addedByMemberId, item.addedByName)}</span>
              </span>
              <span className="leader" />
              {canEdit && (
                <>
                  <form action={shoppingItemAction} className="row-action">
                    <input type="hidden" name="itemId" value={item.id} />
                    <input type="hidden" name="what" value="bought" />
                    <SubmitButton className="btn btn-small" pendingLabel="…">
                      Got it
                    </SubmitButton>
                  </form>
                  <form action={shoppingItemAction} className="row-action">
                    <input type="hidden" name="itemId" value={item.id} />
                    <input type="hidden" name="what" value="remove" />
                    <SubmitButton className="btn-quiet" pendingLabel="…">
                      Remove
                    </SubmitButton>
                  </form>
                </>
              )}
            </div>
          ))
        )}
      </section>

      {bought.length > 0 && (
        <section className="section">
          <h2 className="label">Bought this week</h2>
          {bought.map((item) => (
            <div key={item.id} className="row shopping-row">
              <span className="muted">
                <s>{item.name}</s>{" "}
                <span className="small">
                  · {who(item.boughtByMemberId, item.boughtByName)}, {ago(item.boughtAt ?? now, now)}
                </span>
              </span>
              <span className="leader" />
              {canEdit && (
                <form action={shoppingItemAction} className="row-action">
                  <input type="hidden" name="itemId" value={item.id} />
                  <input type="hidden" name="what" value="back" />
                  <SubmitButton className="btn-quiet" pendingLabel="…">
                    Put back
                  </SubmitButton>
                </form>
              )}
            </div>
          ))}
          {etransfer && canEdit && (
            <p className="small" style={{ marginTop: "var(--space-4)" }}>
              Paid for the shop? <Link href="/bills/new">Add a bill</Link> to split it with the house.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
