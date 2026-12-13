import { useLiveQuery } from "dexie-react-hooks";
import { Camera, Check, FolderPlus, GripVertical, LoaderCircle, Pencil, Plus, Trash2, X } from "lucide-react";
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
  const [editingCategory, setEditingCategory] = useState<LocalShoppingCategory | "new" | null>(null);

  const all = items ?? [];
  const open = all.filter((i) => !i.checkedAt).sort((a, b) => sortKey(a) - sortKey(b));
  const done = all
    .filter((i) => i.checkedAt && localDay(new Date(i.checkedAt)) === today)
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
  const [drop, setDrop] = useState<{ section: string | null; slot: number } | null>(null);
  const [catDrop, setCatDrop] = useState<number | null>(null);

  /** Section (and slot inside it) under the pointer. */
  function itemTargetAt(y: number): { section: string | null; slot: number } {
    const els = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-section]") ?? []);
    const el = els.find((e) => y < e.getBoundingClientRect().bottom) ?? els[els.length - 1];
    if (!el) return { section: null, slot: 0 };
    const id = el.dataset.section || null;
    const rows = Array.from(el.querySelectorAll<HTMLElement>("li[data-row]"));
    const i = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return y < b.top + b.height / 2;
    });
    return { section: id, slot: i === -1 ? rows.length : i };
  }

  /** Slot (0..n) among the categories, to insert before. */
  function categorySlotAt(y: number): number {
    const els = Array.from(
      rootRef.current?.querySelectorAll<HTMLElement>("[data-section]:not([data-section=''])") ?? [],
    );
    const i = els.findIndex((e) => {
      const b = e.getBoundingClientRect();
      return y < b.top + b.height / 2;
    });
    return i === -1 ? els.length : i;
  }

  function dropItem(item: LocalItem, y: number) {
    const target = itemTargetAt(y);
    setDrop(null);
    const from = sections.find((s) => s.items.some((i) => i.id === item.id));
    const into = sections.find((s) => s.id === target.section);
    if (!from || !into) return;
    const fromIndex = from.items.findIndex((i) => i.id === item.id);
    const to = from === into && target.slot > fromIndex ? target.slot - 1 : target.slot;
    if (from === into && to === fromIndex) return;
    const others = into.items.filter((i) => i.id !== item.id);
    const prev = others[to - 1];
    const next = others[to];
    const position = midpoint(prev && sortKey(prev), next && sortKey(next));
    void enqueue("shopping.item.move", groupId, {
      id: item.id,
      position,
      ...(from !== into ? { category_id: into.id } : {}),
    });
  }

  function dropCategory(cat: LocalShoppingCategory, y: number) {
    const slot = categorySlotAt(y);
    setCatDrop(null);
    const from = categories.findIndex((c) => c.id === cat.id);
    const to = slot > from ? slot - 1 : slot;
    if (from === -1 || to === from) return;
    const others = categories.filter((c) => c.id !== cat.id);
    const position = midpoint(others[to - 1]?.position, others[to]?.position);
    void enqueue("shopping.category.move", groupId, { id: cat.id, position });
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

      <div ref={rootRef} className="space-y-4">
        {sections.map((section) => {
          const cat = categories.find((c) => c.id === section.id);
          const catIndex = cat ? categories.indexOf(cat) : -1;
          if (!cat && section.items.length === 0) return <div key="none" data-section="" />;
          return (
            <section key={section.id ?? "none"} data-section={section.id ?? ""} className="relative">
              {cat && catDrop === catIndex && (
                <div className="absolute -top-2.5 right-0 left-0 h-0.5 bg-primary" />
              )}
              {cat && catDrop === categories.length && catIndex === categories.length - 1 && (
                <div className="absolute right-0 -bottom-2.5 left-0 h-0.5 bg-primary" />
              )}
              {cat && (
                <CategoryHeader
                  category={cat}
                  count={section.items.length}
                  onEdit={() => setEditingCategory(cat)}
                  onDragMove={(y) => setCatDrop(categorySlotAt(y))}
                  onDragEnd={(y) => dropCategory(cat, y)}
                  onDragCancel={() => setCatDrop(null)}
                />
              )}
              <ul className="divide-y rounded-xl border bg-card">
                {section.items.length === 0 && (
                  <li
                    className={cn(
                      "relative px-3 py-3 text-sm text-muted-foreground",
                      drop?.section === section.id &&
                        "after:absolute after:inset-x-0 after:top-0 after:h-0.5 after:bg-primary",
                    )}
                  >
                    {t("shopping.categoryEmpty")}
                  </li>
                )}
                {section.items.map((item, index) => (
                  <ItemRow
                    key={item.id}
                    item={item}
                    dropMark={
                      drop?.section === section.id && drop.slot === index
                        ? "top"
                        : drop?.section === section.id &&
                            drop.slot === section.items.length &&
                            index === section.items.length - 1
                          ? "bottom"
                          : undefined
                    }
                    onDragMove={(y) => setDrop(itemTargetAt(y))}
                    onDragEnd={(y) => dropItem(item, y)}
                    onDragCancel={() => setDrop(null)}
                    pending={pendingIds.has(item.id)}
                    highlight={highlight?.id === item.id ? highlight.at : undefined}
                    onToggle={() => toggle(item)}
                    onEdit={() => setEditing(item)}
                    onDelete={() => remove(item)}
                  />
                ))}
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

/** Ascending sort key: manual position, else newest first. */
function sortKey(item: LocalItem): number {
  return item.position ?? -Date.parse(item.createdAt);
}

function ItemRow({
  item,
  pending,
  highlight,
  dropMark,
  onDragMove,
  onDragEnd,
  onDragCancel,
  onToggle,
  onEdit,
  onDelete,
}: {
  item: LocalItem;
  pending: boolean;
  highlight?: number;
  dropMark?: "top" | "bottom";
  onDragMove?: (y: number) => void;
  onDragEnd?: (y: number) => void;
  onDragCancel?: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLLIElement>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const swiping = useRef(false);
  const [dx, setDx] = useState(0);
  const [dragDy, setDragDy] = useState<number | null>(null);
  const dragStartY = useRef(0);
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

  function onGripDown(e: PointerEvent) {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStartY.current = e.clientY;
    setDragDy(0);
    onDragMove?.(e.clientY);
  }
  function onGripMove(e: PointerEvent) {
    if (dragDy === null) return;
    setDragDy(e.clientY - dragStartY.current);
    onDragMove?.(e.clientY);
  }
  function onGripUp(e: PointerEvent) {
    if (dragDy === null) return;
    setDragDy(null);
    onDragEnd?.(e.clientY);
  }
  function onGripCancel() {
    setDragDy(null);
    onDragCancel?.();
  }

  return (
    <li
      ref={ref}
      className={cn(
        "relative overflow-hidden first:rounded-t-xl last:rounded-b-xl",
        dragDy !== null && "z-30 opacity-90 shadow-lg",
      )}
      style={dragDy !== null ? { transform: `translateY(${dragDy}px)` } : undefined}
    >
      {dropMark && (
        <div
          className={cn(
            "pointer-events-none absolute right-0 left-0 z-10 h-0.5 bg-primary",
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
        {onDragEnd && (
          <button
            type="button"
            aria-label={t("shopping.move")}
            title={t("shopping.move")}
            className="-mr-1 shrink-0 cursor-grab touch-none p-2 text-muted-foreground"
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripCancel}
          >
            <GripVertical className="size-4" />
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

function CategoryHeader({
  category,
  count,
  onEdit,
  onDragMove,
  onDragEnd,
  onDragCancel,
}: {
  category: LocalShoppingCategory;
  count: number;
  onEdit: () => void;
  onDragMove: (y: number) => void;
  onDragEnd: (y: number) => void;
  onDragCancel: () => void;
}) {
  const { t } = useTranslation();
  const [dy, setDy] = useState<number | null>(null);
  const startY = useRef(0);
  return (
    <div
      className={cn("mb-1 flex items-center gap-1 px-1", dy !== null && "relative z-30 opacity-80")}
      style={dy !== null ? { transform: `translateY(${dy}px)` } : undefined}
    >
      <button
        type="button"
        aria-label={t("shopping.moveCategory")}
        title={t("shopping.moveCategory")}
        className="shrink-0 cursor-grab touch-none p-1.5 text-muted-foreground"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          startY.current = e.clientY;
          setDy(0);
          onDragMove(e.clientY);
        }}
        onPointerMove={(e) => {
          if (dy === null) return;
          setDy(e.clientY - startY.current);
          onDragMove(e.clientY);
        }}
        onPointerUp={(e) => {
          if (dy === null) return;
          setDy(null);
          onDragEnd(e.clientY);
        }}
        onPointerCancel={() => {
          setDy(null);
          onDragCancel();
        }}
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
        className="p-1.5 text-muted-foreground hover:text-foreground"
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
