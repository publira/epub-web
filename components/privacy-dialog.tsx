import { useId } from "react";

import { useClientMessages } from "#components/i18n/client-messages";

import { Dialog, DialogClose, DialogContent } from "./ui/dialog";

interface PrivacyDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
}

export const PrivacyDialog = ({ dialogRef }: PrivacyDialogProps) => {
  const dialogId = useId();
  const t = useClientMessages();

  return (
    <Dialog aria-labelledby={`${dialogId}-title`} dialogRef={dialogRef}>
      <DialogContent>
        <DialogClose aria-label={t("privacy.close")} />
        <h2 className="m-0 text-xl" id={`${dialogId}-title`}>
          {t("privacy.title")}
        </h2>
        {(
          ["section1", "section2", "section3", "section4", "section5"] as const
        ).map((section) => (
          <section key={section} className="mt-5">
            <h3 className="m-0 text-sm font-medium">
              {t(`privacy.${section}.title`)}
            </h3>
            <p className="mt-2 mb-0 leading-7">
              {t(`privacy.${section}.body`)}
            </p>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
};
