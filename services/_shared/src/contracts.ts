import type { KirealContracts } from "@kireal/chain";
import type { PublicClient } from "viem";
import type { Log } from "./log.ts";
import { sleep } from "./shutdown.ts";

/**
 * The addresses of Kireal's contracts are known before the contracts exist. Until all three have code, only locks and
 * anchors wait. Once they're there they can't disappear, so the check then stops.
 */
export class ContractWatch {
  ready = false;

  constructor(
    private readonly client: PublicClient,
    private readonly contracts: KirealContracts,
    private readonly log: Log,
  ) {}

  async check(): Promise<boolean> {
    if (this.ready) return true;
    const codes = await Promise.all(
      Object.values(this.contracts).map((address) => this.client.getCode({ address: address })),
    );
    this.ready = codes.every((code) => code !== undefined && code !== "0x");
    if (this.ready) this.log.info("Kireal's contracts are on the chain");
    return this.ready;
  }

  async watch(signal: AbortSignal, everyMs = 60_000): Promise<void> {
    while (!signal.aborted) {
      const ready = await this.check().catch((err) => {
        this.log.warn({ err }, "couldn't look for the contracts");
        return false;
      });
      if (ready) return;
      await sleep(everyMs, signal);
    }
  }
}
