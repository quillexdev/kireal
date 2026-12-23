import { AddressChip } from "@/components/ui/address";
import { CopyButton } from "@/components/ui/copy";
import { shortHex } from "@/lib/format";

/** The ID of a v4 pool has no page of its own in the explorer. */
export const PoolName = ({ kind, id }: { readonly kind: "v3" | "v4"; readonly id: string }) => (
  <span className="inline-flex flex-wrap items-baseline gap-x-2">
    {kind}
    {kind === "v3" ? (
      <AddressChip value={id} what="pool" />
    ) : (
      <span className="inline-flex items-center">
        <span className="font-mono text-[0.92em]" title={id}>
          {shortHex(id)}
        </span>
        <CopyButton text={id} what="pool ID" />
      </span>
    )}
  </span>
);
