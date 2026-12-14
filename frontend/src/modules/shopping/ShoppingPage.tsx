import { useLiveQuery } from "dexie-react-hooks";
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  FolderPlus,
  GripVertical,
  LoaderCircle,
  Pencil,
  Plus,
  ShoppingBasket,
  Trash2,
  X,
} from "lucide-react";
import {
  type ChangeEvent,
  type FormEvent,
  type PointerEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { v7 as uuidv7 } from "uuid";
import { ApiError, NetworkError, request } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { localDay } from "@/lib/date";
import { db, type LocalItem, type LocalShoppingCategory } from "@/lib/db";
import { useCurrentGroup, useToday } from "@/lib/hooks";
import { normalizeName } from "@/lib/normalize";
import { cn } from "@/lib/utils";
import { enqueue, syncNow } from "@/sync/engine";
import { prepareFile } from "../receipts/files";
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
  const categoryRows = useLiveQuery(
    () => db.shoppingCategories.where("groupId").equals(groupId).toArray(),
    [groupId],
  );
  const pendingIds = usePendingIds(groupId);
  const today = useToday();
  const [highlight, setHighlight] = useState<{ id: string; at: number } | null>(null);
  const [editing, setEditing] = useState<LocalItem | null>(null);
  // History rows just re-added (brief confirmation).
  const [readded, setReadded] = useState<ReadonlySet<string>>(new Set());
  const [editingCategory, setEditingCategory] = useState<LocalShoppingCategory | "new" | null>(null);

  const all = items ?? [];
  const open = all.filter((i) => !i.checkedAt).sort((a, b) => sortKey(a) - sortKey(b));
  const [viewDay, setViewDay] = useState<number | null>(null);
  const checked = all.filter((i) => i.checkedAt);
  // Days (newest first) with checked items; today is always a stop.
  const days = useMemo(() => {
    const set = new Set(checked.map((i) => localDay(new Date(i.checkedAt as string))));
    set.add(today);
    return [...set].sort((a, b) => b - a);
  }, [checked, today]);
  const shownDay = viewDay !== null && days.includes(viewDay) ? viewDay : today;
  const dayIndex = days.indexOf(shownDay);
  const done = checked
    .filter((i) => localDay(new Date(i.checkedAt as string)) === shownDay)
    .sort((a, b) => (b.checkedAt as string).localeCompare(a.checkedAt as string));
  const categories = useMemo(
    () => [...(categoryRows ?? [])].sort((a, b) => a.position - b.position),
    [categoryRows],
  );
  const sections: Section[] = [
    {
      id: null,
      name: null,
      items: open.filter((i) => !i.categoryId || !categories.some((c) => c.id === i.categoryId)),
    },
    ...categories.map((c) => ({ id: c.id, name: c.name, items: open.filter((i) => i.categoryId === c.id) })),
  ];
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

  const rootRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ kind: "item" | "category"; id: string; dy: number } | null>(null);
  const [drop, setDrop] = useState<{ section: string | null; slot: number } | null>(null);
  const [catDrop, setCatDrop] = useState<number | null>(null);
  const dragRef = useRef<{
    kind: "item" | "category";
    id: string;
    startY: number;
    startScroll: number;
    y: number;
    raf: number;
  } | null>(null);

  const scroller = () => rootRef.current?.closest("main") ?? null;

  /** Section and slot among the *other* rows of it, under the pointer (the dragged row is ignored). */
  function itemTargetAt(y: number, dragId: string): { section: string | null; slot: number } {
    const els = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-section]") ?? []);
    const el = els.find((e) => y < e.getBoundingClientRect().bottom) ?? els[els.length - 1];
    if (!el) return { section: null, slot: 0 };
    const rows = Array.from(el.querySelectorAll<HTMLElement>("li[data-row]")).filter(
      (r) => r.dataset.row !== dragId,
    );
    const i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return y < b.top + b.height / 2;
    });
    return { section: el.dataset.section || null, slot: i === -1 ? rows.length : i };
  }

  /** Slot among the *other* categories, to insert before. */
  function categorySlotAt(y: number, dragId: string): number {
    const els = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[data-section]:not([data-section=''])") ?? [],
    ).filter((e) => e.dataset.section !== dragId);
    const i = els.findIndex((e) => {
      const b = e.getBoundingClientRect();
      return y < b.top + b.height / 2;
    });
    return i === -1 ? els.length : i;
  }

  function refreshDrag() {
    const d = dragRef.current;
    if (!d) return;
    const dy = d.y - d.startY + ((scroller()?.scrollTop ?? 0) - d.startScroll);
    setDrag({ kind: d.kind, id: d.id, dy });
    if (d.kind === "item") setDrop(itemTargetAt(d.y, d.id));
    else setCatDrop(categorySlotAt(d.y, d.id));
  }

  /** While dragging near the top/bottom edge of the scroll area, keep scrolling. */
  function autoScroll() {
    const d = dragRef.current;
    const el = scroller();
    if (!d || !el) return;
    const r = el.getBoundingClientRect();
    const edge = 72;
    let v = 0;
    if (d.y < r.top + edge) v = -Math.min(1, (r.top + edge - d.y) / edge);
    else if (d.y > r.bottom - edge) v = Math.min(1, (d.y - (r.bottom - edge)) / edge);
    if (v !== 0) {
      el.scrollTop += Math.round(v * 18);
      refreshDrag();
    }
    d.raf = requestAnimationFrame(autoScroll);
  }

  const grip = (kind: "item" | "category", id: string) => ({
    start(y: number) {
      dragRef.current = { kind, id, startY: y, startScroll: scroller()?.scrollTop ?? 0, y, raf: 0 };
      refreshDrag();
      dragRef.current.raf = requestAnimationFrame(autoScroll);
    },
    move(y: number) {
      if (!dragRef.current) return;
      dragRef.current.y = y;
      refreshDrag();
    },
    end(y: number) {
      const d = dragRef.current;
      if (!d) return;
      d.y = y;
      this.cancel();
      if (kind === "item") dropItem(id, itemTargetAt(y, id));
      else dropCategory(id, categorySlotAt(y, id));
    },
    cancel() {
      if (dragRef.current) cancelAnimationFrame(dragRef.current.raf);
      dragRef.current = null;
      setDrag(null);
      setDrop(null);
      setCatDrop(null);
    },
  });

  function dropItem(id: string, target: { section: string | null; slot: number }) {
    const from = sections.find((s) => s.items.some((i) => i.id === id));
    const into = sections.find((s) => s.id === target.section);
    if (!from || !into) return;
    const others = into.items.filter((i) => i.id !== id);
    if (from === into && from.items.findIndex((i) => i.id === id) === target.slot) return;
    const prev = others[target.slot - 1];
    const next = others[target.slot];
    const position = midpoint(prev && sortKey(prev), next && sortKey(next));
    void enqueue("shopping.item.move", groupId, {
      id,
      position,
      ...(from !== into ? { category_id: into.id } : {}),
    });
  }

  function dropCategory(id: string, slot: number) {
    const from = categories.findIndex((c) => c.id === id);
    if (from === -1 || slot === from) return;
    const others = categories.filter((c) => c.id !== id);
    const position = midpoint(others[slot - 1]?.position, others[slot]?.position);
    void enqueue("shopping.category.move", groupId, { id, position });
  }

  function addAgain(item: LocalItem) {
    void add(item.name, item.quantity);
    setReadded((s) => new Set(s).add(item.id));
    setTimeout(
      () =>
        setReadded((s) => {
          const n = new Set(s);
          n.delete(item.id);
          return n;
        }),
      2500,
    );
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
                className={cn("flex min-h-11 items-center gap-1 rounded-full pr-1 pl-3", focusRing)}
                onClick={() => void add(s.displayName, s.lastQuantity)}
              >
                <Plus className="size-3.5 text-primary" />
                {s.displayName}
              </button>
              <button
                type="button"
                className={cn(
                  "flex size-11 items-center justify-center rounded-full text-muted-foreground hover:text-foreground",
                  focusRing,
                )}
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
        <div className="flex flex-col items-center gap-2 py-12 text-center text-muted-foreground">
          <ShoppingBasket className="size-10 opacity-60" aria-hidden="true" />
          <p>{t("shopping.empty")}</p>
          <p className="text-sm">{t("shopping.emptyHint")}</p>
        </div>
      )}

      <div ref={rootRef} className="space-y-4">
        {sections.map((section) => {
          const cat = categories.find((c) => c.id === section.id);
          if (!cat && section.items.length === 0) return <div key="none" data-section="" />;
          const otherCats = categories.filter((c) => c.id !== drag?.id || drag.kind !== "category");
          const otherIndex = cat ? otherCats.indexOf(cat) : -1;
          const draggingThis = !!cat && drag?.kind === "category" && drag.id === cat.id;
          const others = section.items.filter((i) => i.id !== drag?.id);
          const dropHere = drag?.kind === "item" && drop?.section === section.id ? drop.slot : null;
          return (
            <section
              key={section.id ?? "none"}
              data-section={section.id ?? ""}
              className={cn("relative", draggingThis && "z-30 opacity-80 shadow-lg")}
              style={draggingThis && drag ? { transform: `translateY(${drag.dy}px)` } : undefined}
            >
              {cat && catDrop === otherIndex && !draggingThis && (
                <div className="absolute -top-2.5 right-0 left-0 z-10 h-1 rounded-full bg-primary" />
              )}
              {cat && catDrop === otherCats.length && otherIndex === otherCats.length - 1 && (
                <div className="absolute right-0 -bottom-2.5 left-0 z-10 h-1 rounded-full bg-primary" />
              )}
              {cat && (
                <CategoryHeader
                  category={cat}
                  count={section.items.length}
                  onEdit={() => setEditingCategory(cat)}
                  grip={grip("category", cat.id)}
                />
              )}
              <ul className="divide-y rounded-xl border bg-card">
                {section.items.length === 0 && (
                  <li
                    className={cn(
                      "relative px-3 py-4 text-center text-sm text-muted-foreground",
                      dropHere !== null &&
                        "after:absolute after:inset-x-0 after:top-0 after:h-1 after:rounded-full after:bg-primary",
                    )}
                  >
                    {t("shopping.categoryEmpty")}
                  </li>
                )}
                {section.items.map((item) => {
                  const k = others.indexOf(item);
                  const dropMark =
                    dropHere === null
                      ? undefined
                      : k === -1
                        ? others.length === 0
                          ? "top"
                          : undefined
                        : dropHere === k
                          ? "top"
                          : dropHere === others.length && k === others.length - 1
                            ? "bottom"
                            : undefined;
                  return (
                    <ItemRow
                      key={item.id}
                      item={item}
                      dropMark={dropMark}
                      dragDy={drag?.kind === "item" && drag.id === item.id ? drag.dy : null}
                      grip={grip("item", item.id)}
                      pending={pendingIds.has(item.id)}
                      highlight={highlight?.id === item.id ? highlight.at : undefined}
                      onToggle={() => toggle(item)}
                      onEdit={() => setEditing(item)}
                      onDelete={() => remove(item)}
                    />
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <div className="flex gap-2">
        <RecipeButton groupId={groupId} />
        <Button variant="outline" className="flex-1" onClick={() => setEditingCategory("new")}>
          <FolderPlus className="size-5" />
          {t("shopping.addCategory")}
        </Button>
      </div>

      {days.length > 1 || done.length > 0 ? (
        <section>
          <DoneHeader
            day={shownDay}
            today={today}
            canOlder={dayIndex < days.length - 1}
            canNewer={dayIndex > 0}
            onOlder={() => setViewDay(days[dayIndex + 1] ?? null)}
            onNewer={() => setViewDay(dayIndex - 1 <= 0 ? null : (days[dayIndex - 1] ?? null))}
          />
          {shownDay !== today && done.length > 0 && (
            <p className="mb-2 px-1 text-center text-xs text-muted-foreground">
              {t("shopping.addAgainHint")}
            </p>
          )}
          <p role="status" className="sr-only">
            {readded.size > 0 ? t("shopping.added") : ""}
          </p>
          {done.length === 0 ? (
            <p className="rounded-xl border bg-card px-3 py-3 text-sm text-muted-foreground">
              {t("shopping.doneEmpty")}
            </p>
          ) : (
            <ul className="divide-y rounded-xl border bg-card">
              {done.map((item) =>
                shownDay === today ? (
                  <ItemRow
                    key={item.id}
                    item={item}
                    pending={pendingIds.has(item.id)}
                    onToggle={() => toggle(item)}
                    onEdit={() => setEditing(item)}
                    onDelete={() => remove(item)}
                  />
                ) : (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={cn(
                        "flex min-h-12 w-full items-center gap-3 px-3 py-3 text-left hover:bg-muted/50 active:bg-muted",
                        focusRing,
                      )}
                      aria-label={t("shopping.addAgain", { name: item.name })}
                      onClick={() => addAgain(item)}
                    >
                      {readded.has(item.id) ? (
                        <Check className="size-5 shrink-0 text-primary" strokeWidth={3} />
                      ) : (
                        <Plus className="size-5 shrink-0 text-muted-foreground" />
                      )}
                      <span className="min-w-0 flex-1 truncate">{item.name}</span>
                      {readded.has(item.id) ? (
                        <span className="text-sm font-medium text-primary">{t("shopping.added")}</span>
                      ) : (
                        item.quantity && (
                          <span className="text-sm text-muted-foreground">{item.quantity}</span>
                        )
                      )}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
        </section>
      ) : null}

      {editingCategory && (
        <CategoryDialog
          category={editingCategory === "new" ? null : editingCategory}
          onClose={() => setEditingCategory(null)}
          onSave={(name) => {
            if (editingCategory === "new") {
              const last = categories[categories.length - 1];
              void enqueue("shopping.category.add", groupId, {
                id: uuidv7(),
                name,
                position: last ? last.position + 1 : 0,
              });
            } else if (name !== editingCategory.name) {
              void enqueue("shopping.category.rename", groupId, { id: editingCategory.id, name });
            }
          }}
          onDelete={
            editingCategory === "new"
              ? undefined
              : () => void enqueue("shopping.category.delete", groupId, { id: editingCategory.id })
          }
        />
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
const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Ascending sort key: manual position, else newest first. */
function sortKey(item: LocalItem): number {
  return item.position ?? -Date.parse(item.createdAt);
}

function ItemRow({
  item,
  pending,
  highlight,
  dropMark,
  dragDy = null,
  grip,
  onToggle,
  onEdit,
  onDelete,
}: {
  item: LocalItem;
  pending: boolean;
  highlight?: number;
  dropMark?: "top" | "bottom";
  dragDy?: number | null;
  grip?: Grip;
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
    if (highlight)
      ref.current?.scrollIntoView({
        behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        block: "center",
      });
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

  function onGripDown(e: PointerEvent) {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    grip?.start(e.clientY);
  }

  return (
    <li
      ref={ref}
      data-row={item.id}
      className={cn(
        "relative overflow-hidden first:rounded-t-xl last:rounded-b-xl",
        dragDy !== null && "z-30 scale-[1.02] rounded-xl bg-card opacity-95 shadow-xl ring-2 ring-primary",
      )}
      style={dragDy !== null ? { transform: `translateY(${dragDy}px)` } : undefined}
    >
      {dropMark && (
        <div
          className={cn(
            "pointer-events-none absolute right-0 left-0 z-10 h-1 rounded-full bg-primary",
            dropMark === "top" ? "top-0" : "bottom-0",
          )}
        />
      )}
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
          className={cn("-ml-3 flex size-11 shrink-0 items-center justify-center rounded-full", focusRing)}
        >
          <span
            className={cn(
              "flex size-6 items-center justify-center rounded-full border-2",
              checked ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/60",
            )}
          >
            {checked && <Check className="size-4" strokeWidth={3} />}
          </span>
        </button>
        <button
          type="button"
          onClick={() => !swiping.current && onEdit()}
          className={cn("flex min-h-11 min-w-0 flex-1 items-center gap-2 py-3 text-left", focusRing)}
        >
          <span className={cn("truncate", checked && "text-muted-foreground line-through")}>{item.name}</span>
          {item.quantity && (
            <span className={cn("shrink-0 text-sm text-muted-foreground", checked && "line-through")}>
              {item.quantity}
            </span>
          )}
        </button>
        {grip && (
          <button
            type="button"
            aria-label={t("shopping.move")}
            title={t("shopping.move")}
            className={cn(
              "-mr-2 flex h-11 w-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground",
              focusRing,
            )}
            onPointerDown={onGripDown}
            onPointerMove={(e) => grip.move(e.clientY)}
            onPointerUp={(e) => grip.end(e.clientY)}
            onPointerCancel={() => grip.cancel()}
          >
            <GripVertical className="size-5" />
          </button>
        )}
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

interface Section {
  id: string | null;
  name: string | null;
  items: LocalItem[];
}

/** Position between two neighbours (either may be missing); 0 for an empty list. */
function midpoint(prev: number | undefined, next: number | undefined): number {
  if (prev !== undefined && next !== undefined) return (prev + next) / 2;
  if (prev !== undefined) return prev + 1;
  if (next !== undefined) return next - 1;
  return 0;
}

function DoneHeader({
  day,
  today,
  canOlder,
  canNewer,
  onOlder,
  onNewer,
}: {
  day: number;
  today: number;
  canOlder: boolean;
  canNewer: boolean;
  onOlder: () => void;
  onNewer: () => void;
}) {
  const { t, i18n } = useTranslation();
  const label =
    day === today
      ? t("shopping.done")
      : day === today - 1
        ? t("shopping.yesterday")
        : new Intl.DateTimeFormat(i18n.language, {
            weekday: "short",
            day: "numeric",
            month: "short",
            timeZone: "UTC",
          }).format(new Date(day * 86_400_000));
  const nav = cn(
    "flex size-11 items-center justify-center rounded-lg text-foreground enabled:hover:bg-muted disabled:opacity-30",
    focusRing,
  );
  return (
    <div className="mb-1 flex items-center gap-1">
      <button
        type="button"
        className={nav}
        disabled={!canOlder}
        onClick={onOlder}
        aria-label={t("shopping.earlier")}
      >
        <ChevronLeft className="size-5" />
      </button>
      <h2 aria-live="polite" className="min-w-0 flex-1 text-center text-sm font-medium">
        {label}
      </h2>
      <button
        type="button"
        className={nav}
        disabled={!canNewer}
        onClick={onNewer}
        aria-label={t("shopping.later")}
      >
        <ChevronRight className="size-5" />
      </button>
    </div>
  );
}

interface Grip {
  start: (y: number) => void;
  move: (y: number) => void;
  end: (y: number) => void;
  cancel: () => void;
}

function CategoryHeader({
  category,
  count,
  onEdit,
  grip,
}: {
  category: LocalShoppingCategory;
  count: number;
  onEdit: () => void;
  grip: Grip;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label={t("shopping.moveCategory")}
        title={t("shopping.moveCategory")}
        className={cn(
          "flex size-11 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-muted-foreground",
          focusRing,
        )}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          grip.start(e.clientY);
        }}
        onPointerMove={(e) => grip.move(e.clientY)}
        onPointerUp={(e) => grip.end(e.clientY)}
        onPointerCancel={() => grip.cancel()}
      >
        <GripVertical className="size-4" />
      </button>
      <h2 className="min-w-0 flex-1 truncate text-sm font-medium">
        {category.name} <span className="text-muted-foreground">{count}</span>
      </h2>
      <button
        type="button"
        aria-label={t("shopping.editCategory")}
        title={t("shopping.editCategory")}
        className={cn(
          "flex size-11 items-center justify-center rounded-lg text-muted-foreground hover:text-foreground",
          focusRing,
        )}
        onClick={onEdit}
      >
        <Pencil className="size-4" />
      </button>
    </div>
  );
}

function CategoryDialog({
  category,
  onClose,
  onSave,
  onDelete,
}: {
  category: LocalShoppingCategory | null;
  onClose: () => void;
  onSave: (name: string) => void;
  onDelete?: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(category?.name ?? "");
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    onSave(name.trim());
    onClose();
  }
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={category ? t("shopping.editCategory") : t("shopping.addCategory")}
    >
      <form onSubmit={submit} className="space-y-3">
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={50}
          aria-label={t("shopping.name")}
          placeholder={t("shopping.categoryName")}
        />
        {category && <p className="text-sm text-muted-foreground">{t("shopping.deleteCategoryHint")}</p>}
        <div className="flex justify-between gap-2 pt-2">
          {onDelete ? (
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
          ) : (
            <span />
          )}
          <Button type="submit" disabled={!name.trim()}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Photo of a recipe → the server creates a category with the ingredients as items. */
function RecipeButton({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  async function onFile(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    setMessage(null);
    try {
      const prepared = await prepareFile(file);
      if (prepared.contentType === "application/pdf") {
        setMessage(t("shopping.recipe.error.unsupported"));
        return;
      }
      const res = await request("PUT", `/shopping/groups/${groupId}/recipe`, { raw: prepared.content });
      const body = (await res.json()) as { title: string; items: number };
      setMessage(t("shopping.recipe.done", { title: body.title, count: body.items }));
      syncNow();
    } catch (err) {
      if (err instanceof NetworkError) setMessage(t("shopping.recipe.error.offline"));
      else if (err instanceof ApiError)
        setMessage(
          t(`shopping.recipe.error.${err.detail}`, { defaultValue: t("shopping.recipe.error.generic") }),
        );
      else setMessage(t("shopping.recipe.error.unsupported"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button className="flex-1" onClick={() => inputRef.current?.click()} disabled={busy}>
        {busy ? <LoaderCircle className="size-5 animate-spin" /> : <Camera className="size-5" />}
        {busy ? t("shopping.recipe.reading") : t("shopping.recipe.button")}
      </Button>
      <input ref={inputRef} type="file" accept="image/*" capture="environment" hidden onChange={onFile} />
      {message && (
        <Dialog open onOpenChange={() => setMessage(null)} title={t("shopping.recipe.button")}>
          <p>{message}</p>
          <div className="flex justify-end pt-3">
            <Button onClick={() => setMessage(null)}>{t("common.close")}</Button>
          </div>
        </Dialog>
      )}
    </>
  );
}
