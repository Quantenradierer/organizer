import { useTranslation } from "react-i18next";
import { useParams } from "react-router";
import { JoinForm } from "./dialogs";

export function JoinPage() {
  const { t } = useTranslation();
  const { code = "" } = useParams();
  return (
    <div className="space-y-4 p-4">
      <h1 className="text-xl font-semibold">{t("groups.joinTitle")}</h1>
      <p className="text-sm text-muted-foreground">{t("groups.joinHint")}</p>
      <JoinForm initialCode={code.toUpperCase()} />
    </div>
  );
}
