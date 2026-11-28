import { useLiveQuery } from "dexie-react-hooks";
import { Check, Plus, Trash2, X } from "lucide-react";
import { type FormEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { v7 as uuidv7 } from "uuid";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { localDay } from "@/lib/date";
import { db, type LocalItem } from "@/lib/db";
import { useCurrentGroup, useToday } from "@/lib/hooks";
import { normalizeName } from "@/lib/normalize";
import { cn } from "@/lib/utils";
import { enqueue } from "@/sync/engine";
import { autocomplete, computeStats, dueSuggestions, type NameStats } from "./suggestions";

export function ShoppingPage() {
  const group = useCurrentGroup();
  if (!group) return null;
  return <ShoppingList key={group.id} groupId={group.id} />;
}

function usePendingIds(groupId: string): Set<string> {
  return (
    useLiveQuery(async () => {
      const ops = await db.outbox.where("groupId").equals(groupId).toArray();
      return new Set(ops.map((o) => (o.payload as { id?: string }).id).filter((id): id is string => !!id));
    }, [groupId]) ?? new Set()
  );
}

function ShoppingList({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const items = useLiveQuery(() => db.items.where("groupId").equals(groupId).toArray(), [groupId]);
  const dismissals = useLiveQuery(() => db.dismissals.where("groupId").equals(groupId).toArray(), [groupId]);
  const pendingIds = usePendingIds(groupId);
  const today = useToday();
  const [highlight, setHighlight] = useState<{ id: string; at: number } | null>(null);
  const [editing, setEditing] = useState<LocalItem | null>(null);

  const all = items ?? [];
  const open = all.filter((i) => !i.checkedAt).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const done = all
    .filter((i) => i.checkedAt && localDay(new Date(i.checkedAt)) === today)
    .sort((a, b) => (b.checkedAt as string).localeCompare(a.checkedAt as string));
  const openNames = useMemo(() => new Set(open.map((i) => i.normalizedName)), [open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: recompute when the day changes, too
  const stats = useMemo(() => computeStats(all), [all, today]);
  const suggestions = dueSuggestions(stats, openNames, new Set((dismissals ?? []).map((d) => d.name)));

  async function add(name: string, quantity: string | null) {
    const existing = open.find((i) => i.normalizedName === normalizeName(name));
    if (existing) {
      setHighlight({ id: existing.id, at: Date.now() });
      return;
    }
    await enqueue("shopping.item.add", groupId, {
      id: uuidv7(),
      name: name.trim(),
      quantity: quantity || null,
    });
  }

  const toggle = (item: LocalItem) =>
    void enqueue("shopping.item.check", groupId, { id: item.id, checked: !item.checkedAt });
  const remove = (item: LocalItem) => void enqueue("shopping.item.delete", groupId, { id: item.id });

  if (!items) return null;

  return (
    <div className="space-y-4 p-3">
      <AddForm stats={stats} openNames={openNames} onAdd={add} />

      {suggestions.length > 0 && (
        <section
          aria-label={t("shopping.suggestions")}
          className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1"
        >
          {suggestions.map((s) => (
            <span
              key={s.normalizedName}
              className="flex shrink-0 items-center rounded-full border bg-card text-sm"
            >
              <button
                type="button"
                className="flex items-center gap-1 py-1.5 pr-1 pl-3"
                onClick={() => void add(s.displayName, s.lastQuantity)}
              >
                <Plus className="size-3.5 text-primary" />
                {s.displayName}
              </button>
              <button
                type="button"
                className="rounded-full p-1.5 text-muted-foreground hover:text-foreground"
                aria-label={`${t("shopping.dismissSuggestion")}: ${s.displayName}`}
                title={t("shopping.dismissSuggestion")}
                onClick={() =>
                  void enqueue("shopping.suggestion.dismiss", groupId, { name: s.normalizedName })
                }
              >
                <X className="size-3.5" />
              </button>
            </span>
          ))}
        </section>
      )}

      {open.length === 0 && done.length === 0 && (
        <p className="py-12 text-center text-muted-foreground">{t("shopping.empty")}</p>
      )}

      <ul className="divide-y rounded-xl border bg-card">
        {open.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            pending={pendingIds.has(item.id)}
            highlight={highlight?.id === item.id ? highlight.at : undefined}
            onToggle={() => toggle(item)}
            onEdit={() => setEditing(item)}
            onDelete={() => remove(item)}
          />
        ))}
      </ul>

      {done.length > 0 && (
        <section>
          <h2 className="mb-2 px-1 text-sm font-medium text-muted-foreground">{t("shopping.done")}</h2>
          <ul className="divide-y rounded-xl border bg-card">
            {done.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                pending={pendingIds.has(item.id)}
                onToggle={() => toggle(item)}
                onEdit={() => setEditing(item)}
                onDelete={() => remove(item)}
              />
            ))}
          </ul>
        </section>
      )}

      {editing && (
        <EditItemDialog
          item={editing}
          onClose={() => setEditing(null)}
          onSave={(name, quantity) => {
            const changes: { name?: string; quantity?: string | null } = {};
            if (name !== editing.name) changes.name = name;
            if (quantity !== (editing.quantity ?? "")) changes.quantity = quantity || null;
            if (Object.keys(changes).length)
              void enqueue("shopping.item.update", groupId, { id: editing.id, ...changes });
          }}
          onDelete={() => remove(editing)}
        />
      )}
    </div>
  );
}

