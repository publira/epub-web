import type { Messages } from "./index";

/** Selects the messages used by Client Components, including deferred UI. */
export const selectClientMessages = ({
  app: { languageSwitcher, modeTabs },
  build,
  comicViewer,
  common,
  draft,
  drag,
  error,
  extract,
  gallery,
  inspection,
  limits,
  privacy,
  sortableFields,
  terms,
  upload,
}: Messages) => ({
  app: { languageSwitcher, modeTabs },
  build,
  comicViewer,
  common,
  draft,
  drag,
  error,
  extract,
  gallery,
  inspection,
  limits,
  privacy,
  sortableFields,
  terms,
  upload,
});

export type ClientCatalog = ReturnType<typeof selectClientMessages>;
