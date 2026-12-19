"use client";

import { useRef } from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import { PrivacyDialog } from "./privacy-dialog";
import { TermsDialog } from "./terms-dialog";

const showModal = (dialog: HTMLDialogElement | null) => {
  if (dialog && !dialog.open) {
    dialog.showModal();
  }
};

/** The footer buttons that open the terms and the privacy policy. */
export const PolicyLinks = () => {
  const t = useClientMessages();
  const termsDialogRef = useRef<HTMLDialogElement>(null);
  const privacyDialogRef = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button
        className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
        onClick={() => showModal(termsDialogRef.current)}
        type="button"
      >
        {t("terms.title")}
      </button>
      <button
        className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
        onClick={() => showModal(privacyDialogRef.current)}
        type="button"
      >
        {t("privacy.title")}
      </button>
      <TermsDialog dialogRef={termsDialogRef} />
      <PrivacyDialog dialogRef={privacyDialogRef} />
    </>
  );
};
