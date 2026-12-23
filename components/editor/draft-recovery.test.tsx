// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { gunzipSync } from "fflate";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TestIntlProvider } from "#components/i18n/test-intl-provider";
import { getEmptyBuildValues } from "#lib/build-draft";
import { captureDraft, restoreDraft } from "#lib/editor-draft-values";
import { createDrafts } from "#lib/editor-drafts";
import type { AppConfig } from "#lib/hooks";
import { AppConfigContext } from "#lib/hooks";
import { UploadQueue } from "#lib/uploads";

import { DraftRecovery, useDraftChoicePending } from "./draft-recovery";
import { EditorStateProvider, useDraftState } from "./editor-state";

const scope = "922efca4-2d1a-496c-b63a-4a35a7907091";
const revision = "cca87368-bf06-40a0-8307-939705735789";
const project = "5d9ce635-6ac1-4b90-85ad-fca1e78a71eb";
const asset = "1f89c236-65e0-4548-80cf-318f0a865158";

const savedStatus = () => ({
  deleting: false,
  expires: new Date(Date.now() + 600_000).toISOString(),
  revision,
  saved: true,
  scope,
});

// A version 1 document as first saved. Do not add later fields here: this
// fixture proves that drafts saved before them still restore.
const firstEditorDocument = () => ({
  build: {
    authors: [{ id: "author-1", value: "" }],
    buildAssets: [],
    cover: true,
    coverAssetId: "",
    direction: "rtl",
    imageQuality: {
      format: "auto",
      jpegQuality: null,
      longEdge: null,
      preset: "original",
    },
    language: "",
    layout: "pre-paginated",
    metadata: { reuseIdentifier: false },
    splitPolicy: "auto",
    spread: "right",
    title: "Saved book",
    viewport: { height: "", mode: "auto", normalizeRaster: false, width: "" },
  },
  extractFile: null,
  languagePicked: false,
  selected: [],
});

const offerDraft = async (editor: unknown, ...responses: Response[]) => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(savedStatus()))
    .mockResolvedValueOnce(
      Response.json({
        available: [],
        discarded: [],
        document: { editor, version: 1 },
      })
    );
  for (const response of responses) {
    fetcher.mockResolvedValueOnce(response);
  }
  vi.stubGlobal("fetch", fetcher);
  await showEditor();
  await act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
  });
  return fetcher;
};

const Editor = () => {
  const [values, setValues] = useDraftState(
    "build.values",
    getEmptyBuildValues()
  );
  return (
    <>
      <span>{values.title || "Empty title"}</span>
      <button
        onClick={() =>
          setValues({ ...values, title: values.title ? "Latest" : "Changed" })
        }
        type="button"
      >
        Edit title
      </button>
    </>
  );
};

// Stands for a control outside the editor, such as the mode tabs.
const Header = () => (
  <span inert={useDraftChoicePending()}>Header controls</span>
);

const editorTree = (
  drafts: ReturnType<typeof createDrafts>,
  config: Promise<AppConfig>
) => (
  <TestIntlProvider>
    <AppConfigContext value={config}>
      <EditorStateProvider drafts={drafts}>
        <Header />
        <DraftRecovery timeZone="UTC">
          <Editor />
        </DraftRecovery>
      </EditorStateProvider>
    </AppConfigContext>
  </TestIntlProvider>
);

const showEditor = async (
  config = Promise.resolve({ directUploads: true } as AppConfig)
) => {
  const drafts = createDrafts();
  await act(() => {
    render(editorTree(drafts, config));
  });
  return drafts;
};

const advanceAutosave = async () => {
  await act(() => vi.advanceTimersByTimeAsync(450));
};

