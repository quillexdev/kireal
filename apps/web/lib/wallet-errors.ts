import {
  BaseError,
  ChainMismatchError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";
import { networkName } from "./site";

/** Why a contract refused, in words (docs/08 section 11). */
const REFUSALS: Record<string, string> = {
  // The contract has one error for both reasons.
  UnsupportedToken:
    "This token can't be locked safely. It may take a fee on transfers, or its locked balance has shrunk.",
  // This name is OpenZeppelin's. It also stands for a token that answers a transfer without making it.
  SafeERC20FailedOperation: "The token's own contract didn't move the tokens. Nothing was sent.",
  NothingToRelease: "Nothing has vested since the last release.",
  NotTransferable: "This lock can't be moved to another address.",
  NotBeneficiary: "Only the address that this lock belongs to can do that.",
  UnknownLock: "This lock doesn't exist.",
  AlreadyAnchored: "You've already anchored this report.",
};
export const lineError = (line: number) => `Line ${line}: check the amount and dates.`;
export const gasError = (amount: string) => `You need about ${amount} ETH for gas.`;

/** `lines` are the numbers of the schedules in this transaction, as people see them. The contract counts from zero. */
export function walletErrorText(error: unknown, lines: readonly number[] = []): string {
  if (!(error instanceof BaseError)) return "Something went wrong.";
  const find = <T extends BaseError>(kind: new (...args: never[]) => T) =>
    error.walk((cause) => cause instanceof kind) as T | null;
  if (find(UserRejectedRequestError)) return "You declined the request. Nothing was sent.";
  const refusal = find(ContractFunctionRevertedError);
  const { errorName = "Error", args } = refusal?.data ?? {};
  if (errorName === "InvalidSchedule") {
    const index = Number(args?.[0] ?? 0);
    return lineError(lines[index] ?? index + 1);
  }
  if (errorName === "NotBeneficiary" && find(ContractFunctionExecutionError)?.functionName === "acceptBeneficiary") {
    return "This lock isn't offered to your address any more.";
  }
  if (REFUSALS[errorName]) return REFUSALS[errorName];
  // Kireal's contracts give each of their errors a name, so this one comes from the token.
  if (refusal && (errorName === "Error" || errorName === "Panic")) {
    return "The token's own contract refused this. Nothing was sent.";
  }
  if (find(InsufficientFundsError)) return "This wallet doesn't have enough ETH for gas.";
  if (find(ChainMismatchError)) return `Switch to ${networkName} to continue.`;
  if (find(SwitchChainError)) return "Your wallet couldn't switch the network. Switch it there, then come back.";
  return `Something went wrong. ${error.shortMessage}`;
}
