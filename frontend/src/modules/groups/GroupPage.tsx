import { useLiveQuery } from "dexie-react-hooks";
import { Check, Copy, LogOut, Pencil, Share2, UserMinus } from "lucide-react";
import QRCode from "qrcode";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { db, type LocalGroup, type LocalMember } from "@/lib/db";
import { useCurrentGroup, useGroups, useIdentity } from "@/lib/hooks";
import { relativeTime } from "@/lib/utils";
import { enqueue } from "@/sync/engine";
import { joinLink } from "./actions";

export function GroupPage() {
  const group = useCurrentGroup();
  if (!group) return null;
  return <GroupDetails key={group.id} group={group} />;
}

function GroupDetails({ group }: { group: LocalGroup }) {
  const { t, i18n } = useTranslation();
  const me = useIdentity();
  const groups = useGroups() ?? [];
  const members = useLiveQuery(
    async () =>
      (await db.members.where("groupId").equals(group.id).toArray()).sort((a, b) =>
        a.displayName.localeCompare(b.displayName),
      ),
    [group.id],
  );
  const [renaming, setRenaming] = useState(false);
  const [removing, setRemoving] = useState<LocalMember | null>(null);
  const [leaving, setLeaving] = useState(false);
  const isLast = groups.length <= 1;

  return (
    <div className="space-y-6 p-3">
      <section className="flex items-center justify-between gap-2">
        <h1 className="truncate text-2xl font-semibold">{group.name}</h1>
        <Button variant="ghost" size="icon" aria-label={t("groups.rename")} onClick={() => setRenaming(true)}>
          <Pencil className="size-5" />
        </Button>
      </section>

      <InviteCard group={group} />

      <section>
        <h2 className="mb-2 px-1 text-sm font-medium text-muted-foreground">{t("groups.members")}</h2>
        <ul className="divide-y rounded-xl border bg-card">
          {members?.map((m) => {
            const isMe = m.deviceId === me?.id;
            return (
              <li key={m.deviceId} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate">
                    {m.displayName}
                    {isMe && (
                      <span className="ml-2 rounded-full bg-accent px-2 py-0.5 text-xs text-accent-foreground">
                        {t("common.you")}
                      </span>
                    )}
                  </div>
                  {!isMe && (
                    <div className="text-xs text-muted-foreground">
                      {t("groups.lastSeen", { time: relativeTime(m.lastSeenAt, i18n.language) })}
                    </div>
                  )}
                </div>
                {!isMe && (
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`${t("groups.remove")}: ${m.displayName}`}
                    onClick={() => setRemoving(m)}
                  >
                    <UserMinus className="size-5" />
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </section>

      <section>
        <Button
          variant="outline"
          className="w-full text-destructive"
          disabled={isLast}
          onClick={() => setLeaving(true)}
        >
          <LogOut className="size-4" />
          {t("groups.leave")}
        </Button>
        {isLast && <p className="mt-2 text-center text-xs text-muted-foreground">{t("groups.leaveLast")}</p>}
      </section>

      <RenameDialog group={group} open={renaming} onOpenChange={setRenaming} />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={t("groups.remove")}
        description={t("groups.removeConfirm", { name: removing?.displayName })}
        confirmLabel={t("groups.remove")}
        onConfirm={() =>
          removing && void enqueue("group.remove_member", group.id, { device_id: removing.deviceId })
        }
      />
      <ConfirmDialog
        open={leaving}
        onOpenChange={setLeaving}
        title={t("groups.leave")}
        description={t("groups.leaveConfirm", { name: group.name })}
        confirmLabel={t("groups.leave")}
        onConfirm={() => void enqueue("group.leave", group.id, {})}
      />
    </div>
  );
}

function InviteCard({ group }: { group: LocalGroup }) {
  const { t } = useTranslation();
  const [qr, setQr] = useState<string>();
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const link = group.joinCode ? joinLink(group.joinCode) : null;

  useEffect(() => {
    if (!link) return;
    void QRCode.toDataURL(link, { margin: 1, width: 360 }).then(setQr);
  }, [link]);

  async function copy(kind: "code" | "link", text: string) {
    await navigator.clipboard.writeText(text);
    setCopied(kind);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <section className="rounded-xl border bg-card p-4">
      <h2 className="font-medium">{t("groups.invite")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("groups.inviteHint")}</p>
      {group.joinCode && link ? (
        <div className="mt-4 flex flex-col items-center gap-4">
          {qr && <img src={qr} alt="" className="size-44 rounded-lg bg-white p-2" />}
          <button
            type="button"
            className="flex items-center gap-2 font-mono text-2xl tracking-widest"
            onClick={() => void copy("code", group.joinCode as string)}
            aria-label={t("common.copy")}
          >
            {group.joinCode}
            {copied === "code" ? <Check className="size-5 text-primary" /> : <Copy className="size-5" />}
          </button>
          <div className="flex w-full gap-2">
            <Button variant="outline" className="flex-1" onClick={() => void copy("link", link)}>
              {copied === "link" ? <Check className="size-4" /> : <Copy className="size-4" />}
              {copied === "link" ? t("common.copied") : t("groups.copyLink")}
            </Button>
            {"share" in navigator && (
              <Button
                variant="outline"
                className="flex-1"
                onClick={() => void navigator.share({ title: group.name, url: link }).catch(() => {})}
              >
                <Share2 className="size-4" />
                {t("common.share")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        <p className="mt-4 text-sm italic text-muted-foreground">{t("groups.codePending")}</p>
      )}
    </section>
  );
}

function RenameDialog({
  group,
  open,
  onOpenChange,
}: {
  group: LocalGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(group.name);
  useEffect(() => {
    if (open) setName(group.name);
  }, [open, group.name]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (name.trim() && name.trim() !== group.name)
      void enqueue("group.rename", group.id, { name: name.trim() });
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t("groups.rename")}>
      <form onSubmit={submit} className="space-y-4">
        <Input autoFocus value={name} maxLength={100} onChange={(e) => setName(e.target.value)} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!name.trim()}>
            {t("common.save")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
