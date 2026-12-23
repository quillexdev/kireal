import type { Abi, AbiParameter } from "viem";

function parameter(input: AbiParameter & { readonly indexed?: boolean }): string {
  // An ABI doesn't keep the names of structs, so their fields are written out.
  const type =
    "components" in input ? `(${input.components.map(parameter).join(", ")})${input.type.slice(5)}` : input.type;
  return [type, input.indexed && "indexed", input.name].filter(Boolean).join(" ");
}
const list = (inputs: readonly AbiParameter[]) => `(${inputs.map(parameter).join(", ")})`;

/** An ABI as one line for each part, which people can read and `parseAbi` of viem too. */
export const abiLines = (abi: Abi): string[] =>
  abi.flatMap((part) => {
    if (part.type === "event" || part.type === "error") return `${part.type} ${part.name}${list(part.inputs)}`;
    if (part.type !== "function") return [];
    const { name, inputs, outputs, stateMutability } = part;
    const words = [`function ${name}${list(inputs)}`];
    if (stateMutability !== "nonpayable") words.push(stateMutability);
    if (outputs.length > 0) words.push(`returns ${list(outputs)}`);
    return words.join(" ");
  });
