export interface Random {
  int(low: number, high: number): number;
  bits(count: number): bigint;
  unit(): number;
  chance(probability: number): boolean;
  pick<T>(list: readonly T[]): T;
  sized(maxBits: number, minBits?: number): bigint;
  below(limit: bigint): bigint;
  hex(bytes: number): `0x${string}`;
}
export function random(seed: number): Random;
export function randomSnapshot(seed: number, options?: { extreme?: boolean }): string;
export function brokenSnapshot(seed: number): string;
