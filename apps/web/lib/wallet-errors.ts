import {
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";

/** Why a contract refused, in words (docs/08 section 11). */
const REFUSALS: Record<string, string> = {
  UnsupportedToken: "This token takes a fee on transfers, so it can't be locked.",
  NothingToRelease: "Nothing has vested since the last release.",
  NotTransferable: "This lock can't be moved to another address.",
  NotBeneficiary: "Only the address that this lock belongs to can do that.",
  UnknownLock: "This lock doesn't exist.",
  AlreadyAnchored: "You've already anchored this report.",
};
export const lineError = (line: number) => `Line ${line}: check the amount and dates.`;
export const gasError = (amount: string) => `You need about ${amount} ETH for gas.`;

/** `firstLine` is the number of the first schedule in this transaction, as people count them. */
export function walletErrorText(error: unknown, firstLine = 1): string {
  if (!(error instanceof BaseError)) return "Something went wrong.";
  const find = <T extends BaseError>(kind: new (...args: never[]) => T) =>
    error.walk((cause) => cause instanceof kind) as T | null;
  if (find(UserRejectedRequestError)) return "You declined the request. Nothing was sent.";
  const refusal = find(ContractFunctionRevertedError)?.data;
  if (refusal?.errorName === "InvalidSchedule") return lineError(firstLine + Number(refusal.args?.[0] ?? 0));
  if (refusal && REFUSALS[refusal.errorName]) return REFUSALS[refusal.errorName] as string;
  if (find(InsufficientFundsError)) return "This wallet doesn't have enough ETH for gas.";
  if (find(SwitchChainError)) return "Your wallet couldn't switch the network. Switch it there, then come back.";
  return `Something went wrong. ${error.shortMessage}`;
}
