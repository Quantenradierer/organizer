import { useLiveQuery } from "dexie-react-hooks";
import { Camera, CloudUpload, FileText, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { type ChangeEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { v7 as uuidv7 } from "uuid";
import type { ReceiptFileState } from "@/api/types";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { db, type LocalReceipt } from "@/lib/db";
import { useCurrentGroup } from "@/lib/hooks";
import { enqueue } from "@/sync/engine";
import { FileRejected, prepareFile, useFileUrl } from "./files";

export function ReceiptsPage() {
  const group = useCurrentGroup();
  if (!group) return null;
  return <Receipts key={group.id} groupId={group.id} />;
}

function Receipts({ groupId }: { groupId: string }) {
  const { t } = useTranslation();
  const receipts = useLiveQuery(
    async () =>
      (await db.receipts.where("groupId").equals(groupId).toArray()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt),
      ),
    [groupId],
  );
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [viewing, setViewing] = useState<LocalReceipt | null>(null);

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
    <div className="space-y-4 p-3">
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
            <ReceiptTile receipt={r} onOpen={() => setViewing(r)} />
          </li>
        ))}
      </ul>

      {viewing && <ReceiptViewer receipt={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}

function ReceiptTile({ receipt, onOpen }: { receipt: LocalReceipt; onOpen: () => void }) {
  const { t, i18n } = useTranslation();
  const first = receipt.files[0];
  const pendingUpload = receipt.files.some((f) => !f.uploaded);
  return (
    <button type="button" onClick={onOpen} className="block w-full text-left">
      <div className="relative aspect-[3/4] overflow-hidden rounded-lg border bg-muted">
        {first && <Thumb file={first} groupId={receipt.groupId} />}
        {pendingUpload && (
          <span
            className="absolute top-1 right-1 rounded-full bg-card/90 p-1 text-warning"
            title={t("receipts.uploadPending")}
          >
            <CloudUpload className="size-4" />
          </span>
        )}
      </div>
      <div className="mt-1 text-xs">
        {new Date(receipt.createdAt).toLocaleDateString(i18n.language)}
        {receipt.files.length > 1 && (
          <span className="text-muted-foreground">
            {" "}
            · {t("receipts.pages", { count: receipt.files.length })}
          </span>
        )}
      </div>
    </button>
  );
}

function Thumb({ file, groupId }: { file: ReceiptFileState; groupId: string }) {
  const isPdf = file.content_type === "application/pdf";
  const { url } = useFileUrl(file.id, groupId, "thumb", !isPdf && file.has_thumb && navigator.onLine);
  if (isPdf || !url) {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <FileText className="size-8" />
      </div>
    );
  }
  return <img src={url} alt="" className="h-full w-full object-cover" />;
}

function ReceiptViewer({ receipt, onClose }: { receipt: LocalReceipt; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={new Date(receipt.createdAt).toLocaleString(i18n.language)}
      className="sm:max-w-2xl"
    >
      <div className="space-y-3">
        {receipt.files.map((f) => (
          <FullFile key={f.id} file={f} groupId={receipt.groupId} />
        ))}
      </div>
      <div className="mt-5 flex justify-start">
        <Button variant="ghost" className="text-destructive" onClick={() => setConfirm(true)}>
          <Trash2 className="size-4" />
          {t("common.delete")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title={t("receipts.deleteConfirm")}
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          void enqueue("receipts.receipt.delete", receipt.groupId, { id: receipt.id });
          onClose();
        }}
      />
    </Dialog>
  );
}

function FullFile({ file, groupId }: { file: ReceiptFileState; groupId: string }) {
  const { t } = useTranslation();
  const { url, failed } = useFileUrl(file.id, groupId, "content", file.uploaded);
  if (!url) {
    return (
      <div className="flex h-40 items-center justify-center rounded-lg bg-muted text-sm text-muted-foreground">
        {failed || !file.uploaded ? (
          t("receipts.notAvailableOffline")
        ) : (
          <Loader2 className="size-5 animate-spin" />
        )}
      </div>
    );
  }
  if (file.content_type === "application/pdf") {
    return (
      <Button variant="outline" className="w-full" onClick={() => window.open(url, "_blank")}>
        <FileText className="size-5" />
        {t("receipts.openPdf")}
      </Button>
    );
  }
  return <img src={url} alt={t("receipts.page", { n: file.position + 1 })} className="w-full rounded-lg" />;
}
