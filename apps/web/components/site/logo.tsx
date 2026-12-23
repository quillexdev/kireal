import { MARK } from "@/components/share/brand";

export function Mark({ className = "size-8" }: { readonly className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden="true" focusable="false">
      <path className="fill-ink" d={MARK.upright} />
      <path className="fill-streak" d={MARK.streak} />
    </svg>
  );
}
