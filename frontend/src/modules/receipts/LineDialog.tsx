import { type FormEvent, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { enqueue } from "@/sync/engine";
import { centsInput, parseCents, useCategories, useNameSuggestions } from "./hooks";
import type { ResolvedLine } from "./stats";

/**
 * Name an article (a label for its printed text, valid for the whole group) and
 * optionally correct this line's amount or quantity.
 */
export function LineDialog({
  groupId,
  line,
  onClose,
  allowAmountEdit = true,
}: {
  groupId: string;
  line: ResolvedLine;
  onClose: () => void;
  allowAmountEdit?: boolean;
}) {
  const { t } = useTranslation();
  const categories = useCategories(groupId);
  const suggestions = useNameSuggestions(groupId);
  const listId = useId();
  const [name, setName] = useState(line.unknown ? "" : line.name);
  const [categoryId, setCategoryId] = useState<string | null>(line.categoryId);
  const [amount, setAmount] = useState(centsInput(line.amountCents));
  const [quantity, setQuantity] = useState(
    line.quantity == null ? "" : String(line.quantity).replace(".", ","),
  );

  const amountCents = parseCents(amount);
  const quantityValue = quantity.trim() ? Number(quantity.replace(",", ".")) : null;
  const quantityValid = quantityValue == null || (Number.isFinite(quantityValue) && quantityValue > 0);
  const valid = amountCents != null && quantityValid;

  function save(e: FormEvent) {
    e.preventDefault();
    if (!valid) return;
    const trimmed = name.trim();
    const labelChanged = trimmed !== (line.unknown ? "" : line.name) || categoryId !== line.categoryId;
    if (trimmed && labelChanged) {
      void enqueue("receipts.label.set", groupId, {
        text: line.text,
        name: trimmed,
        category_id: categoryId,
      });
    }
    if (allowAmountEdit && (amountCents !== line.amountCents || quantityValue !== line.quantity)) {
      void enqueue("receipts.line.update", groupId, {
        id: line.id,
        amount_cents: amountCents,
        quantity: quantityValue == null ? null : quantityValue.toFixed(3),
      });
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("receipts.line.title")}
      footer={
        <>
          {line.labeled && (
            <Button
              variant="ghost"
              className="mr-auto text-destructive"
              onClick={() => {
                void enqueue("receipts.label.delete", groupId, { text: line.text });
                onClose();
              }}
            >
              {t("receipts.line.removeLabel")}
            </Button>
          )}
          <Button type="submit" form="line-form" disabled={!valid}>
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id="line-form" onSubmit={save} className="space-y-4">
        <div>
          <div className="text-xs text-muted-foreground">{t("receipts.line.printed")}</div>
          <div className="font-mono text-base">{line.text}</div>
        </div>
        <div className="space-y-1">
          <label htmlFor="line-name" className="text-sm font-medium">
            {t("receipts.line.name")}
          </label>
          <Input
            id="line-name"
            list={listId}
            value={name}
            maxLength={200}
            autoComplete="off"
            placeholder={t("receipts.line.namePlaceholder")}
            onChange={(e) => setName(e.target.value)}
          />
          <datalist id={listId}>
            {suggestions.map((s) => (
              <option key={s} value={s} />
            ))}
          </datalist>
          <p className="text-xs text-muted-foreground">{t("receipts.line.labelHint", { text: line.text })}</p>
        </div>
        <div className="space-y-1">
          <div className="text-sm font-medium">{t("receipts.line.category")}</div>
          <div className="flex flex-wrap gap-1.5">
            {[{ id: null, name: t("receipts.line.noCategory") }, ...categories].map((c) => (
              <button
                key={c.id ?? "none"}
                type="button"
                onClick={() => setCategoryId(c.id)}
                className={cn(
                  "rounded-full border px-3 py-1 text-sm",
                  categoryId === c.id ? "border-primary bg-accent text-accent-foreground" : "hover:bg-muted",
                )}
              >
                {c.name}
              </button>
            ))}
          </div>
        </div>
        {allowAmountEdit && (
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <label htmlFor="line-quantity" className="text-sm font-medium">
                {t("receipts.line.quantity")}
              </label>
              <Input
                id="line-quantity"
                inputMode="decimal"
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                aria-invalid={!quantityValid}
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="line-amount" className="text-sm font-medium">
                {t("receipts.line.amount")}
              </label>
              <Input
                id="line-amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                aria-invalid={amountCents == null}
              />
            </div>
          </div>
        )}
      </form>
    </Dialog>
  );
}
