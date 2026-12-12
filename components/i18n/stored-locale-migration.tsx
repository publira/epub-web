"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

import { migrateStoredLocale } from "#lib/i18n";

/**
 * Moves a choice found in localStorage into the cookie, and fetches the page
 * again, which proxy.go then renders in it.
 */
export const StoredLocaleMigration = () => {
  const router = useRouter();
  const migrate = useEffectEvent(() => {
    if (migrateStoredLocale() !== null) {
      router.refresh();
    }
  });

  // Once on mount: the router is read when it runs, not a reason to run again.
  useEffect(() => {
    migrate();
  }, []);

  return null;
};
