import { locksAbi, mathAbi, reportsAbi } from "@kireal/engine/abi";
import { CodeBlock } from "@/components/ui/code";
import { abiLines } from "./abi-lines";

const ABIS = { KirealLocks: locksAbi, KirealMath: mathAbi, KirealReports: reportsAbi };

/** Everything that a contract understands. */
export function ContractAbi({ of }: { readonly of: keyof typeof ABIS }) {
  return (
    <div className="mt-5">
      <CodeBlock what={`the ABI of ${of}`}>{abiLines(ABIS[of]).join("\n")}</CodeBlock>
    </div>
  );
}
