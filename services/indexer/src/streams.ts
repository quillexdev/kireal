import { type ChainConfig, type KirealContracts, LogReader } from "@kireal/chain";
import { sleep } from "@kireal/service-shared/shutdown";
import type { PublicClient } from "viem";
import { anchorStream } from "./anchors.ts";
import { blockTimes } from "./block-times.ts";
import { lockStream } from "./locks.ts";
import type { Stream } from "./stream.ts";
import { v4PoolStream } from "./v4-pools.ts";

/** Everything that the database takes from the chain. Its rows can always be made again from nothing. */
export function allStreams(
  config: ChainConfig,
  contracts: KirealContracts,
  client: PublicClient,
  urls: readonly string[],
): Stream[] {
  const times = blockTimes(client);
  // Each stream has its own reader, because the best range depends on how many events there are.
  const reader = () => new LogReader(urls, { sleep });
  return [
    v4PoolStream(config, reader()),
    lockStream(contracts.locks, config.poolManagerBlock, reader(), times),
    anchorStream(contracts.reports, config.poolManagerBlock, reader(), times),
  ];
}
