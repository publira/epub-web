import type { ReactNode } from "react";

import { App } from "#components/app";

const EditorLayout = ({ children }: { children: ReactNode }) => (
  <App>{children}</App>
);

export default EditorLayout;
