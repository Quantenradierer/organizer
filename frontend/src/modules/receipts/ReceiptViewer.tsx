import { AlertTriangle, ChevronDown, CircleHelp, Loader2, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { LocalReceipt } from "@/lib/db";
import { cn } from "@/lib/utils";
import { enqueue } from "@/sync/engine";
import { FullFile } from "./FullFile";
import { centsInput, parseCents, useCategories, useLabels, useMoney } from "./hooks";
import { LineDialog } from "./LineDialog";
import { linesMismatch, type ResolvedLine, receiptDay, resolveLines } from "./stats";

export function ReceiptViewer({ receipt, onClose }: { receipt: LocalReceipt; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const money = useMoney();
  const labels = useLabels(receipt.groupId);
  const categories = useCategories(receipt.groupId);
  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmExtract, setConfirmExtract] = useState(false);
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState<ResolvedLine | null>(null);
  const hasLines = receipt.lines.length > 0;
  const [showPages, setShowPages] = useState(!hasLines);

  const lines = resolveLines(receipt, labels);
  const mismatch = linesMismatch(receipt);
  const allUploaded = receipt.files.every((f) => f.uploaded);
  const day = new Date(`${receiptDay(receipt)}T12:00:00`).toLocaleDateString(i18n.language);

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={receipt.store ?? t("receipts.unknownStore")}
      description={[day, receipt.totalCents != null ? money(receipt.totalCents, receipt.currency) : null]
        .filter(Boolean)
        .join(" · ")}
      className="sm:max-w-2xl"
    >
      <div className="space-y-4">
        <ExtractionStatus receipt={receipt} />

        {hasLines && (
          <section>
            <div className="mb-1 flex items-center justify-between">
              <h3 className="text-sm font-medium text-muted-foreground">{t("receipts.lines")}</h3>
              <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
                <Pencil className="size-4" />
                {t("receipts.edit")}
              </Button>
            </div>
            <ul className="divide-y rounded-xl border">
              {lines.map((l) => (
                <li key={l.id}>
                  <button
                    type="button"
                    onClick={() => setLine(l)}
                    className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-muted"
                  >
                    <div className="min-w-0 flex-1">
                      <div className={cn("flex items-center gap-1.5 truncate", l.unknown && "text-warning")}>
                        {l.unknown && (
                          <CircleHelp className="size-4 shrink-0" aria-label={t("receipts.unknownHint")} />
                        )}
                        <span className="truncate">{l.name}</span>
                        {l.quantity != null && (
                          <span className="shrink-0 text-sm text-muted-foreground">
                            × {l.quantity.toLocaleString(i18n.language)}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {[
                          l.name !== l.text ? l.text : null,
                          l.categoryId ? categoryNames.get(l.categoryId) : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    <span className={cn("shrink-0 tabular-nums", l.amountCents < 0 && "text-primary")}>
                      {money(l.amountCents, receipt.currency)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {mismatch != null && (
              <p className="mt-2 flex gap-2 text-sm text-warning">
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                {t("receipts.mismatch", {
                  diff: money(Math.abs(mismatch), receipt.currency),
                  direction: t(mismatch > 0 ? "receipts.less" : "receipts.more"),
                })}
              </p>
            )}
          </section>
        )}
        {receipt.extraction === "done" && !hasLines && (
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground">{t("receipts.noLines")}</p>
            <Button variant="ghost" size="sm" onClick={() => setEditing(true)}>
              <Pencil className="size-4" />
              {t("receipts.edit")}
            </Button>
          </div>
        )}

        <section>
          {hasLines && (
            <Button variant="ghost" size="sm" onClick={() => setShowPages(!showPages)}>
              <ChevronDown className={cn("size-4 transition", showPages && "rotate-180")} />
              {t(showPages ? "receipts.hidePages" : "receipts.showPages")}
            </Button>
          )}
          {showPages && (
            <div className="mt-2 space-y-3">
              {receipt.files.map((f) => (
                <FullFile key={f.id} file={f} groupId={receipt.groupId} />
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="mt-5 flex flex-wrap justify-between gap-2">
        <Button variant="ghost" className="text-destructive" onClick={() => setConfirmDelete(true)}>
          <Trash2 className="size-4" />
          {t("common.delete")}
        </Button>
        {receipt.extraction !== "off" && receipt.extraction !== "pending" && allUploaded && (
          <Button
            variant="outline"
            onClick={() =>
              hasLines
                ? setConfirmExtract(true)
                : void enqueue("receipts.receipt.extract", receipt.groupId, { id: receipt.id })
            }
          >
            <RefreshCw className="size-4" />
            {t("receipts.reextract")}
          </Button>
        )}
      </div>

      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={t("receipts.deleteConfirm")}
        confirmLabel={t("common.delete")}
        onConfirm={() => {
          void enqueue("receipts.receipt.delete", receipt.groupId, { id: receipt.id });
          onClose();
        }}
      />
      <ConfirmDialog
        open={confirmExtract}
        onOpenChange={setConfirmExtract}
        title={t("receipts.reextractConfirm")}
        confirmLabel={t("receipts.reextract")}
        onConfirm={() => void enqueue("receipts.receipt.extract", receipt.groupId, { id: receipt.id })}
      />
      {editing && <ReceiptEditDialog receipt={receipt} onClose={() => setEditing(false)} />}
      {line && <LineDialog groupId={receipt.groupId} line={line} onClose={() => setLine(null)} />}
    </Dialog>
  );
}

function ExtractionStatus({ receipt }: { receipt: LocalReceipt }) {
  const { t } = useTranslation();
  const { extraction, extractionError } = receipt;
  if (extraction === "done") return null;
  if (extraction === "off" && receipt.lines.length > 0) return null;
  return (
    <p
      className={cn(
        "flex items-center gap-2 rounded-lg bg-muted px-3 py-2 text-sm",
        extraction === "failed" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {extraction === "pending" && <Loader2 className="size-4 animate-spin" />}
      {extraction === "failed" && <AlertTriangle className="size-4" />}
      <span>
        {t(`receipts.status.${extraction}`)}
        {extraction === "failed" && extractionError && (
          <> {t(`receipts.errors.${extractionError}`, { defaultValue: "" })}</>
        )}
      </span>
    </p>
  );
}

function ReceiptEditDialog({ receipt, onClose }: { receipt: LocalReceipt; onClose: () => void }) {
  const { t } = useTranslation();
  const [store, setStore] = useState(receipt.store ?? "");
  const [date, setDate] = useState(receipt.purchasedOn ?? "");
  const [total, setTotal] = useState(centsInput(receipt.totalCents));
  const totalCents = total.trim() ? parseCents(total) : null;
  const valid = !total.trim() || totalCents != null;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    void enqueue("receipts.receipt.update", receipt.groupId, {
      id: receipt.id,
      store: store.trim(),
      purchased_on: date || null,
      total_cents: totalCents,
    });
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("receipts.editTitle")}
      footer={
        <Button type="submit" form="receipt-form" disabled={!valid}>
          {t("common.save")}
        </Button>
      }
    >
      <form id="receipt-form" onSubmit={save} className="space-y-3">
        <div className="space-y-1">
          <label htmlFor="receipt-store" className="text-sm font-medium">
            {t("receipts.store")}
          </label>
          <Input
            id="receipt-store"
            value={store}
            maxLength={100}
            onChange={(e) => setStore(e.target.value)}
          />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <label htmlFor="receipt-date" className="text-sm font-medium">
              {t("receipts.date")}
            </label>
            <Input id="receipt-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </div>
          <div className="space-y-1">
            <label htmlFor="receipt-total" className="text-sm font-medium">
              {t("receipts.total")}
            </label>
            <Input
              id="receipt-total"
              inputMode="decimal"
              value={total}
              aria-invalid={!valid}
              onChange={(e) => setTotal(e.target.value)}
            />
          </div>
        </div>
      </form>
    </Dialog>
  );
}
