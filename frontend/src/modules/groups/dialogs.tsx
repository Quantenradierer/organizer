import { type FormEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { createGroup, type JoinError, joinGroup } from "./actions";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function CreateGroupDialog({ open, onOpenChange }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState("");
  const navigate = useNavigate();

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await createGroup(name);
    setName("");
    onOpenChange(false);
    navigate("/group");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("groups.createTitle")}>
      <form onSubmit={submit} className="space-y-4">
        <Input
          autoFocus
          value={name}
          maxLength={100}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("groups.name")}
          aria-label={t("groups.name")}
        />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {t("groups.create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function JoinForm({ initialCode = "", onJoined }: { initialCode?: string; onJoined?: () => void }) {
  const { t } = useTranslation();
  const [code, setCode] = useState(initialCode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<JoinError | null>(null);
  const navigate = useNavigate();

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    const result = await joinGroup(code);
    setBusy(false);
    if (result.ok) {
      onJoined?.();
      navigate("/");
    } else {
      setError(result.error);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <Input
        value={code}
        onChange={(e) => setCode(e.target.value.toUpperCase())}
        placeholder="XXXX-XXXX-XX"
        aria-label={t("groups.joinCode")}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
        className="font-mono tracking-widest"
        maxLength={20}
      />
      {error && (
        <p className="text-sm text-destructive">
          {error === "offline" ? t("groups.joinOffline") : t(`groups.joinErrors.${error}`)}
        </p>
      )}
      <Button type="submit" className="w-full" disabled={busy || code.replace(/[^0-9a-z]/gi, "").length < 10}>
        {busy ? t("groups.joining") : t("groups.joinButton")}
      </Button>
    </form>
  );
}

export function JoinGroupDialog({ open, onOpenChange }: Props) {
  const { t } = useTranslation();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("groups.joinTitle")}
      description={t("groups.joinHint")}
    >
      <JoinForm onJoined={() => onOpenChange(false)} />
    </Dialog>
  );
}
