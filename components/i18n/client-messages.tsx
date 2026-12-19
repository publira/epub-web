"use client";

import { createClientMessages } from "@publira/intl/client";

import type { Locale } from "#locales";
import type { ClientCatalog } from "#locales/client";

export const { ClientMessagesProvider, useClientLocale, useClientMessages } =
  createClientMessages<ClientCatalog, Locale>();
