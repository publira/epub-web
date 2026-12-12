"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { migrateStoredLocale } from "#lib/i18n";

/**
 * Moves a choice found in localStorage into the cookie, and fetches the page
 * again, which proxy.go then renders in it.
 */
export const StoredLocaleMigration = () => {
  const router = useRouter();

  useEffect(() => {
    if (migrateStoredLocale() !== null) {
      router.refresh();
    }
  }, [router]);

  return null;
};