describe(DraftRecovery, () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("defaults to no profile for drafts saved before profile selection", () => {
    const previous = createDrafts();
    const { profile: _profile, ...oldValues } = getEmptyBuildValues();
    previous.set("build.values", { ...oldValues, title: "Saved book" });
    const restored = createDrafts();
    restoreDraft(restored, captureDraft(previous)?.editor, [], []);

    expect(restored.get("build.values")).toMatchObject({
      profile: "none",
      title: "Saved book",
    });
  });

  it("defaults to EPUB for drafts saved before the file format selection", () => {
    const restored = createDrafts();
    restoreDraft(restored, firstEditorDocument(), [], []);

    expect(restored.get("build.values")).toMatchObject({
      outputFormat: "epub",
    });

    const chosen = createDrafts();
    chosen.set("build.values", {
      ...getEmptyBuildValues(),
      outputFormat: "cbz",
    });
    restoreDraft(restored, captureDraft(chosen)?.editor, [], []);

    expect(restored.get("build.values")).toMatchObject({ outputFormat: "cbz" });
  });

  it("restores saved metadata strings as distinct rows and saves the same strings", () => {
    const values = getEmptyBuildValues();
    const saved = {
      ...values.metadata,
      subjects: ["Comics", "Comics"],
    };
    const drafts = createDrafts();
    restoreDraft(
      drafts,
      {
        build: { ...values, metadata: saved },
        extractFile: null,
        languagePicked: false,
        selected: [],
      },
      [],
      []
    );
    const { metadata } = drafts.get("build.values") as typeof values;
    const { subjects } = metadata;

    expect(subjects?.map(({ value }) => value)).toStrictEqual(saved.subjects);
    expect(new Set(subjects?.map(({ id }) => id)).size).toBe(2);
    expect(captureDraft(drafts)?.editor.build.metadata.subjects).toStrictEqual(
      saved.subjects
    );
  });

  it("waits for a resume decision, restores confirmed files in order, and asks for missing files", async () => {
    const previous = createDrafts();
    const page = {
      id: asset,
      input: true as const,
      lastModified: 1,
      name: "page.png",
      project,
      size: 5,
      type: "image/png",
      url: "https://bucket.invalid/?signed=private",
    };
    const queue = UploadQueue.restore("build", project, [page], []);
    previous.set("build.uploads", queue);
    previous.set("build.values", {
      ...getEmptyBuildValues(),
      buildAssets: [
        {
          file: page,
          id: "first",
          options: { split: "keep", rotation: 90 },
          path: "book.cbz/ch1/page.png",
        },
        { id: "blank", options: { background: "#aabbcc", placement: "left" } },
        { file: new File(["image"], "pending.png"), id: "second", options: {} },
        { file: new File(["image"], "another.png"), id: "third", options: {} },
      ],
      chapters: [
        { assetId: "second", id: "unavailable", title: "Missing" },
        { assetId: "first", id: "intro", title: "序章" },
      ],
      profile: "kindle",
      spread: "center",
      title: "Recovered book",
    });
    const document = captureDraft(previous);

    expect(JSON.stringify(document)).not.toContain("signed=private");

    const status = savedStatus();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(status))
      .mockResolvedValueOnce(
        Response.json({
          available: document?.refs,
          discarded: [],
          document,
          encrypted: [project],
        })
      );
    vi.stubGlobal("fetch", fetcher);
    const drafts = await showEditor();

    const expiry = new Intl.DateTimeFormat("en", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(status.expires));
    const availability = screen.getByText(
      `Available until ${expiry}.`
    ).textContent;

    const resume = screen.getByRole("button", { name: "Resume draft" });
    await act(() => {
      fireEvent.click(resume);
    });

    expect({
      availability,
      missing: screen.queryByText(/Select these files again/u)?.textContent,
    }).toStrictEqual({
      availability: `Available until ${expiry}.`,
      missing:
        "Select these files again to continue: pending.png and another.png",
    });
    expect(drafts.get("build.values")).toMatchObject({
      buildAssets: [
        {
          id: "first",
          options: { split: "keep", rotation: 90 },
          path: "book.cbz/ch1/page.png",
        },
        { id: "blank", options: { background: "#aabbcc", placement: "left" } },
      ],
    });

    const restored = drafts.get("build.uploads") as UploadQueue;

    await expect(restored.ready()).resolves.toStrictEqual({
      assets: [asset],
      project,
    });
    expect({
      file: restored.snapshot().files[0].file,
      values: drafts.get("build.values"),
    }).toMatchObject({
      file: {
        encrypted: true,
        url: expect.stringContaining("/api/v1/uploads/download?"),
      },
      values: {
        chapters: [{ assetId: "first", id: "intro", title: "序章" }],
        profile: "kindle",
        title: "Recovered book",
      },
    });
  });

  it("keeps the offer and explains a draft whose encryption key is unavailable", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(Response.json(savedStatus()))
        .mockResolvedValueOnce(
          Response.json(
            { code: "upload_key_unavailable", message: "Unavailable" },
            { status: 503 }
          )
        )
    );
    await showEditor();
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
    });

    expect({
      alert: screen.getByRole("alert").textContent,
      discard: !!screen.queryByRole("button", {
        name: "Discard draft and delete files",
      }),
    }).toStrictEqual({
      alert:
        "The server cannot open your encrypted images right now. Try again later, or discard them and select the files again.",
      discard: true,
    });
  });

  it("restores a draft saved before later fields were added", async () => {
    await offerDraft(firstEditorDocument());

    expect({
      alert: screen.queryByRole("alert"),
      offer: screen.queryByText("Resume your saved draft?"),
      title: screen.getByText("Saved book").textContent,
    }).toStrictEqual({ alert: null, offer: null, title: "Saved book" });
  });

  it.each([
    {
      editor: () => {
        const { languagePicked: _languagePicked, ...rest } =
          firstEditorDocument();
        return rest;
      },
      label: "a missing field",
    },
    {
      editor: () => {
        const saved = firstEditorDocument();
        return { ...saved, build: { ...saved.build, direction: "ttb" } };
      },
      label: "an invalid field",
    },
  ])(
    "explains a draft with $label and unlocks the editor once it is discarded",
    async ({ editor }) => {
      const fetcher = await offerDraft(
        editor(),
        Response.json({ ...savedStatus(), saved: false })
      );
      const edit = screen.getByRole("button", { name: "Edit title" });

      expect({
        alert: screen.getByRole("alert").textContent,
        header: !!screen.getByText("Header controls").closest("[inert]"),
        inert: !!edit.closest("[inert]"),
        keepEditing: !!screen.queryByRole("button", {
          name: "Keep editing without autosave",
        }),
        resume: screen.queryByRole("button", { name: "Resume draft" }),
        title: screen.queryByText("Saved book"),
      }).toStrictEqual({
        alert:
          "This draft was saved by an older version of the app and can no longer be restored. Discard it to start a new draft.",
        header: true,
        inert: true,
        keepEditing: true,
        resume: null,
        title: null,
      });

      await act(() => {
        fireEvent.click(
          screen.getByRole("button", {
            name: "Discard draft and delete files",
          })
        );
      });

      expect(fetcher).toHaveBeenLastCalledWith(
        "/api/v1/uploads/draft",
        expect.objectContaining({ method: "DELETE" })
      );
      expect({
        alert: screen.queryByRole("alert"),
        header: screen.getByText("Header controls").closest("[inert]"),
        inert: edit.closest("[inert]"),
      }).toStrictEqual({ alert: null, header: null, inert: null });
    }
  );

  it("keeps the retry when the server fails to return the saved draft", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(savedStatus()))
      .mockResolvedValueOnce(new Response(null, { status: 500 }));
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
    });

    expect({
      alert: screen.getByRole("alert").textContent,
      resume: !!screen.queryByRole("button", { name: "Resume draft" }),
    }).toStrictEqual({
      alert: "Could not restore the draft. Try again.",
      resume: true,
    });
  });

  it("keeps chapter targets in the original extraction order when an image expires", () => {
    const drafts = createDrafts();
    const kept = "22547b36-00c8-4dfe-9475-3825721e294f";
    const chapters = [
      { depth: 0, imageIndex: 0, title: "Opening" },
      { depth: 0, imageIndex: 1, title: "終章" },
    ];
    drafts.set("extract.result", {
      archive: null,
      chapters,
      images: [asset, kept].map((id) => ({
        source: {
          id,
          lastModified: 1,
          name: "page.png",
          project,
          size: 1,
          type: "image/png",
        },
      })),
      project,
      readingDirection: "ltr",
      sourceName: "source.epub",
      spreadStartIndex: 0,
      title: "Recovered book",
      zipFilename: "book.zip",
    });
    const available = [{ asset: kept, kind: "output" as const, project }];
    const first = createDrafts();
    restoreDraft(first, captureDraft(drafts)?.editor, available, []);
    const second = createDrafts();
    restoreDraft(second, captureDraft(first)?.editor, available, []);

    expect(second.get("extract.result")).toMatchObject({
      chapters,
      images: [{ source: { id: kept }, sourceIndex: 1 }],
      sourceName: "source.epub",
    });
  });

  it("keeps and saves edits when the user discards the saved draft", async () => {
    const checking = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(checking.promise)
      .mockResolvedValueOnce(Response.json({ ...savedStatus(), saved: false }))
      .mockResolvedValueOnce(Response.json(savedStatus()));
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit title" }));
    await act(() => checking.resolve(Response.json(savedStatus())));
    await act(() => {
      fireEvent.click(
        screen.getByRole("button", {
          name: "Discard draft and delete files",
        })
      );
    });

    expect(screen.queryByText("Resume your saved draft?")).toBeNull();
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/v1/uploads/draft",
      expect.objectContaining({ method: "DELETE" })
    );
    expect(screen.getByText("Changed")).toBeTruthy();

    await advanceAutosave();
    const [, request] = fetcher.mock.lastCall ?? [];

    expect({
      body: JSON.parse(String(request?.body)),
      method: request?.method,
    }).toMatchObject({
      body: { document: { editor: { build: { title: "Changed" } } } },
      method: "PUT",
    });
  });

  it("cleans up replaced uploads without discarding projects in the saved draft", async () => {
    const checking = Promise.withResolvers<Response>();
    const signing = Promise.withResolvers<Response>();
    const previous = createDrafts();
    const savedQueue = UploadQueue.restore("build", undefined, [], [project]);
    previous.set("build.uploads", savedQueue);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(checking.promise)
      .mockReturnValueOnce(signing.promise)
      .mockResolvedValueOnce(
        Response.json({
          available: [],
          discarded: [],
          document: captureDraft(previous),
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetcher);
    const xhr = vi.fn<() => XMLHttpRequest>();
    vi.stubGlobal("XMLHttpRequest", xhr);
    const drafts = await showEditor();
    const queue = UploadQueue.restore("build", undefined, [], [project]);
    await act(() => {
      drafts.set("build.uploads", queue);
      queue.sync([new File(["image"], "new.png")], (file) =>
        Promise.resolve(file)
      );
    });
    const { files, project: replacedProject } = queue.draftState();
    await act(() => checking.resolve(Response.json(savedStatus())));
    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Resume draft" }));
    });

    const restored = drafts.get("build.uploads") as UploadQueue;

    expect(restored.snapshot().deletionFailed).toBeTruthy();

    await act(() => {
      signing.resolve(
        Response.json([{ id: files[0].id, url: "/pending-put" }])
      );
      restored.retryDeletion();
    });

    expect(xhr).not.toHaveBeenCalled();

    const discards = fetcher.mock.calls.filter(
      ([url]) => url === "/api/v1/uploads/discard"
    );
    const discarded = { assets: [], project: replacedProject };

    expect(
      discards.map(([, request]) => JSON.parse(String(request?.body)))
    ).toStrictEqual([discarded, discarded]);
    expect(restored.containsProject(project)).toBeTruthy();
  });

  it("preserves current edits and the saved draft when continuing without autosave", async () => {
    const checking = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValueOnce(checking.promise);
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();

    fireEvent.click(edit);

    await act(() => checking.resolve(Response.json(savedStatus())));

    expect(
      screen.getByRole("button", {
        description:
          "Resuming the saved draft will replace any edits made in this tab.",
        name: "Resume draft",
      })
    ).toBeTruthy();
    expect({
      edits: screen.getByText("Changed").textContent,
      inert: edit.closest("[inert]") !== null,
      requests: fetcher.mock.calls.length,
    }).toStrictEqual({
      edits: "Changed",
      inert: true,
      requests: 1,
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Keep editing without autosave" })
    );
    await advanceAutosave();

    expect({
      edits: screen.getByText("Changed").textContent,
      inert: edit.closest("[inert]"),
      requests: fetcher.mock.calls.length,
    }).toStrictEqual({ edits: "Changed", inert: null, requests: 1 });
  });

  it("waits for an in-progress conversion before allowing the saved draft to replace edits", async () => {
    const checking = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn<typeof fetch>().mockReturnValueOnce(checking.promise)
    );
    const drafts = await showEditor();
    act(() => drafts.set("build.isSending", true));
    await act(() => checking.resolve(Response.json(savedStatus())));
    const resume = screen.getByRole<HTMLButtonElement>("button", {
      description:
        "Wait for the current operation to finish before resuming the saved draft.",
      name: "Resume draft",
    });

    expect(resume.disabled).toBeTruthy();

    act(() => drafts.set("build.isSending", false));

    expect(resume.disabled).toBeFalsy();
  });

  it("keeps the editor interactive during the check and saves edits if there is no draft", async () => {
    const checking = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(checking.promise)
      .mockResolvedValueOnce(Response.json(savedStatus()));
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe(
      "Checking for a saved draft…"
    );

    fireEvent.click(edit);
    await advanceAutosave();

    expect(fetcher).toHaveBeenCalledOnce();

    await act(() =>
      checking.resolve(Response.json({ ...savedStatus(), saved: false }))
    );

    expect({
      edits: screen.getByText("Changed").textContent,
      inert: edit.closest("[inert]"),
      status: screen.getByRole("status").textContent,
    }).toStrictEqual({ edits: "Changed", inert: null, status: "" });

    await advanceAutosave();
    const [, request] = fetcher.mock.lastCall ?? [];

    expect({
      body: JSON.parse(String(request?.body)),
      method: request?.method,
    }).toMatchObject({
      body: { document: { editor: { build: { title: "Changed" } } } },
      method: "PUT",
    });
  });

  it("keeps the local edits and stops autosaving when another tab changes the draft", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...savedStatus(), saved: false }))
      .mockResolvedValueOnce(
        Response.json(
          { code: "draft_conflict", message: "Conflict" },
          { status: 409 }
        )
      );
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();

    fireEvent.click(edit);
    await advanceAutosave();

    expect(screen.getByText(/changed in another tab/u)).toBeTruthy();
    expect(screen.getByText("Changed")).toBeTruthy();

    window.dispatchEvent(new Event("pagehide"));

    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("shows the draft save rate limit and saves the same edits on retry", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...savedStatus(), saved: false }))
      .mockResolvedValueOnce(
        Response.json(
          { code: "upload_rate_limit", message: "Rate limit" },
          {
            status: 429,
          }
        )
      )
      .mockResolvedValueOnce(Response.json(savedStatus()));
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();

    fireEvent.click(edit);
    await advanceAutosave();
    const alert = screen.getByRole("alert");

    expect(alert.textContent).toMatch(/wait a minute, then try again/iu);

    await act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(screen.getByText("Changed")).toBeTruthy();
  });

  it("hands off the latest changes on page hide while autosave is still pending", async () => {
    const saving = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...savedStatus(), saved: false }))
      .mockReturnValueOnce(saving.promise)
      .mockResolvedValueOnce(Response.json(savedStatus()));
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();

    fireEvent.click(edit);
    await act(() => vi.advanceTimersByTimeAsync(449));

    expect(fetcher).toHaveBeenCalledOnce();

    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(fetcher).toHaveBeenCalledTimes(2);

    fireEvent.click(edit);
    window.dispatchEvent(new Event("pagehide"));

    const [, [, initial], [, final]] = fetcher.mock.calls;
    interface WireBody {
      writeId: string;
      document: { editor: { build: { title: string } } };
    }
    const initialBody = JSON.parse(String(initial?.body)) as WireBody;
    const finalBody: unknown = JSON.parse(String(final?.body));

    expect({
      first: initial?.keepalive,
      last: final?.keepalive,
      latest: finalBody,
    }).toMatchObject({
      first: false,
      last: true,
      latest: {
        document: { editor: { build: { title: "Latest" } } },
        supersedes: initialBody.writeId,
      },
    });

    await act(() => {
      saving.resolve(
        Response.json(
          { code: "draft_conflict", message: "Earlier save arrived late" },
          { status: 409 }
        )
      );
    });

    expect({
      alert: screen.queryByRole("alert"),
      status: screen.queryByText(/Draft saved until/u)?.textContent,
    }).toMatchObject({
      alert: null,
      status: expect.stringContaining("Draft saved until"),
    });
  });

  it("keeps the last ordinary save when the draft is too large for keepalive", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ...savedStatus(), saved: false }))
      .mockResolvedValueOnce(Response.json(savedStatus()))
      .mockResolvedValueOnce(Response.json(savedStatus()));
    vi.stubGlobal("fetch", fetcher);
    const drafts = await showEditor();
    // Random hex stays above the 60 KiB keepalive limit even after gzip.
    const description = Array.from({ length: 4096 }, () =>
      crypto.randomUUID().replaceAll("-", "")
    ).join("");
    const values = getEmptyBuildValues();
    const edit = (title: string) =>
      act(() =>
        drafts.set("build.values", {
          ...values,
          metadata: { ...values.metadata, description },
          title,
        })
      );

    edit("Saved");
    await advanceAutosave();

    expect(fetcher).toHaveBeenCalledTimes(2);

    edit("Leaving");
    await act(() => window.dispatchEvent(new Event("pagehide")));

    expect({
      alert: screen.queryByRole("alert"),
      requests: fetcher.mock.calls.length,
      status: screen.queryByText(/Draft saved until/u)?.textContent,
    }).toStrictEqual({
      alert: null,
      requests: 2,
      status: expect.stringContaining("Draft saved until"),
    });

    // A page restored from the back/forward cache saves the skipped edits.
    await advanceAutosave();
    const [, request] = fetcher.mock.lastCall ?? [];
    const saved = JSON.parse(
      new TextDecoder().decode(gunzipSync(request?.body as Uint8Array))
    ) as unknown;

    expect({
      alert: screen.queryByRole("alert"),
      keepalive: request?.keepalive,
      requests: fetcher.mock.calls.length,
      saved,
    }).toMatchObject({
      alert: null,
      keepalive: false,
      requests: 3,
      saved: { document: { editor: { build: { title: "Leaving" } } } },
    });
  });

  it("shows an expired session instead of reopening a draft", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          { code: "upload_session_expired", message: "Expired" },
          { status: 401 }
        )
      );
    vi.stubGlobal("fetch", fetcher);
    await showEditor();
    const alert = screen.getByRole("alert");

    expect(alert.textContent).toMatch(/temporary session expired/u);
    expect(screen.queryByRole("button", { name: "Resume draft" })).toBeNull();
  });

  it("keeps disabled deployments in memory without calling the draft API", async () => {
    const config = Promise.withResolvers<AppConfig>();
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetcher);
    const html = renderToString(editorTree(createDrafts(), config.promise));

    expect(html).toContain("Edit title");
    expect(html).not.toContain("inert");

    await showEditor(config.promise);
    const edit = screen.getByRole("button", { name: "Edit title" });

    expect(edit.closest("[inert]")).toBeNull();

    fireEvent.click(edit);
    await act(() => config.resolve({ directUploads: false } as AppConfig));

    expect({
      edits: screen.getByText("Changed").textContent,
      inert: edit.closest("[inert]"),
    }).toStrictEqual({ edits: "Changed", inert: null });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
