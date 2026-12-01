import { FileText, Loader2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ReceiptFileState } from "@/api/types";
import { Button } from "@/components/ui/button";
import { useFileUrl } from "./files";

export function Thumb({ file, groupId }: { file: ReceiptFileState; groupId: string }) {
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

export function FullFile({ file, groupId }: { file: ReceiptFileState; groupId: string }) {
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
