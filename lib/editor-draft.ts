import { gzipSync } from "fflate";
import * as z from "zod";

import { ApiError, toApiError } from "./mutations";

const path = "/api/v1/uploads/draft";
// The server's limit on a draft save, which applies after decompression.
const maxDocumentBytes = 192 * 1024;
// Leave headroom under Fetch's 64 KiB limit on outstanding keepalive bodies.
// Ordinary saves only use it to decide when to compress.
const maxKeepaliveBytes = 60 * 1024;

interface DraftRequestBody {
  body: BodyInit;
  compressed?: boolean;
}

export interface DraftWrite {
  id: string;
  keepalive: boolean;
}

export const draftRefSchema = z.object({
  asset: z.uuid(),
  kind: z.enum(["input", "output"]),
  project: z.uuid(),
});

export type DraftRef = z.infer<typeof draftRefSchema>;

export const draftRefKey = ({ project, asset, kind }: DraftRef) =>
  [project, asset, kind].join("/");

interface DraftDocument<Editor = unknown> {
  version: 1;
  projects: string[];
  refs: DraftRef[];
  editor: Editor;
}

const draftStatusSchema = z.object({
  deleting: z.boolean(),
  expires: z.iso.datetime({ offset: true }),
  revision: z.uuid(),
  saved: z.boolean(),
  scope: z.uuid(),
});

export type DraftStatus = z.infer<typeof draftStatusSchema>;
type DraftVersion = Pick<DraftStatus, "revision" | "scope">;

const restoredDraftSchema = z.object({
  available: z.array(draftRefSchema),
  discarded: z.array(z.uuid()),
  document: z.object({
    editor: z.unknown(),
    projects: z.array(z.uuid()).nullish(),
    refs: z.array(draftRefSchema).nullish(),
    version: z.literal(1),
  }),
  // A server that predates encryption leaves this out.
  encrypted: z.array(z.uuid()).default([]),
});

const request = async (
  method: string,
  { body, compressed }: DraftRequestBody,
  keepalive = false
) => {
  let response: Response;
  try {
    response = await fetch(path, {
      body,
      headers: {
        "Content-Type": "application/json",
        ...(compressed && { "Content-Encoding": "gzip" }),
      },
      keepalive,
      method,
    });
  } catch {
    throw new ApiError("network_error", "Could not connect to the server.");
  }
  if (!response.ok) {
    throw await toApiError(response, "upload_unavailable", "");
  }
  return response.json();
};

const version = ({ revision, scope }: DraftVersion) => ({ revision, scope });

export const readEditorDraft = async () =>
  draftStatusSchema.parse(await request("POST", { body: "{}" }));

export const resumeEditorDraft = async (status: DraftVersion) =>
  restoredDraftSchema.parse(
    await request("POST", { body: JSON.stringify({ resume: version(status) }) })
  );

/** Returns null if the draft exceeds the size limit for this kind of save. */
export const encodeEditorDraft = (
  status: DraftVersion,
  document: DraftDocument | null,
  { id, keepalive }: DraftWrite,
  supersedes?: string
): DraftRequestBody | null => {
  const body = JSON.stringify({
    ...version(status),
    document,
    writeId: id,
    supersedes,
  });
  const bytes = new TextEncoder().encode(body);
  if (bytes.byteLength > maxDocumentBytes) {
    return null;
  }
  if (bytes.byteLength <= maxKeepaliveBytes) {
    return { body };
  }
  const compressed = gzipSync(bytes);
  return keepalive && compressed.byteLength > maxKeepaliveBytes
    ? null
    : { body: compressed, compressed: true };
};

export const saveEditorDraft = async (
  body: DraftRequestBody,
  keepalive: boolean
) => draftStatusSchema.parse(await request("PUT", body, keepalive));

export const discardEditorDraft = async (status: DraftVersion) =>
  draftStatusSchema.parse(
    await request("DELETE", { body: JSON.stringify(version(status)) })
  );
