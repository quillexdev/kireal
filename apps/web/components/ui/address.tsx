import { shortHex } from "@/lib/format";
import { explorer } from "@/lib/site";
import { CopyButton } from "./copy";
import { OutsideIcon } from "./icons";

interface AddressChipProps {
  readonly value: string;
  /** What it's the address of, for people who can't see where it stands. */
  readonly what?: string;
  readonly place?: "address" | "tx" | "token";
  /** Shows every digit. They wrap where the line ends. */
  readonly full?: boolean;
  readonly copy?: boolean;
}

/** An address or a hash. It can always be copied whole, and it leads to the block explorer where there is one. */
export function AddressChip({
  value,
  what = "address",
  place = "address",
  full = false,
  copy = true,
}: AddressChipProps) {
  const href = explorer(place, value);
  const shown = full ? value : shortHex(value);
  const text = <span className={`font-mono text-[0.92em] ${full ? "break-all" : "whitespace-nowrap"}`}>{shown}</span>;
  return (
    <span className="inline-flex max-w-full items-center" title={value}>
      {href ? (
        <a
          href={href}
          target="_blank"
          rel="noreferrer"
          className="-my-3.5 inline-flex min-w-0 items-center gap-1 py-3.5 decoration-1 underline-offset-4 hover:underline"
          aria-label={`${what} ${shown} in the block explorer`}
        >
          {text}
          <OutsideIcon className="size-4 shrink-0 text-muted" />
        </a>
      ) : (
        text
      )}
      {copy && <CopyButton text={value} what={what} />}
    </span>
  );
}
