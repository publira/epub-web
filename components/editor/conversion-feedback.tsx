"use client";

import { useAppConfigPromise, useAppIntl } from "#lib/hooks";
import type { LocalizedText, MessageKey } from "#lib/i18n";
import type { Mode } from "#lib/mode";
import { getApiErrorMessage } from "#lib/mutations";

import { useDraftState } from "./editor-state";

const failureKeys = {
  build: "error.buildFailed",
  extract: "error.extractFailed",
} as const;

export const useConversionFeedback = (mode: Mode) => {
  const config = useAppConfigPromise();
  const [error, writeError] = useDraftState<LocalizedText | null>(
    `${mode}.error`,
    null
  );
  const [success, writeSuccess] = useDraftState<LocalizedText | null>(
    `${mode}.success`,
    null
  );
  const [isClientValidationBlocked, setIsClientValidationBlocked] =
    useDraftState(`${mode}.isClientValidationBlocked`, false);

  // Store the formatter so the message follows the current interface locale.
  const setError = (message: LocalizedText | null) => writeError(() => message);
  const setSuccess = (message: LocalizedText | null) =>
    writeSuccess(() => message);

  return {
    error,
    success,
    isClientValidationBlocked,
    setError,
    setSuccess,
    setIsClientValidationBlocked,
    clearMessages: () => {
      setError(null);
      setSuccess(null);
    },
    setValidationError: (message: LocalizedText) => {
      setError(message);
      setIsClientValidationBlocked(true);
    },
    reportError: async (
      caughtError: unknown,
      defaultMessageKey: MessageKey = failureKeys[mode]
    ) => {
      setError(
        getApiErrorMessage(caughtError, defaultMessageKey, await config)
      );
    },
  };
};

interface ConversionFeedbackProps {
  error: LocalizedText | null;
  success: LocalizedText | null;
}

export const ConversionFeedback = ({
  error,
  success,
}: ConversionFeedbackProps) => {
  const intl = useAppIntl();

  return (
    <>
      <p
        aria-live="polite"
        aria-atomic="true"
        className="m-0 text-sm font-medium text-destructive empty:sr-only"
      >
        {error?.(intl)}
      </p>
      <p
        aria-live="polite"
        aria-atomic="true"
        className="m-0 text-sm font-medium text-success empty:sr-only"
      >
        {success?.(intl)}
      </p>
    </>
  );
};
