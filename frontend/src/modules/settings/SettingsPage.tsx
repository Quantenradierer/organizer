import { useLiveQuery } from "dexie-react-hooks";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { v7 as uuidv7 } from "uuid";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { languages } from "@/i18n";
import { db } from "@/lib/db";
import { useCurrentGroup, useIdentity } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { useCategories } from "@/modules/receipts/hooks";
import { enqueue } from "@/sync/engine";

export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const group = useCurrentGroup();
  const identity = useIdentity();
  const ownName = useLiveQuery(
    async () =>
      identity ? (await db.members.where("deviceId").equals(identity.id).first())?.displayName : undefined,
    [identity?.id],
  );
  const currentName = ownName ?? identity?.displayName ?? "";
  const [name, setName] = useState(currentName);
  useEffect(() => setName(currentName), [currentName]);

  const dismissals = useLiveQuery(
    async () => (group ? await db.dismissals.where("groupId").equals(group.id).sortBy("name") : []),
    [group?.id],
  );

  function saveName(e: FormEvent) {
    e.preventDefault();
    const trimmed = name.trim();
    if (trimmed && trimmed !== currentName) void enqueue("device.rename", null, { display_name: trimmed });
  }

  return (
    <div className="space-y-6 p-3">
      <section className="space-y-2">
        <h2 className="px-1 text-sm font-medium text-muted-foreground">{t("settings.device")}</h2>
        <form onSubmit={saveName} className="space-y-2 rounded-xl border bg-card p-4">
          <label htmlFor="display-name" className="text-sm font-medium">
            {t("settings.displayName")}
          </label>
          <div className="flex gap-2">
            <Input id="display-name" value={name} maxLength={50} onChange={(e) => setName(e.target.value)} />
            <Button type="submit" disabled={!name.trim() || name.trim() === currentName}>
              {t("common.save")}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t("settings.displayNameHint")}</p>
        </form>
      </section>

      <section className="space-y-2">
        <h2 className="px-1 text-sm font-medium text-muted-foreground">{t("settings.language")}</h2>
        <div className="grid grid-cols-2 gap-2">
          {languages.map((l) => (
            <Button
              key={l.code}
              variant="outline"
              className={cn(
                i18n.resolvedLanguage === l.code && "border-primary bg-accent text-accent-foreground",
              )}
              onClick={() => void i18n.changeLanguage(l.code)}
            >
              {l.label}
            </Button>
          ))}
        </div>
      </section>

      {group && (
        <section className="space-y-2">
          <h2 className="px-1 text-sm font-medium text-muted-foreground">
            {t("settings.hiddenSuggestions")}
          </h2>
          <div className="rounded-xl border bg-card">
            <p className="border-b px-4 py-2 text-xs text-muted-foreground">
              {t("settings.hiddenSuggestionsHint", { group: group.name })}
            </p>
            {dismissals?.length === 0 && (
              <p className="px-4 py-3 text-sm text-muted-foreground">{t("settings.noHiddenSuggestions")}</p>
            )}
            <ul className="divide-y">
              {dismissals?.map((d) => (
                <li key={d.name} className="flex items-center justify-between px-4 py-2">
                  <span>{d.name}</span>
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => void enqueue("shopping.suggestion.restore", group.id, { name: d.name })}
                  >
                    {t("settings.restore")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      {group && <Categories groupId={group.id} groupName={group.name} />}
    </div>
  );
}

function Categories({ groupId, groupName }: { groupId: string; groupName: string }) {
  const { t } = useTranslation();
  const categories = useCategories(groupId);
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);

  function add(e: FormEvent) {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    void enqueue("receipts.category.add", groupId, { id: uuidv7(), name });
    setNewName("");
  }

  function rename(e: FormEvent) {
    e.preventDefault();
    const name = editing?.name.trim();
    if (editing && name) void enqueue("receipts.category.rename", groupId, { id: editing.id, name });
    setEditing(null);
  }

  return (
    <section className="space-y-2">
      <h2 className="px-1 text-sm font-medium text-muted-foreground">{t("settings.categories")}</h2>
      <div className="rounded-xl border bg-card">
        <p className="border-b px-4 py-2 text-xs text-muted-foreground">
          {t("settings.categoriesHint", { group: groupName })}
        </p>
        <ul className="divide-y">
          {categories.map((c) => (
            <li key={c.id} className="flex items-center gap-2 px-4 py-1.5">
              {editing?.id === c.id ? (
                <form onSubmit={rename} className="flex flex-1 gap-2">
                  <Input
                    autoFocus
                    value={editing.name}
                    maxLength={50}
                    onChange={(e) => setEditing({ id: c.id, name: e.target.value })}
                    onBlur={rename}
                  />
                </form>
              ) : (
                <>
                  <span className="flex-1 truncate">{c.name}</span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("settings.renameCategory")}
                    onClick={() => setEditing({ id: c.id, name: c.name })}
                  >
                    <Pencil className="size-4" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-destructive"
                    aria-label={t("common.delete")}
                    onClick={() => setDeleting({ id: c.id, name: c.name })}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
        <form onSubmit={add} className="flex gap-2 border-t p-3">
          <Input
            value={newName}
            maxLength={50}
            placeholder={t("settings.addCategory")}
            onChange={(e) => setNewName(e.target.value)}
          />
          <Button type="submit" size="icon" disabled={!newName.trim()} aria-label={t("common.add")}>
            <Plus className="size-5" />
          </Button>
        </form>
      </div>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("settings.deleteCategoryConfirm", { name: deleting?.name ?? "" })}
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          if (deleting) void enqueue("receipts.category.delete", groupId, { id: deleting.id });
        }}
      />
    </section>
  );
}
