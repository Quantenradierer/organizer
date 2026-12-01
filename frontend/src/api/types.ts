import type { components } from "./schema";

type S = components["schemas"];

export type Op = S["PushIn"]["ops"][number];
export type OpType = Op["type"];
export type PayloadOf<T extends OpType> = Extract<Op, { type: T }>["payload"];

export type Change = S["PullOut"]["changes"][number];
export type EntityName = Change["entity"];
export type ChangeOf<E extends EntityName> = Extract<Change, { entity: E }>;

export type PullOut = S["PullOut"];
export type PushOut = S["PushOut"];
export type JoinOut = S["JoinOut"];
export type ReceiptFileState = S["ReceiptFileState"];
export type ReceiptLineState = S["ReceiptLineState"];
