import { locksAbi, reportsAbi } from "@kireal/engine/abi";
import {
  type Abi,
  BaseError,
  ChainMismatchError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  encodeErrorResult,
  type Hex,
  InsufficientFundsError,
  SwitchChainError,
  UserRejectedRequestError,
} from "viem";
import { describe, expect, it, vi } from "vitest";
import { walletErrorText } from "./wallet-errors";

vi.mock("./site", () => ({ networkName: "Robinhood Chain" }));

/** What viem throws when a contract refuses a call. */
const refusal = (data: Hex, functionName = "create", abi: Abi = locksAbi) =>
  new ContractFunctionExecutionError(new ContractFunctionRevertedError({ abi, data, functionName }), {
    abi,
    args: [],
    functionName,
  });
const lockError = (errorName: "UnsupportedToken" | "NothingToRelease" | "NotTransferable" | "UnknownLock") =>
  encodeErrorResult({ abi: locksAbi, errorName });

describe("walletErrorText", () => {
  it("says why the lock contract refuses, and doesn't claim more than it knows", () => {
    // Either the tokens didn't arrive in full, or the contract already has less of them than it owes.
    expect(walletErrorText(refusal(lockError("UnsupportedToken")))).toBe(
      "This token can't be locked safely. It may take a fee on transfers, or its locked balance has shrunk.",
    );
    expect(walletErrorText(refusal(lockError("NothingToRelease"), "release"))).toBe(
      "Nothing has vested since the last release.",
    );
    expect(walletErrorText(refusal(lockError("NotTransferable"), "transferBeneficiary"))).toBe(
      "This lock can't be moved to another address.",
    );
    expect(walletErrorText(refusal(lockError("UnknownLock"), "release"))).toBe("This lock doesn't exist.");
    const again = encodeErrorResult({ abi: reportsAbi, errorName: "AlreadyAnchored" });
    expect(walletErrorText(refusal(again, "anchor", reportsAbi))).toBe("You've already anchored this report.");
  });

  it("names the line with a wrong schedule as people see it", () => {
    const third = encodeErrorResult({ abi: locksAbi, errorName: "InvalidSchedule", args: [2n] });
    expect(walletErrorText(refusal(third), [101, 102, 105])).toBe("Line 105: check the amount and dates.");
    expect(walletErrorText(refusal(third))).toBe("Line 3: check the amount and dates.");
  });

  it("knows that an offer can be gone", () => {
    const data = encodeErrorResult({ abi: locksAbi, errorName: "NotBeneficiary" });
    expect(walletErrorText(refusal(data, "acceptBeneficiary"))).toBe(
      "This lock isn't offered to your address any more.",
    );
    expect(walletErrorText(refusal(data, "transferBeneficiary"))).toBe(
      "Only the address that this lock belongs to can do that.",
    );
  });

  it("knows OpenZeppelin's error for a token that didn't move", () => {
    const args = ["0x1111111111111111111111111111111111111111"] as const;
    const data = encodeErrorResult({ abi: locksAbi, errorName: "SafeERC20FailedOperation", args });
    const text = "The token's own contract didn't move the tokens. Nothing was sent.";
    expect(walletErrorText(refusal(data, "release"))).toBe(text);
    expect(walletErrorText(refusal(data))).toBe(text);
  });

  it("tells the token's own refusals from those of Kireal's contracts", () => {
    const text = "The token's own contract refused this. Nothing was sent.";
    const words = encodeErrorResult({
      abi: [{ type: "error", name: "Error", inputs: [{ name: "message", type: "string" }] }],
      errorName: "Error",
      args: ["Too much at once"],
    });
    expect(walletErrorText(refusal(words, "release"))).toBe(text);
    // Most tokens have errors with names that no page can know.
    expect(walletErrorText(refusal("0xe450d38c", "release"))).toBe(text);
  });

  it("has words for everything that a wallet does", () => {
    const cause = new Error("no");
    expect(walletErrorText(new UserRejectedRequestError(cause))).toBe("You declined the request. Nothing was sent.");
    expect(walletErrorText(new InsufficientFundsError())).toBe("This wallet doesn't have enough ETH for gas.");
    expect(walletErrorText(new SwitchChainError(cause))).toBe(
      "Your wallet couldn't switch the network. Switch it there, then come back.",
    );
    const chain = { id: 4663, name: "Robinhood Chain" } as ConstructorParameters<typeof ChainMismatchError>[0]["chain"];
    expect(walletErrorText(new ChainMismatchError({ chain, currentChainId: 1 }))).toBe(
      "Switch to Robinhood Chain to continue.",
    );
    expect(walletErrorText(new BaseError("It took too long."))).toBe("Something went wrong. It took too long.");
    expect(walletErrorText(cause)).toBe("Something went wrong.");
  });
});
