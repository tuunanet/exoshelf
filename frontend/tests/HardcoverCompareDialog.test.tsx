import { describe, expect, it, vi } from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { HardcoverCompareDialog } from "@/components/books/metadata/HardcoverCompareDialog";
import type { HardcoverComparison } from "../../electron/shared/hardcoverCompare";
import type { MetadataFields } from "@/types/domain";

const IMG_PAYLOAD = "<img src=x onerror=window.__pwned=1>";

const CURRENT: MetadataFields = {
  title: "Local Dune",
  subtitle: "Sub",
  authors: ["Ada Lovelace"],
  publisher: "Ace",
  language: "en",
  isbn: "111",
  publicationDate: "1965",
  series: "Other",
  seriesIndex: 2,
  description: "Local description",
  subjects: ["Computing"],
};

const REMOTE: HardcoverComparison["fields"] = {
  title: "Remote Dune",
  subtitle: "Sub",
  authors: ["Frank Herbert"],
  publisher: null,
  language: "en",
  isbn: "9780441013593",
  publicationDate: null,
  series: "Dune",
  seriesIndex: 1,
  description: IMG_PAYLOAD,
  subjects: ["Science Fiction"],
};

function comparison(overrides: Partial<HardcoverComparison> = {}): HardcoverComparison {
  return {
    hardcoverBookId: 42,
    coverPath: "/covers/remote.jpg",
    fields: REMOTE,
    ...overrides,
  };
}

function renderDialog(
  overrides: {
    comparison?: Partial<HardcoverComparison>;
    current?: MetadataFields;
    coverPath?: string | null;
    onApply?: (form: MetadataFields, applyCover: boolean) => Promise<void>;
    onOpenChange?: (open: boolean) => void;
  } = {},
) {
  const onApply = overrides.onApply ?? vi.fn(async () => {});
  const onOpenChange = overrides.onOpenChange ?? vi.fn();
  const view = render(
    <HardcoverCompareDialog
      open
      comparison={comparison(overrides.comparison)}
      metadata={{ coverPath: overrides.coverPath ?? null }}
      current={overrides.current ?? CURRENT}
      onApply={onApply}
      onOpenChange={onOpenChange}
    />,
  );
  return { onApply, onOpenChange, view };
}

describe("HardcoverCompareDialog", () => {
  it("starts differing rows unticked and disables equal or unavailable rows", () => {
    renderDialog();

    expect(screen.getByTestId("hardcover-compare-check-title")).toBeEnabled();
    expect(screen.getByTestId("hardcover-compare-check-title")).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getByTestId("hardcover-compare-check-authors")).toBeEnabled();
    expect(screen.getByTestId("hardcover-compare-check-isbn")).toBeEnabled();

    expect(screen.getByTestId("hardcover-compare-check-subtitle")).toBeDisabled();
    expect(screen.getByTestId("hardcover-compare-check-language")).toBeDisabled();
    expect(screen.getByTestId("hardcover-compare-check-publisher")).toBeDisabled();
    expect(screen.getByTestId("hardcover-compare-check-publicationDate")).toBeDisabled();
  });

  it("ticks the cover only when the book has no cover", () => {
    renderDialog();
    expect(screen.getByTestId("hardcover-compare-cover-check")).toBeEnabled();
    expect(screen.getByTestId("hardcover-compare-cover-check")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    renderDialog({ coverPath: "/covers/mine.jpg" });
    const checks = screen.getAllByTestId("hardcover-compare-cover-check");
    expect(checks[1]).toBeEnabled();
    expect(checks[1]).toHaveAttribute("aria-checked", "false");
  });

  it("lets the reader replace an existing cover", async () => {
    const { onApply } = renderDialog({ coverPath: "/covers/mine.jpg" });

    await userEvent.click(screen.getByTestId("hardcover-compare-cover-check"));
    await userEvent.click(screen.getByTestId("hardcover-compare-apply"));

    expect(onApply).toHaveBeenCalledWith(expect.any(Object), true);
  });

  it("builds the exact form from the draft plus the selected rows", async () => {
    const { onApply, onOpenChange } = renderDialog();

    await userEvent.click(screen.getByTestId("hardcover-compare-check-title"));
    await userEvent.click(screen.getByTestId("hardcover-compare-check-authors"));
    await userEvent.click(screen.getByTestId("hardcover-compare-check-series"));
    await userEvent.click(screen.getByTestId("hardcover-compare-check-subjects"));
    await userEvent.click(screen.getByTestId("hardcover-compare-apply"));

    expect(onApply).toHaveBeenCalledWith(
      {
        title: "Remote Dune",
        subtitle: "Sub",
        authors: ["Frank Herbert"],
        publisher: "Ace",
        language: "en",
        isbn: "111",
        publicationDate: "1965",
        series: "Dune",
        seriesIndex: 1,
        description: "Local description",
        subjects: ["Science Fiction"],
      },
      true,
    );
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("labels the subjects row as a different vocabulary", () => {
    renderDialog();
    expect(screen.getByTestId("hardcover-compare-subjects-note")).toHaveTextContent(
      /different vocabulary/i,
    );
  });

  it("renders hostile remote strings as inert text", () => {
    renderDialog();

    expect(document.body.textContent).toContain(IMG_PAYLOAD);
    expect(document.body.querySelector("img[src='x']")).toBeNull();
    expect(document.body.querySelector("script")).toBeNull();
    expect(screen.getByTestId("hardcover-compare-remote-description")).toHaveTextContent(
      IMG_PAYLOAD,
    );
  });

  it("lets the reader copy a case-only difference", () => {
    renderDialog({
      current: { ...CURRENT, title: "dune" },
      comparison: { fields: { ...REMOTE, title: "Dune" } },
    });

    expect(screen.getByTestId("hardcover-compare-check-title")).toBeEnabled();
  });

  it("keeps the dialog open and shows an apply failure", async () => {
    const onOpenChange = vi.fn();
    renderDialog({
      onOpenChange,
      onApply: vi.fn(async () => {
        throw new Error("The Hardcover cover could not be read.");
      }),
    });

    await userEvent.click(screen.getByTestId("hardcover-compare-check-title"));
    await userEvent.click(screen.getByTestId("hardcover-compare-apply"));

    expect(await screen.findByTestId("hardcover-compare-error")).toHaveTextContent(
      "could not be read",
    );
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("cancels without applying anything", async () => {
    const { onApply, onOpenChange } = renderDialog();

    await userEvent.click(screen.getByTestId("hardcover-compare-cancel"));

    expect(onApply).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
