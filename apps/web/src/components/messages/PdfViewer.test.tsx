// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PdfViewer } from "./PdfViewer";

const createObjectURL = vi.fn(() => "blob:pdf");
const revokeObjectURL = vi.fn();

let root: ReturnType<typeof createRoot> | undefined;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static override createObjectURL = createObjectURL;
      static override revokeObjectURL = revokeObjectURL;
    },
  );
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("reads a PDF in an iframe and drops the object URL when it closes", async () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
  await act(async () => root?.render(<PdfViewer bytes={bytes} title="notes.pdf" />));
  await act(async () => {});
  const frame = container.querySelector("iframe");
  expect(frame?.getAttribute("title")).toBe("notes.pdf");
  expect(frame?.getAttribute("src")).toBe("blob:pdf");
  expect(createObjectURL.mock.calls[0]?.[0].type).toBe("application/pdf");
  await act(async () => root?.unmount());
  root = undefined;
  expect(revokeObjectURL).toHaveBeenCalledWith("blob:pdf");
});