function AddForm({
  stats,
  openNames,
  onAdd,
}: {
  stats: Map<string, NameStats>;
  openNames: Set<string>;
  onAdd: (name: string, quantity: string | null) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const [quantity, setQuantity] = useState("");
  const [focused, setFocused] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const matches = focused ? autocomplete(stats, name, openNames) : [];

  function submit(n: string, q: string | null) {
    if (!n.trim()) return;
    // Clear synchronously so fast typing doesn't reuse the previous quantity.
    setName("");
    setQuantity("");
    nameRef.current?.focus();
    void onAdd(n, q?.trim() || null);
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    submit(name, quantity);
  }

  return (
    <form onSubmit={onSubmit} className="relative flex gap-2">
      <Input
        ref={nameRef}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        placeholder={t("shopping.addPlaceholder")}
        aria-label={t("shopping.addPlaceholder")}
        maxLength={200}
        enterKeyHint="done"
        autoComplete="off"
        className="flex-1"
      />
      <Input
        value={quantity}
        onChange={(e) => setQuantity(e.target.value)}
        placeholder={t("shopping.quantityPlaceholder")}
        aria-label={t("shopping.quantity")}
        maxLength={50}
        className="w-20"
      />
      <Button type="submit" size="icon" aria-label={t("common.add")} disabled={!name.trim()}>
        <Plus className="size-5" />
      </Button>
      {matches.length > 0 && (
        <ul className="absolute top-full right-0 left-0 z-20 mt-1 overflow-hidden rounded-xl border bg-card shadow-lg">
          {matches.map((m) => (
            <li key={m.normalizedName}>
              <button
                type="button"
                className="flex w-full items-center justify-between px-3 py-2.5 text-left hover:bg-muted"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => submit(m.displayName, quantity || m.lastQuantity)}
              >
                <span>{m.displayName}</span>
                {m.lastQuantity && <span className="text-sm text-muted-foreground">{m.lastQuantity}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

const SWIPE_DELETE_PX = 100;

function ItemRow({
  item,
  pending,
  highlight,
  onToggle,
  onEdit,
  onDelete,
}: {
  item: LocalItem;
  pending: boolean;
  highlight?: number;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLLIElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiping = useRef(false);
  const [dx, setDx] = useState(0);
  const checked = !!item.checkedAt;

  useEffect(() => {
    if (highlight) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [highlight]);

  function onPointerDown(e: PointerEvent) {
    start.current = { x: e.clientX, y: e.clientY };
    swiping.current = false;
  }
  function onPointerMove(e: PointerEvent) {
    if (!start.current) return;
    const deltaX = e.clientX - start.current.x;
    const deltaY = e.clientY - start.current.y;
    if (!swiping.current && Math.abs(deltaX) > 10 && Math.abs(deltaX) > Math.abs(deltaY)) {
      swiping.current = true;
      (e.target as Element).setPointerCapture?.(e.pointerId);
    }
    if (swiping.current) setDx(Math.min(0, deltaX));
  }
  function onPointerUp() {
    if (swiping.current && dx < -SWIPE_DELETE_PX) onDelete();
    start.current = null;
    setDx(0);
    // Let the click handler see that this was a swipe, then reset.
    setTimeout(() => {
      swiping.current = false;
    }, 0);
  }

  return (
    <li ref={ref} className="relative overflow-hidden first:rounded-t-xl last:rounded-b-xl">
      {dx < 0 && (
        <div
          className={cn(
            "absolute inset-0 flex items-center justify-end px-5 text-white",
            dx < -SWIPE_DELETE_PX ? "bg-destructive" : "bg-destructive/60",
          )}
        >
          <Trash2 className="size-5" />
        </div>
      )}
      <div
        key={highlight}
        className={cn(
          "relative flex items-center gap-3 bg-card px-3 touch-pan-y",
          highlight && "animate-flash",
        )}
        style={{ transform: `translateX(${dx}px)`, transition: dx === 0 ? "transform 150ms" : undefined }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        <button
          type="button"
          onClick={() => !swiping.current && onToggle()}
          aria-label={checked ? t("shopping.uncheck") : t("shopping.check")}
          aria-pressed={checked}
          className={cn(
            "my-2.5 flex size-6 shrink-0 items-center justify-center rounded-full border-2",
            checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/50",
          )}
        >
          {checked && <Check className="size-4" strokeWidth={3} />}
        </button>
        <button
          type="button"
          onClick={() => !swiping.current && onEdit()}
          className="flex min-w-0 flex-1 items-baseline gap-2 py-3 text-left"
        >
          <span className={cn("truncate", checked && "text-muted-foreground line-through")}>{item.name}</span>
          {item.quantity && (
            <span className={cn("shrink-0 text-sm text-muted-foreground", checked && "line-through")}>
              {item.quantity}
            </span>
          )}
        </button>
        {pending && (
          <span
            className="size-1.5 shrink-0 rounded-full bg-warning/70"
            title={t("shopping.pending")}
            role="img"
            aria-label={t("shopping.pending")}
          />
        )}
      </div>
    </li>
  );
}

function EditItemDialog({
  item,
  onClose,
  onSave,
  onDelete,
}: {
  item: LocalItem;
  onClose: () => void;
  onSave: (name: string, quantity: string) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity ?? "");

  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    onSave(name.trim(), quantity.trim());
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={t("shopping.editTitle")}>
      <form onSubmit={submit} className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="item-name" className="text-sm text-muted-foreground">
            {t("shopping.name")}
          </label>
          <Input id="item-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} />
        </div>
        <div className="space-y-1">
          <label htmlFor="item-quantity" className="text-sm text-muted-foreground">
            {t("shopping.quantity")}
          </label>
          <Input
            id="item-quantity"
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            maxLength={50}
          />
        </div>
        <div className="flex justify-between gap-2 pt-2">
          <Button
            variant="ghost"
            className="text-destructive"
            onClick={() => {
              onDelete();
              onClose();
            }}
          >
            <Trash2 className="size-4" />
            {t("common.delete")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
