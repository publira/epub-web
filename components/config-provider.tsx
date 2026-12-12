"use client";

import { use } from "react";
import type { ReactNode } from "react";

import type { AppConfig } from "#lib/config";
import { AppConfigContext } from "#lib/hooks";

interface ConfigProviderProps {
  children: ReactNode;
  /** The limits the server reads from its environment for this request. */
  config: Promise<AppConfig>;
}

/** Hands the limits to the forms once they arrive. */
export const ConfigProvider = ({ children, config }: ConfigProviderProps) => (
  <AppConfigContext value={use(config)}>{children}</AppConfigContext>
);
