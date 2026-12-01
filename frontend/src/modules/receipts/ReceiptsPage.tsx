import { AlertTriangle, Camera, CloudUpload, ImagePlus, Loader2 } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router";
import { v7 as uuidv7 } from "uuid";
import { Button } from "@/components/ui/button";
import { db, type LocalReceipt } from "@/lib/db";
import { useCurrentGroup } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { enqueue } from "@/sync/engine";
import { Thumb } from "./FullFile";
import { FileRejected, prepareFile } from "./files";
import { useMoney, useReceipts } from "./hooks";
import { ReceiptViewer } from "./ReceiptViewer";
import { StatsView } from "./StatsView";
import { receiptDay } from "./stats";

export function ReceiptsPage() {
  const { t } = useTranslation();
  const group = useCurrentGroup();
  const [params, setParams] = useSearchParams();
  const view = params.get("view") === "stats" ? "stats" : "list";
  if (!group) return null;
  return (
    <div className="space-y-4 p-3">
      <div className="grid grid-cols-2 rounded-lg bg-muted p-1 text-sm font-medium">
        {(["list", "stats"] as const).map((v) => (
          <button
            key={v}
            type="button"
            onClick={() => setParams(v === "stats" ? { view: "stats" } : {}, { replace: true })}
            className={cn(
              "rounded-md py-1.5",
              view === v ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t(v === "list" ? "receipts.tabList" : "receipts.tabStats")}
          </button>
        ))}
      </div>
      {view === "list" ? (
        <Receipts key={group.id} groupId={group.id} />
      ) : (
        <StatsView key={group.id} groupId={group.id} />
      )}
    </div>
  );
}

function Receipts({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const receipts = useReceipts(groupId);
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  // Keep the viewer in sync with live updates (extraction results, edits).
  const viewing = receipts?.find((r) => r.id === viewingId);

  async function onFiles(e: ChangeEvent<HTMLInputElement>) {
    const selected = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (selected.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const prepared = await Promise.all(selected.map(prepareFile));
      const files = prepared.map((p) => ({ ...p, id: uuidv7() }));
      await db.files.bulkPut(
        files.map((f) => ({
          id: f.id,
          groupId,
          content: f.content,
          thumb: f.thumb,
          uploadContent: true,
          uploadThumb: !!f.thumb,
        })),
      );
      await enqueue("receipts.receipt.create", groupId, {
        id: uuidv7(),
        files: files.map((f) => ({ id: f.id, content_type: f.contentType, size: f.content.size })),
      });
    } catch (err) {
      if (err instanceof FileRejected) setError(t(`receipts.${err.reason}`, { name: err.fileName }));
      else setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <Button onClick={() => cameraRef.current?.click()} disabled={busy}>
          <Camera className="size-5" />
          {t("receipts.takePhoto")}
        </Button>
        <Button variant="outline" onClick={() => fileRef.current?.click()} disabled={busy}>
          <ImagePlus className="size-5" />
          {t("receipts.chooseFile")}
        </Button>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={onFiles} />
        <input
          ref={fileRef}
          type="file"
          accept="image/*,application/pdf"
          multiple
          hidden
          onChange={onFiles}
        />
      </div>
      {busy && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" />
          {t("receipts.processing")}
        </p>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}

      {receipts && receipts.length === 0 && (
        <p className="py-12 text-center text-muted-foreground">{t("receipts.empty")}</p>
      )}

      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {receipts?.map((r) => (
          <li key={r.id}>
            <ReceiptTile receipt={r} onOpen={() => setViewingId(r.id)} />
          </li>
        ))}
      </ul>

      {viewing && <ReceiptViewer receipt={viewing} onClose={() => setViewingId(null)} />}
    </div>
  );
}

function ReceiptTile({ receipt, onOpen }: { receipt: LocalReceipt; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const first = receipt.files[0];
  const pendingUpload = receipt.files.some((f) => !f.uploaded);
  const day = new Date(`${receiptDay(receipt)}T12:00:00`).toLocaleDateString(i18n.language);
  return (
    <button type="button" onClick={onOpen} className="block w-full text-left">
      <div className="relative aspect-[3/4] overflow-hidden rounded-lg border bg-muted">
        {first && <Thumb file={first} groupId={receipt.groupId} />}
        <span className="absolute top-1 right-1 flex gap-1">
          {pendingUpload && (
            <span className="rounded-full bg-card/90 p-1 text-warning" title={t("receipts.uploadPending")}>
              <CloudUpload className="size-4" />
            </span>
          )}
          {receipt.extraction === "pending" && (
            <span
              className="rounded-full bg-card/90 p-1 text-muted-foreground"
              title={t("receipts.status.pending")}
            >
              <Loader2 className="size-4 animate-spin" />
            </span>
          )}
          {receipt.extraction === "failed" && (
            <span
              className="rounded-full bg-card/90 p-1 text-destructive"
              title={t("receipts.status.failed")}
            >
              <AlertTriangle className="size-4" />
            </span>
          )}
        </span>
      </div>
      <div className="mt-1 truncate text-xs font-medium">{receipt.store ?? day}</div>
      <div className="flex justify-between gap-1 text-xs text-muted-foreground">
        <span className="truncate">{receipt.store ? day : ""}</span>
        {receipt.totalCents != null && (
          <span className="shrink-0 tabular-nums">{money(receipt.totalCents, receipt.currency)}</span>
        )}
      </div>
    </button>
  );
}
