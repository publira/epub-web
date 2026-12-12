"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import type { ReactNode } from "react";

import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";

import { EditorStateProvider } from "./editor-state";

interface EditorProvidersProps {
  children: ReactNode;
  /** The limits the server reads from its environment for this request. */
  config: Promise<AppConfig>;
}

/** Gives the forms their requests, their state, and the limits. */
export const EditorProviders = ({ children, config }: EditorProvidersProps) => {
  // oxlint-disable-next-line react/hook-use-state -- The client is created once and never replaced.
  const [queryClient] = useState(() => new QueryClient());

  return (
    <QueryClientProvider client={queryClient}>
      <EditorStateProvider>
        <AppConfigContext value={config}>{children}</AppConfigContext>
      </EditorStateProvider>
    </QueryClientProvider>
  );
};
