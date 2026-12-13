import * as z from "zod";

import { ApiError, toApiError } from "./mutations";

const path = "/api/v1/uploads/draft";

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
  document: z.object({ editor: z.unknown(), version: z.literal(1) }),
});

const request = async (method: string, body: string, keepalive = false) => {
  let response: Response;
  try {
    response = await fetch(path, {
      body,
      headers: { "Content-Type": "application/json" },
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
  draftStatusSchema.parse(await request("POST", "{}"));

export const resumeEditorDraft = async (status: DraftVersion) =>
  restoredDraftSchema.parse(
    await request("POST", JSON.stringify({ resume: version(status) }))
  );

export const encodeEditorDraft = (
  status: DraftVersion,
  document: DraftDocument | null
) => JSON.stringify({ ...version(status), document });

export const saveEditorDraft = async (body: string, keepalive: boolean) =>
  draftStatusSchema.parse(await request("PUT", body, keepalive));

export const discardEditorDraft = async (status: DraftVersion) =>
  draftStatusSchema.parse(
    await request("DELETE", JSON.stringify(version(status)))
  );
