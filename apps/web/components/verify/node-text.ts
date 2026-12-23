import { countText } from "@/lib/format";
import { networkName, site } from "@/lib/site";
import type { NodeTrouble } from "./inputs.worker";

/** What is wrong with a node, and what to do about it. The sentence for FORGOTTEN is from docs/08 section 5. */
export function nodeText(code: NodeTrouble, said: string | null, block: number): string {
  switch (code) {
    case "OTHER_CHAIN":
      return `This node is on another chain, with the ID ${said}. The report is from ${networkName}, with the ID ${site.chainId}.`;
    case "FORGOTTEN":
      return "This node doesn't keep blocks this old. Paste the address of an archive node to check the inputs.";
    case "BEHIND":
      return `This node hasn't got as far as block ${countText(block)}. Its newest one is ${countText(Number(said))}.`;
    case "OTHER_BLOCK":
      return `This node has another block with the number ${countText(block)}. Either the report or this node is wrong. Try another node.`;
    case "BUSY":
      return "This node takes no more requests for now. Try again in a minute, or use another one.";
    case "CLOSED":
      return "This node wants a key. Paste its whole address, with the key in it.";
    case "NO_WEBSITES":
      return "This node doesn't answer websites. Use another one, or the command line tool below.";
    case "NO_ANSWER":
      return said ? `This node couldn't answer. It said: ${said}` : "There's no answer from a node at this address.";
    case "BROKEN":
      return "This node's answers are incomplete, or they don't fit together. Use another one.";
  }
}
