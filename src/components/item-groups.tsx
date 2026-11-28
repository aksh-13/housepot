"use client";

import { useState } from "react";
import { MAX_ITEMS, parseDollars } from "@/domain/split";
import { formatCents } from "@/money";

export type Line = { key: string; name: string; price: string; who: string[] };

type Props = {
  lines: Line[];
  setLines: (update: (now: Line[]) => Line[]) => void;
  addLine: () => void;
  /** The people sharing the bill, in rotation order. */
  people: { id: string; name: string }[];
};

/**
 * Item-by-item lines, shown as groups: the items everyone shared, the ones two people shared, the
 * ones that were just one person's. Every item starts in "Everyone". To change who shared some, tick
 * them, tap the people, and press "Split these": the items move to that group. One tap of "Just me"
 * style buttons covers the common case of someone's own items.
 */
export function ItemGroups({ lines, setLines, addLine, people }: Props) {
  const [selected, setSelected] = useState<string[]>([]);
  const [picking, setPicking] = useState<string[]>([]);
  const ids = people.map((p) => p.id);
  const name = (id: string) => people.find((p) => p.id === id)?.name ?? "Housemate";

  // Who is on a line, in rotation order, counting only people still on the bill.
  const whoOf = (l: Line) => ids.filter((id) => l.who.includes(id));
  const groupLabel = (who: string[]) =>
    who.length === 0
      ? "Nobody yet"
      : who.length === ids.length && ids.length > 1
        ? "Everyone"
        : who.length === 1
          ? `Just ${name(who[0])}`
          : who.map(name).join(" & ");

  // Groups in a steady order: everyone first, then bigger groups, then people's own items, then unassigned.
  const groups = new Map<string, { who: string[]; lines: Line[] }>();
  for (const l of lines) {
    const who = whoOf(l);
    const key = who.join(",");
    if (!groups.has(key)) groups.set(key, { who, lines: [] });
    groups.get(key)?.lines.push(l);
  }
  const ordered = [...groups.values()].sort(
    (a, b) =>
      Number(b.who.length > 0) - Number(a.who.length > 0) ||
      b.who.length - a.who.length ||
      ids.indexOf(a.who[0]) - ids.indexOf(b.who[0]),
  );

  const toggleSelected = (key: string) =>
    setSelected((now) => (now.includes(key) ? now.filter((k) => k !== key) : [...now, key]));
  const assign = (who: string[]) => {
    setLines((now) => now.map((l) => (selected.includes(l.key) ? { ...l, who } : l)));
    setSelected([]);
    setPicking([]);
  };
  const sumOf = (group: Line[]) => group.reduce((s, l) => s + (parseDollars(l.price) ?? 0), 0);

  return (
    <div className="item-groups">
      <p className="hint">Tick items, then pick who shared them. Everything starts as shared by everyone.</p>

      {ordered.map((group) => {
        const keys = group.lines.map((l) => l.key);
        const allTicked = keys.every((k) => selected.includes(k));
        return (
          <section
            key={group.who.join(",") || "nobody"}
            className={`item-group${group.who.length === 0 ? " item-group-empty" : ""}`}
          >
            <div className="item-group-head">
              <strong>{groupLabel(group.who)}</strong>
              <span className="small muted">
                {group.lines.length} item{group.lines.length === 1 ? "" : "s"} ·{" "}
                {formatCents(sumOf(group.lines))}
              </span>
              <button
                type="button"
                className="btn-quiet"
                onClick={() =>
                  setSelected((now) =>
                    allTicked ? now.filter((k) => !keys.includes(k)) : [...new Set([...now, ...keys])],
                  )
                }
              >
                {allTicked ? "Untick all" : "Tick all"}
              </button>
            </div>
            {group.lines.map((l) => (
              <div key={l.key} className={`item-row${selected.includes(l.key) ? " is-selected" : ""}`}>
                <input type="hidden" name="line" value={l.key} />
                {whoOf(l).map((id) => (
                  <input key={id} type="hidden" name={`line:${l.key}:who`} value={id} />
                ))}
                <input
                  type="checkbox"
                  className="item-tick"
                  aria-label={`Select ${l.name || "item"}`}
                  checked={selected.includes(l.key)}
                  onChange={() => toggleSelected(l.key)}
                />
                <input
                  name={`line:${l.key}:name`}
                  className="input"
                  placeholder="Item"
                  maxLength={40}
                  aria-label="Item"
                  value={l.name}
                  onChange={(e) =>
                    setLines((now) => now.map((x) => (x.key === l.key ? { ...x, name: e.target.value } : x)))
                  }
                />
                <input
                  name={`line:${l.key}:price`}
                  className="input own-items"
                  inputMode="decimal"
                  placeholder="0.00"
                  aria-label={`Price of ${l.name || "item"}`}
                  value={l.price}
                  onChange={(e) =>
                    setLines((now) => now.map((x) => (x.key === l.key ? { ...x, price: e.target.value } : x)))
                  }
                />
                <button
                  type="button"
                  className="btn-quiet item-remove"
                  aria-label={`Remove ${l.name || "item"}`}
                  onClick={() => {
                    setLines((now) => now.filter((x) => x.key !== l.key));
                    setSelected((now) => now.filter((k) => k !== l.key));
                  }}
                >
                  ×
                </button>
              </div>
            ))}
          </section>
        );
      })}

      {lines.length < MAX_ITEMS && (
        <button type="button" className="btn" onClick={addLine}>
          Add an item
        </button>
      )}

      {selected.length > 0 && (
        <section className="split-bar" aria-label="Who shared the ticked items">
          <p className="small">
            <strong>
              {selected.length} item{selected.length === 1 ? "" : "s"} ticked.
            </strong>{" "}
            Who shared {selected.length === 1 ? "it" : "them"}?
          </p>
          <div className="quick">
            {ids.length > 1 && (
              <button type="button" className="btn" onClick={() => assign(ids)}>
                Everyone
              </button>
            )}
            {people.map((p) => (
              <button key={p.id} type="button" className="btn" onClick={() => assign([p.id])}>
                Just {p.name}
              </button>
            ))}
          </div>
          {people.length > 2 && (
            <>
              <p className="small muted">Or a few people:</p>
              <div className="quick">
                {people.map((p) => (
                  <label key={p.id} className="chip">
                    <input
                      type="checkbox"
                      checked={picking.includes(p.id)}
                      onChange={() =>
                        setPicking((now) =>
                          now.includes(p.id) ? now.filter((x) => x !== p.id) : [...now, p.id],
                        )
                      }
                    />
                    <span>{p.name}</span>
                  </label>
                ))}
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={picking.length === 0}
                  onClick={() => assign(ids.filter((id) => picking.includes(id)))}
                >
                  Split these
                </button>
              </div>
            </>
          )}
          <button type="button" className="btn-quiet" onClick={() => setSelected([])}>
            Cancel
          </button>
        </section>
      )}
    </div>
  );
}
