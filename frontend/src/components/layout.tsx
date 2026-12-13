import { Check, ChevronDown, LogIn, Plus, Receipt, Settings, ShoppingCart, Users } from "lucide-react";
import { DropdownMenu as DM } from "radix-ui";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { NavLink, Outlet } from "react-router";
import { selectGroup, useCurrentGroup, useGroups } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import { CreateGroupDialog, JoinGroupDialog } from "@/modules/groups/dialogs";
import { SyncIndicator } from "./sync-indicator";

function GroupSwitcher() {
  const { t } = useTranslation();
  const groups = useGroups() ?? [];
  const current = useCurrentGroup();
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const itemClass =
    "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-[highlighted]:bg-muted";

  return (
    <>
      <DM.Root>
        <DM.Trigger
          className="flex min-w-0 items-center gap-1 rounded-lg px-2 py-1 text-lg font-semibold hover:bg-muted"
          aria-label={t("groups.switch")}
        >
          <span className="truncate">{current?.name ?? "…"}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content
            align="start"
            sideOffset={6}
            className="z-50 min-w-56 rounded-xl border bg-card p-1 shadow-lg"
          >
            {groups.map((g) => (
              <DM.Item key={g.id} className={itemClass} onSelect={() => void selectGroup(g.id)}>
                <Check className={cn("size-4", g.id !== current?.id && "invisible")} />
                <span className="truncate">{g.name}</span>
              </DM.Item>
            ))}
            <DM.Separator className="my-1 h-px bg-border" />
            <DM.Item className={itemClass} onSelect={() => setCreateOpen(true)}>
              <Plus className="size-4" />
              {t("groups.create")}
            </DM.Item>
            <DM.Item className={itemClass} onSelect={() => setJoinOpen(true)}>
              <LogIn className="size-4" />
              {t("groups.join")}
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      <CreateGroupDialog open={createOpen} onOpenChange={setCreateOpen} />
      <JoinGroupDialog open={joinOpen} onOpenChange={setJoinOpen} />
    </>
  );
}

const tabs = [
  { to: "/", icon: ShoppingCart, label: "nav.shopping" },
  { to: "/receipts", icon: Receipt, label: "nav.receipts" },
  { to: "/group", icon: Users, label: "nav.group" },
  { to: "/settings", icon: Settings, label: "nav.settings" },
] as const;

export function Layout() {
  const { t } = useTranslation();
  return (
    <div className="mx-auto flex h-full max-w-2xl flex-col">
      <header className="flex items-center justify-between gap-2 border-b px-3 pt-[max(0.5rem,env(safe-area-inset-top))] pb-2">
        <GroupSwitcher />
        <SyncIndicator />
      </header>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <Outlet />
      </main>
      <nav className="grid grid-cols-4 border-t pb-[env(safe-area-inset-bottom)]">
        {tabs.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            end
            className={({ isActive }) =>
              cn(
                "flex flex-col items-center gap-0.5 py-2 text-xs",
                isActive ? "text-primary" : "text-muted-foreground",
              )
            }
          >
            <Icon className="size-5" />
            {t(label)}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
