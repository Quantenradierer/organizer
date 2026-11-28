import { useLiveQuery } from "dexie-react-hooks";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { languages } from "@/i18n";
import { db } from "@/lib/db";
import { useCurrentGroup, useIdentity } from "@/lib/hooks";
import { cn } from "@/lib/utils";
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
    </div>
  );
}
