import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";
import { localDay } from "./date";
import { type DeviceIdentity, db, type LocalGroup, setSetting } from "./db";

export function useIdentity(): DeviceIdentity | undefined {
  return useLiveQuery(async () => (await db.settings.get("device"))?.value as DeviceIdentity | undefined);
}

export function useGroups(): LocalGroup[] | undefined {
  return useLiveQuery(async () => {
    const groups = await db.groups.toArray();
    return groups.sort((a, b) => a.name.localeCompare(b.name));
  });
}

/** The selected group, falling back to the first one if the selection is gone. */
export function useCurrentGroup(): LocalGroup | undefined {
  return useLiveQuery(async () => {
    const selected = (await db.settings.get("currentGroupId"))?.value as string | undefined;
    const group = selected ? await db.groups.get(selected) : undefined;
    if (group) return group;
    const groups = await db.groups.toArray();
    return groups.sort((a, b) => a.name.localeCompare(b.name))[0];
  });
}

export function selectGroup(groupId: string): Promise<void> {
  return setSetting("currentGroupId", groupId);
}

/** Local calendar day, updated when the day changes (for "done today"). */
export function useToday(): number {
  const [today, setToday] = useState(() => localDay(new Date()));
  useEffect(() => {
    const id = setInterval(() => setToday(localDay(new Date())), 60_000);
    return () => clearInterval(id);
  }, []);
  return today;
}
