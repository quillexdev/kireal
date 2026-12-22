import { formatAmount, formatExact, symbolOf, type Unit } from "@/lib/format";

interface AmountProps {
  readonly value: bigint | string;
  readonly unit: Unit;
  /** Leaves the unit out where a table's heading already says it. */
  readonly bare?: boolean;
  readonly className?: string;
}

/** At most six significant digits. The exact number is in the tooltip. */
export function Amount({ value, unit, bare = false, className }: AmountProps) {
  const exact = BigInt(value);
  const symbol = symbolOf(unit);
  return (
    <span className={className} title={`${formatExact(exact, unit.decimals)} ${symbol}`}>
      {formatAmount(exact, unit.decimals)}
      {!bare && (
        <>
          {" "}
          <bdi>{symbol}</bdi>
        </>
      )}
    </span>
  );
}
