import { useLiveQuery } from "dexie-react-hooks";
import { Check, CloudOff, Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { db } from "@/lib/db";
import { cn, relativeTime } from "@/lib/utils";
import { syncNow } from "@/sync/engine";
import { useSyncState } from "@/sync/state";
import { Button } from "./ui/button";
import { Dialog } from "./ui/dialog";

export function SyncIndicator() {
  const { t, i18n } = useTranslation();
  const state = useSyncState();
  const [open, setOpen] = useState(false);
  const pendingOps = useLiveQuery(() => db.outbox.count(), [], 0);
  const pendingUploads = useLiveQuery(
    () => db.files.filter((f) => f.uploadContent || f.uploadThumb).count(),
    [],
    0,
  );
  const pending = pendingOps + pendingUploads;

  const label =
    state.status === "offline"
      ? pending > 0
        ? t("sync.offlinePending", { count: pending })
        : t("sync.offline")
      : t(`sync.${state.status}`);

  const Icon = { synced: Check, syncing: Loader2, offline: CloudOff, error: TriangleAlert }[state.status];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          "flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium",
          state.status === "synced" && "text-muted-foreground",
          state.status === "syncing" && "text-muted-foreground",
          state.status === "offline" && "bg-muted text-foreground",
          state.status === "error" && "bg-destructive/15 text-destructive",
        )}
        aria-label={label}
      >
        <Icon className={cn("size-4", state.status === "syncing" && "animate-spin")} />
        <span className={cn(state.status === "synced" && "sr-only sm:not-sr-only")}>{label}</span>
      </button>
      <Dialog open={open} onOpenChange={setOpen} title={t("sync.title")} description={label}>
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t("sync.lastSync")}</dt>
          <dd>{state.lastSyncAt ? relativeTime(state.lastSyncAt, i18n.language) : t("sync.never")}</dd>
          <dt className="text-muted-foreground">{t("sync.pendingChanges")}</dt>
          <dd>{pendingOps}</dd>
          <dt className="text-muted-foreground">{t("sync.pendingUploads")}</dt>
          <dd>{pendingUploads}</dd>
          {state.error && (
            <>
              <dt className="text-muted-foreground">{t("sync.errorDetail")}</dt>
              <dd className="break-all text-destructive">{state.error}</dd>
            </>
          )}
        </dl>
        <div className="mt-5 flex justify-end">
          <Button onClick={syncNow} disabled={state.status === "syncing"}>
            {t("common.retry")}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
