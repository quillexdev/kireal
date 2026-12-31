import { Section } from "@/components/ui/section";
import type { Report, Token } from "@/lib/api";
import { About } from "./about";
import { CustomAmount } from "./custom-amount";
import { Excluded } from "./excluded";
import { ExitCurve } from "./exit-curve";
import { Pools } from "./pools";
import { TokenNow } from "./token-now";
import type { Recompute } from "./use-recompute";

export interface SectionsProps {
  readonly report: Report;
  /** The token as it is now, on its own page. */
  readonly token: Token | null;
  readonly index: number;
  readonly onPick: (index: number) => void;
  readonly recompute: Recompute;
  readonly onRecompute: () => void;
}

/** Everything about a report that stands below its picture and the slider. */
export const Sections = ({ report, token, index, onPick, recompute, onRecompute }: SectionsProps) => (
  <>
    <div className="my-10">
      <CustomAmount report={report} />
    </div>
    <Section
      title="Exit curve"
      note="What the pools would pay for sales of different sizes, next to what the last price says they're worth."
    >
      <ExitCurve report={report} index={index} onPick={onPick} />
    </Section>
    <Section title="Pools">
      <Pools report={report} index={index} />
    </Section>
    <Section title="What isn't counted" note="Nobody can sell these tokens now, so the report leaves them out.">
      <Excluded report={report} />
    </Section>
    {token && <TokenNow token={token} report={report} />}
    <Section title="About this report">
      <About report={report} recompute={recompute} onRecompute={onRecompute} />
    </Section>
    <Section title="Limits">
      <p className="measure">
        Kireal reads pools, not the token's own rules. A token can still tax, limit or block transfers. New buyers,
        other exchanges and gas aren't included. The amounts are for the best route we found.
      </p>
    </Section>
  </>
);
