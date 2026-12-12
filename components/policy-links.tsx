"use client";

import { useRef } from "react";
import { FormattedMessage } from "react-intl";

import { PrivacyDialog } from "./privacy-dialog";
import { TermsDialog } from "./terms-dialog";

const showModal = (dialog: HTMLDialogElement | null) => {
  if (dialog && !dialog.open) {
    dialog.showModal();
  }
};

/** The footer buttons that open the terms and the privacy policy. */
export const PolicyLinks = () => {
  const termsDialogRef = useRef<HTMLDialogElement>(null);
  const privacyDialogRef = useRef<HTMLDialogElement>(null);

  return (
    <>
      <button
        className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
        onClick={() => showModal(termsDialogRef.current)}
        type="button"
      >
        <FormattedMessage id="terms.title" />
      </button>
      <button
        className="cursor-pointer text-sm font-medium text-primary underline underline-offset-4"
        onClick={() => showModal(privacyDialogRef.current)}
        type="button"
      >
        <FormattedMessage id="privacy.title" />
      </button>
      <TermsDialog dialogRef={termsDialogRef} />
      <PrivacyDialog dialogRef={privacyDialogRef} />
    </>
  );
};
