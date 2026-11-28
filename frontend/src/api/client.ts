import { type DeviceIdentity, db } from "@/lib/db";

export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`${status}: ${detail}`);
    this.status = status;
    this.detail = detail;
  }
}

/** Thrown when the server can't be reached at all. */
export class NetworkError extends Error {}

let identity: DeviceIdentity | undefined;

export async function getIdentity(): Promise<DeviceIdentity> {
  identity ??= (await db.settings.get("device"))?.value as DeviceIdentity | undefined;
  if (!identity) throw new Error("device identity missing");
  return identity;
}

export function setIdentityCache(value: DeviceIdentity): void {
  identity = value;
}

export async function authHeader(): Promise<string> {
  const { id, secret } = await getIdentity();
  return `Bearer ${id}.${secret}`;
}

interface RequestOptions {
  body?: unknown;
  raw?: Blob;
  auth?: boolean;
  signal?: AbortSignal;
}

export async function request(method: string, path: string, opts: RequestOptions = {}): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.auth !== false) headers.Authorization = await authHeader();
  let body: BodyInit | undefined;
  if (opts.raw) {
    body = opts.raw;
    headers["Content-Type"] = "application/octet-stream";
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers["Content-Type"] = "application/json";
  }
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { method, headers, body, signal: opts.signal });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw e;
    throw new NetworkError((e as Error).message);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      detail = ((await res.json()) as { detail?: string }).detail ?? detail;
    } catch {
      // not JSON
    }
    throw new ApiError(res.status, String(detail));
  }
  return res;
}

export async function requestJson<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  return (await request(method, path, opts)).json() as Promise<T>;
}
