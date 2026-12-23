import { CheckIcon, CrossIcon, DashIcon, WarningIcon } from "@/components/ui/icons";
import type { CheckView } from "@/lib/report";

const LOOKS = {
  ok: { Icon: CheckIcon, color: "text-ok" },
  warn: { Icon: WarningIcon, color: "text-warn" },
  danger: { Icon: CrossIcon, color: "text-danger" },
  muted: { Icon: DashIcon, color: "text-muted" },
} as const;

/** A result in words, with a sign that also works without color. */
export function CheckTag({ tone, text }: CheckView) {
  const { Icon, color } = LOOKS[tone];
  return (
    <span className={`inline-flex items-baseline gap-1.5 ${color}`}>
      {/* It's as high as a line, so that it doesn't push the next one away. */}
      <Icon className="h-[1lh] w-5 shrink-0 self-start" />
      <span>{text}</span>
    </span>
  );
}

const LEG = {
  match: { tone: "ok", text: "Match" },
  differs: { tone: "danger", text: "Differs" },
  unavailable: { tone: "muted", text: "Not checked" },
} as const satisfies Record<string, CheckView>;
export const LegTag = ({ check }: { readonly check: keyof typeof LEG }) => <CheckTag {...LEG[check]} />;
