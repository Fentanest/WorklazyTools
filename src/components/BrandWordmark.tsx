import { cn } from "../lib/utils";

type BrandWordmarkProps = {
  variant?: "desktop" | "mobile";
};

export function BrandWordmark({ variant = "desktop" }: BrandWordmarkProps) {
  return (
    <span className={cn("brand-wordmark", variant === "mobile" && "brand-wordmark-mobile")}>
      <span className="brand-wordmark-primary">Worklazy</span>{" "}
      <span className="brand-wordmark-accent">Tools</span>
    </span>
  );
}
