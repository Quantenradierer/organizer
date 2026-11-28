import { v7 as uuidv7 } from "uuid";
import { ApiError, requestJson } from "@/api/client";
import type { JoinOut } from "@/api/types";
import { selectGroup } from "@/lib/hooks";
import { enqueue, online } from "@/sync/engine";

export async function createGroup(name: string): Promise<string> {
  const id = uuidv7();
  await enqueue("group.create", id, { name: name.trim() });
  await selectGroup(id);
  return id;
}

export type JoinError =
  | "invalid_code"
  | "rate_limited"
  | "group_full"
  | "too_many_groups"
  | "offline"
  | "unknown";

export async function joinGroup(
  code: string,
): Promise<{ ok: true; name: string } | { ok: false; error: JoinError }> {
  if (!navigator.onLine) return { ok: false, error: "offline" };
  try {
    const res = await online(() => requestJson<JoinOut>("POST", "/groups/join", { body: { code } }));
    await selectGroup(res.group_id);
    return { ok: true, name: res.name };
  } catch (e) {
    if (e instanceof ApiError) {
      if (e.status === 404) return { ok: false, error: "invalid_code" };
      if (e.status === 429) return { ok: false, error: "rate_limited" };
      if (e.status === 409 && (e.detail === "group_full" || e.detail === "too_many_groups")) {
        return { ok: false, error: e.detail };
      }
    }
    return { ok: false, error: e instanceof TypeError ? "offline" : "unknown" };
  }
}

export function joinLink(code: string): string {
  return `${location.origin}/join/${code}`;
}
