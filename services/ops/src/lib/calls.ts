import type { Address } from "@kireal/engine";
import {
  type Abi,
  BaseError,
  type ContractFunctionArgs,
  type ContractFunctionName,
  ContractFunctionRevertedError,
  type EncodeFunctionDataParameters,
  encodeFunctionData,
  type PublicClient,
  type SimulateContractParameters,
  type TransactionReceipt,
} from "viem";
import { send } from "./send.ts";
import type { Wallet } from "./wallets.ts";

type Writing = "nonpayable" | "payable";
export interface ContractCall<A extends Abi, N extends ContractFunctionName<A, Writing>> {
  readonly address: Address;
  readonly abi: A;
  readonly functionName: N;
  readonly args: ContractFunctionArgs<A, Writing, N>;
  readonly value?: bigint;
  /** Skips the estimate, for a call that only becomes possible in the block that it lands in. */
  readonly gas?: bigint;
}

/** Calls a function in a transaction and waits until it is in a block. */
export function write<const A extends Abi, N extends ContractFunctionName<A, Writing>>(
  client: PublicClient,
  wallet: Wallet,
  { address, abi, functionName, args, value, gas }: ContractCall<A, N>,
): Promise<TransactionReceipt> {
  const data = encodeFunctionData({ abi, functionName, args } as unknown as EncodeFunctionDataParameters);
  return send(client, wallet, {
    to: address,
    data,
    ...(value === undefined ? {} : { value }),
    ...(gas === undefined ? {} : { gas }),
  });
}

/** The name of the error with which the contract would refuse this call, or null if it would accept it. */
export async function refusalOf<const A extends Abi, N extends ContractFunctionName<A, Writing>>(
  client: PublicClient,
  from: Wallet,
  { address, abi, functionName, args, value }: ContractCall<A, N>,
): Promise<string | null> {
  try {
    await client.simulateContract({
      account: from.account,
      address,
      abi,
      functionName,
      args,
      ...(value === undefined ? {} : { value }),
    } as unknown as SimulateContractParameters);
    return null;
  } catch (error) {
    const cause = error instanceof BaseError ? error.walk((e) => e instanceof ContractFunctionRevertedError) : null;
    // Anything else is about the network and says nothing about the contract.
    if (!(cause instanceof ContractFunctionRevertedError)) throw error;
    return cause.data?.errorName ?? cause.reason ?? "reverted";
  }
}
