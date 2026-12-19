import { useId } from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import { Dialog, DialogClose, DialogContent } from "./ui/dialog";

interface TermsDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
}

export const TermsDialog = ({ dialogRef }: TermsDialogProps) => {
  const dialogId = useId();
  const t = useClientMessages();

  return (
    <Dialog aria-labelledby={`${dialogId}-title`} dialogRef={dialogRef}>
      <DialogContent>
        <DialogClose aria-label={t("terms.close")} />
        <h2 className="m-0 text-xl" id={`${dialogId}-title`}>
          {t("terms.title")}
        </h2>
        <h3 className="mt-4 mb-0 text-sm font-medium">
          {t("terms.section1.title")}
        </h3>
        <p className="mt-4 mb-0 leading-7">{t("terms.section1.body")}</p>
        <h3 className="mt-5 mb-0 text-sm font-medium">
          {t("terms.section2.title")}
        </h3>
        <p className="mt-2 mb-0 leading-7">{t("terms.section2.body")}</p>
        <h3 className="mt-5 mb-0 text-sm font-medium">
          {t("terms.section3.title")}
        </h3>
        <p className="mt-2 mb-0 leading-7">{t("terms.section3.body")}</p>
        <h3 className="mt-5 mb-0 text-sm font-medium">
          {t("terms.section4.title")}
        </h3>
        <p className="mt-2 mb-0 leading-7">{t("terms.section4.body")}</p>
      </DialogContent>
    </Dialog>
  );
};
