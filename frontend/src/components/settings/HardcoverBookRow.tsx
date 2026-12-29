import type { ReactNode } from "react";

export function HardcoverBookRow({
  titles,
  as: Tag = "div",
  className = "",
  children,
}: {
  titles: string[];
  as?: "div" | "li";
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tag className={`rounded-md border p-3 text-sm${className ? ` ${className}` : ""}`}>
      <p className="font-medium">{titles.join(", ") || "Untitled"}</p>
      {children}
    </Tag>
  );
}
