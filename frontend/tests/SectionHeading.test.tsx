import { describe, expect, it } from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { SectionHeading } from "@/components/books/SectionHeading";

describe("SectionHeading", () => {
  it("renders the title without a help toggle when no help is given", () => {
    render(<SectionHeading title="Subjects" />);

    expect(screen.getByRole("heading", { name: "Subjects" })).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("reveals the advice on the first click and hides it on the second", async () => {
    const user = userEvent.setup();
    render(
      <SectionHeading
        title="Editions"
        help={{ id: "editions-help", text: "Linked editions keep separate identities." }}
      />,
    );

    expect(screen.queryByText("Linked editions keep separate identities.")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "About editions" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // The target paragraph does not exist while collapsed, so the toggle
    // must not point at an absent id.
    expect(toggle).not.toHaveAttribute("aria-controls");

    await user.click(toggle);
    expect(screen.getByText("Linked editions keep separate identities.")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAttribute("aria-controls", "editions-help");

    await user.click(toggle);
    expect(screen.queryByText("Linked editions keep separate identities.")).not.toBeInTheDocument();
  });

  it("renders row-end content beside the toggle", () => {
    render(<SectionHeading title="Hardcover" trailing={<button type="button">Cancel</button>} />);

    expect(screen.getByRole("button", { name: "Cancel" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "About hardcover" })).not.toBeInTheDocument();
  });
});
