import { useLiveQuery } from "dexie-react-hooks";
import { useEffect, useState } from "react";
import { request } from "@/api/client";
import { db } from "@/lib/db";

export const MAX_FILE_SIZE = 10 * 1024 * 1024;
const MAX_EDGE = 2000;
const THUMB_EDGE = 320;

export type ReceiptContentType = "image/jpeg" | "image/webp" | "application/pdf";

export interface PreparedFile {
  content: Blob;
  thumb?: Blob;
  contentType: ReceiptContentType;
}

export class FileRejected extends Error {
  readonly reason: "tooLarge" | "unsupported";
  readonly fileName: string;

  constructor(reason: "tooLarge" | "unsupported", fileName: string) {
    super(reason);
    this.reason = reason;
    this.fileName = fileName;
  }
}

/** Downscale images on the device; PDFs are passed through. */
export async function prepareFile(file: File): Promise<PreparedFile> {
  if (file.type === "application/pdf") {
    if (file.size > MAX_FILE_SIZE) throw new FileRejected("tooLarge", file.name);
    return { content: file, contentType: "application/pdf" };
  }
  if (!file.type.startsWith("image/")) throw new FileRejected("unsupported", file.name);
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new FileRejected("unsupported", file.name);
  }
  const content = await encode(bitmap, MAX_EDGE, 0.82);
  const thumb = await encode(bitmap, THUMB_EDGE, 0.7);
  bitmap.close();
  if (content.size > MAX_FILE_SIZE) throw new FileRejected("tooLarge", file.name);
  return { content, thumb, contentType: content.type as ReceiptContentType };
}

async function encode(bitmap: ImageBitmap, maxEdge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas unsupported");
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  // Safari can't encode WebP and silently returns PNG; fall back to JPEG then.
  const webp = await toBlob(canvas, "image/webp", quality);
  if (webp?.type === "image/webp") return webp;
  const jpeg = await toBlob(canvas, "image/jpeg", quality);
  if (!jpeg) throw new Error("encoding failed");
  return jpeg;
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * Object URL for a receipt file (content or thumb). Served from the local store;
 * fetched from the server and cached locally when `fetchIfMissing` is set.
 */
export function useFileUrl(
  fileId: string,
  groupId: string,
  kind: "content" | "thumb",
  fetchIfMissing: boolean,
): { url?: string; failed: boolean } {
  const blob = useLiveQuery(async () => (await db.files.get(fileId))?.[kind] ?? null, [fileId, kind]);
  const [url, setUrl] = useState<string>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!blob) return;
    const u = URL.createObjectURL(blob);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [blob]);

  useEffect(() => {
    if (blob !== null || !fetchIfMissing) return;
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const res = await request("GET", `/receipts/files/${fileId}/${kind}`);
        const data = await res.blob();
        if (cancelled) return;
        const existing = await db.files.get(fileId);
        if (existing) await db.files.update(fileId, { [kind]: data });
        else
          await db.files.put({ id: fileId, groupId, [kind]: data, uploadContent: false, uploadThumb: false });
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [blob, fetchIfMissing, fileId, groupId, kind]);

  return { url, failed };
}
