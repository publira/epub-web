import * as z from "zod";

/** The page's two panels, named by `?mode=`. */
export const modeSchema = z.enum(["build", "extract"]);

export type Mode = z.infer<typeof modeSchema>;

export const defaultMode: Mode = "build";

/** Reads `?mode=`, falling back to the default for a missing or unknown value. */
export const parseMode = (value: unknown): Mode => {
  const result = modeSchema.safeParse(value);
  return result.success ? result.data : defaultMode;
};
