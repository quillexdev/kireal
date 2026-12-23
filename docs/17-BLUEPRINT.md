# 17 · Blueprint implementasi

Nama berkas, tanda tangan, dan ABI di sini mengikat, kecuali compiler menolaknya.

## 1. Konvensi

- ESM di semua paket. Nama paket: `@kireal/engine`, `@kireal/chain`, `@kireal/db`, `@kireal/cli`.
- Paket dikonsumsi sebagai source TypeScript. Service dibundel dengan **esbuild** menjadi satu berkas `dist/main.js` (`api` juga `dist/migrate.js`, yang dijalankan sebelum deployment baru, dan `reporter` juga `dist/engine-a.worker.js`, tempat mesin A berjalan). Pemeriksaan tipe terpisah dengan `tsc --noEmit`.
- Uji unit memakai Vitest di sebelah kodenya (`*.test.ts`), hanya dijalankan di `workbench`.
- Skrip akar: `typecheck`, `lint`, `test`, `build`, `check`. Tidak dijalankan di lokal.
- Galat domain memakai kelas `KirealError` dengan `code` dari satu daftar di `@kireal/engine/errors`.

## 2. Daftar berkas

```
/
  .gitattributes .gitignore .npmrc .nvmrc package.json pnpm-workspace.yaml pnpm-lock.yaml
  tsconfig.base.json biome.json README.md LICENSE NOTICE SECURITY.md
  AGENTS.md CLAUDE.md PROMPT.md PROGRESS.md KNOWN_LIMITS.md
packages/engine/src/
  index.ts  errors.ts  types.ts
  int.ts          mulDiv, mulDivUp, pemeriksaan batas
  ticks.ts        sqrtPriceAtTick, tickAtSqrtPrice, pencari batas langkah
  amounts.ts      amount0Delta, amount1Delta, nextSqrtPriceFromInput
  step.ts         swapStep
  sell.ts         satu pool
  route.ts        beberapa pool
  curve.ts        curveBuy, curveSell
  vesting.ts      vested
  snapshot.ts     tulis dan baca kireal-snapshot,1
  report.ts       hitung dan tulis kireal-result,1
  parse-result.ts baca kireal-result,1 untuk tampilan
  keccak.ts  abi.ts  format.ts
packages/chain/src/
  config.ts  clients.ts  multicall.ts  logs.ts  blocks.ts
  token.ts        metadata yang aman
  pools-v3.ts  pools-v4.ts  hooks.ts
  excluded.ts     baris x
  build.ts        snapshot di satu blok
  check.ts        pembanding quoter
  explorer.ts
packages/db/        src/schema.ts src/client.ts src/lock.ts migrations/*.sql
packages/cli/src/main.ts
services/_shared/src/    env.ts log.ts health.ts shutdown.ts heartbeat.ts
services/api/src/        main.ts app.ts routes/*.ts middleware/*.ts openapi.ts
services/indexer/src/    main.ts v4-pools.ts locks.ts anchors.ts jobs/*.ts
services/reporter/src/   main.ts pipeline.ts engine-b.ts store.ts
services/ops/src/        main.ts commands/*.ts autopilot/*.ts acceptance/**/*.ts
services/ops/scripts/    create-wallets.mjs
services/workbench/      Dockerfile run.mjs
services/rattle-forge/   Dockerfile forge.sh
services/chain/          Dockerfile fault-proxy.mjs
contracts/               docs/03, lib/forge-std, script/collect-artifacts.mjs, test/artifacts (hasil salinan, diabaikan git)
engine/rust engine/rattle engine/vectors
apps/web/
  app/(site)/…           rute docs/08 §2
  app/(site)/launch/page.tsx   bukan production
  components/ui components/report components/locks components/labs
  components/report/face-and-content.tsx
  lib/api.ts lib/wagmi.ts lib/site.ts lib/errors.ts lib/format.ts
  workers/engine.worker.ts
  content/docs/*.mdx
  proxy.ts               header dan CSP
```

Setelan situs yang tetap ada di `lib/site.ts`. Yang datang dari `/v1/config` dibaca dengan `useConfig` di `components/site/providers.tsx`. **Berubah:** setelan pnpm ada di `pnpm-workspace.yaml`, bukan `.npmrc` (D-21), dan `services/rattle-forge` hanya menghasilkan L0 di paket Railway ini (D-23).

## 3. Tanda tangan modul

```ts
// @kireal/engine
export function mulDiv(a: bigint, b: bigint, d: bigint): bigint;
export function mulDivUp(a: bigint, b: bigint, d: bigint): bigint;
export function sqrtPriceAtTick(tick: number): bigint;
export function tickAtSqrtPrice(sqrtPrice: bigint): number;
export function swapStep(price: bigint, target: bigint, liquidity: bigint, remaining: bigint, feePips: bigint): Step;
export function sell(pool: PoolState, amountIn: bigint): { used: bigint; out: bigint; state: PoolState };
export function route(pools: readonly PoolState[], amount: bigint): Route;
export function curveBuy(c: Curve, ethIn: bigint): CurveTrade;
export function curveSell(c: Curve & { x0: bigint }, tokensIn: bigint): CurveTrade;
export function vested(total: bigint, start: bigint, cliff: bigint, duration: bigint, t: bigint): bigint;
export function writeSnapshot(s: Snapshot): Uint8Array;                 // mengurutkan dan memvalidasi
export function parseSnapshot(bytes: Uint8Array): Snapshot;
export function computeReport(bytes: Uint8Array, onProgress?: (p: Progress) => void): { result: Uint8Array; hash: Hex };
export function parseResult(bytes: Uint8Array): ReportData;

// @kireal/chain
export function buildSnapshot(c: PublicClient, r: { token: Address; quote: QuoteAsset; block: bigint }): Promise<{ bytes: Uint8Array; meta: SnapshotMeta }>;
export function checkAgainstQuoter(c: PublicClient, snapshot: Snapshot, data: ReportData): Promise<CheckResult>;
export function readTokenSafely(c: PublicClient, token: Address, block: bigint): Promise<TokenInfo>;
export function hookChangesSwaps(hook: Address): boolean;               // bit docs/04 §2
```

**Berubah:** `sell` menerima batas harga opsional, dan `buildSnapshot` serta `checkAgainstQuoter` menerima hal-hal yang sudah dibaca pemanggilnya (D-58). `hookChangesSwaps` memeriksa empat bit izin, bukan tiga (D-40).

## 4. ABI

Sudah lolos `parseAbi` viem 2.58.15 (**Berubah:** yang dipakai 2.58.14, D-22). Suite `contracts` membandingkannya dengan artefak Foundry, dan selisih apa pun menggagalkan gerbang S3. `KirealLocks` juga bisa mengembalikan galat OpenZeppelin `ReentrancyGuardReentrantCall()` dan `SafeERC20FailedOperation(address token)`. **Berubah:** yang kedua ikut di `locksAbi`, karena situs menjelaskannya dengan kata-kata (D-100).

```ts
export const mathAbi = parseAbi([
  "function mulDiv(uint256 a, uint256 b, uint256 d) external pure returns (uint256)",
  "function mulDivUp(uint256 a, uint256 b, uint256 d) external pure returns (uint256)",
  "function sqrtPriceAtTick(int24 tick) external pure returns (uint160)",
  "function tickAtSqrtPrice(uint160 sqrtPrice) external pure returns (int24)",
  "function amount0Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256)",
  "function amount1Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256)",
  "function nextSqrtPriceFromInput(uint160 sqrtPrice, uint128 liquidity, uint256 amountIn, bool zeroForOne) external pure returns (uint160)",
  "function swapStep(uint160 sqrtPrice, uint160 target, uint128 liquidity, uint256 amountRemaining, uint24 feePips) external pure returns (uint160 next, uint256 amountIn, uint256 amountOut, uint256 fee)",
  "function curveBuy(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 ethIn) external pure returns (uint256 newX, uint256 newY, uint256 fee, uint256 tokensOut)",
  "function curveSell(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 x0, uint256 tokensIn) external pure returns (uint256 newX, uint256 newY, uint256 fee, uint256 ethOut)",
  "function vested(uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp) external pure returns (uint256)",
  "function VERSION() external view returns (uint256)",
  "error InvalidInput()",
  "error ExceedsCirculating()",
]);
```

```ts
export const locksAbi = parseAbi([
  "struct Lock { address token; uint64 start; address beneficiary; uint64 cliff; address creator; uint64 duration; bool transferable; uint256 total; uint256 released; }",
  "struct Schedule { address beneficiary; uint256 amount; uint64 start; uint64 cliff; uint64 duration; bool transferable; }",
  "function create(address token, Schedule[] schedules) external returns (uint256 firstLockId)",
  "function release(uint256 lockId) external returns (uint256 amount)",
  "function releaseMany(uint256[] lockIds) external returns (uint256 releasedCount)",
  "function transferBeneficiary(uint256 lockId, address to) external",
  "function acceptBeneficiary(uint256 lockId) external",
  "function getLock(uint256 lockId) external view returns (Lock)",
  "function vestedAt(uint256 lockId, uint64 timestamp) external view returns (uint256)",
  "function releasable(uint256 lockId) external view returns (uint256)",
  "function VERSION() external view returns (uint256)",
  "function MAX_BATCH() external view returns (uint256)",
  "function MIN_DURATION() external view returns (uint64)",
  "function MAX_DURATION() external view returns (uint64)",
  "function MAX_PAST_START() external view returns (uint64)",
  "function lockCount() external view returns (uint256)",
  "function lockedOf(address token) external view returns (uint256)",
  "function pendingBeneficiary(uint256 lockId) external view returns (address)",
  "event LockCreated(uint256 indexed lockId, address indexed token, address indexed beneficiary, address creator, uint256 total, uint64 start, uint64 cliff, uint64 duration, bool transferable)",
  "event LockReleased(uint256 indexed lockId, address indexed beneficiary, uint256 amount)",
  "event BeneficiaryTransferStarted(uint256 indexed lockId, address indexed from, address indexed to)",
  "event BeneficiaryTransferred(uint256 indexed lockId, address indexed from, address indexed to)",
  "error InvalidSchedule(uint256 index)",
  "error InvalidBatch()",
  "error UnsupportedToken()",
  "error UnknownLock()",
  "error NothingToRelease()",
  "error NotTransferable()",
  "error NotBeneficiary()",
  "error SafeERC20FailedOperation(address token)",
]);
```

```ts
export const reportsAbi = parseAbi([
  "function anchor(bytes32 reportHash, address token, uint64 l2Block) external",
  "function VERSION() external view returns (uint256)",
  "function firstAnchor(bytes32 reportHash) external view returns (address by, uint64 at)",
  "function hasAnchored(bytes32 reportHash, address by) external view returns (bool)",
  "event ReportAnchored(bytes32 indexed reportHash, address indexed token, address indexed by, uint64 l2Block, bool first)",
  "error InvalidReport()",
  "error AlreadyAnchored()",
]);
```

## 5. Jebakan yang sudah diketahui

**Umum**
- Komputer kerja mungkin Windows. Skrip lokal ditulis dalam Node (`.mjs`), bukan Bash. Skrip di container dipanggil dengan `sh skrip.sh` atau `bash skrip.sh`.
- `JSON.stringify` gagal pada `bigint`. Pakai serializer bersama, jangan menambal `BigInt.prototype`.
- `numeric` dari Postgres datang sebagai string. Ubah ke `bigint` di satu tempat, yaitu `packages/db`. Kecuali dua jumlah yang dihitung oleh database sendiri: `unlocksAhead` di `api` dan `compareTokens` di `lock-audit`.
- `@noble/hashes` v2 memakai jalur impor berakhiran `.js`. Yang dipakai adalah `keccak_256`, **bukan** `sha3_256`.
- Mengurutkan alamat dan ID: huruf kecil, perbandingan byte. Jangan `localeCompare`.

**Matematika**
- `Math.floor` untuk membagi tick negatif, bukan pemotongan ke nol. `-1 / 60` harus menjadi `-1`.
- Tick aman sebagai `number`. Harga, likuiditas, dan jumlah **selalu** `bigint`.
- Urutan token0/token1 ditentukan alamat. Pool v4 memakai alamat nol untuk ETH, jadi ETH selalu currency0. Pool v3 memakai WETH, jadi arahnya bisa berbeda dari pool v4 untuk token yang sama.
- `liquidityNet` bertanda `int128`. Baca dengan ABI yang benar.
- `@uniswap/v3-sdk` membawa salinan `jsbi` sendiri. Dua salinan yang berbeda membuat konversi gagal. Di uji, pakai salinan milik SDK.
- Bandingkan total "masuk + fee" dengan SDK v3, bukan masing-masing, karena v4 membaginya berbeda.

**Railway**
- Dengarkan di `::` pada `PORT`. Jaringan privat antar-service memakai IPv6 di sebagian project.
- *Advisory lock* harus memakai koneksi khusus, bukan dari pool.
- Berkas di container hilang saat deploy ulang. Yang harus bertahan ditaruh di database atau volume.
- Kode keluar `railway ssh` tidak dijelaskan di dokumentasinya. Pakai baris `EXIT:<kode>`.
- Service `ops` yang selesai tidak boleh dianggap *crash*. Setel kebijakan restart sesuai `11` §4. **Berubah:** `ops` selalu menyala, dengan aturan ALWAYS (D-64).

**Next.js 16**
- `middleware.ts` menjadi `proxy.ts`. `params` dan `searchParams` berupa Promise.
- CSP dengan nonce mewajibkan halaman dirender dinamis. Yang di-cache adalah datanya. **Berubah:** paling lama 5 detik, dan bukan lewat penyimpanan data Next.js (D-80).
- Web Worker: `new Worker(new URL("../workers/engine.worker.ts", import.meta.url), { type: "module" })`. CSP butuh `worker-src 'self' blob:`.
- wagmi hanya dimuat di rute yang butuh dompet, lewat `next/dynamic`. **Berubah:** lewat `ui/later.tsx` (D-69).

**viem dan chain**
- Kunci **semua** panggilan laporan ke `blockNumber` yang sama. Satu panggilan `latest` saja merusak laporan.
- `multicall` viem memecah permintaan otomatis. Setel ukurannya sendiri dan pastikan `blockNumber` ikut.
- `QuoterV2` dan `V4Quoter` bukan `view`. Panggil lewat `simulateContract` atau `eth_call`.
- `V4Quoter` menolak bila jumlah tidak terserap seluruhnya, sedangkan `QuoterV2` menjawab dengan hasil sebagian. Karena itu chain check selalu menanyakan jumlah yang **terjual**.
- `symbol()` dan `name()` token lama bisa bertipe `bytes32`.
- `simulateContract` sebelum setiap transaksi pengguna. Terjemahkan revert dengan ABI, bukan mencocokkan teks.

**Foundry**
- Kontrak Kireal hanya mengimpor `@uniswap/v4-core/src/libraries/{FullMath,TickMath,SqrtPriceMath,SwapMath}.sol`. Berkas itu saling mengimpor secara relatif dan tidak butuh `solmate` atau `lib/` lain.
- `PoolManager` dikunci ke 0.8.26 dan v3 ke 0.7.6. **Jangan pernah mengompilasinya.** Pasang bytecode resmi (`03` §8).
- Foundry sering gagal mengikuti symlink pnpm. Setel `nodeLinker: hoisted` di `pnpm-workspace.yaml` (D-21).
- `vm.readFile` butuh `fs_permissions` dari `03` §7.
- Pasang versi Foundry yang dikunci, dan cocokkan SHA-256-nya.

**anvil (`rehearsal`)**
- Jangan fork RPC publik, karena state lama ditolak. Mulai dari chain kosong dengan `--host :: --port $PORT --chain-id 46630 --block-time 1 --state /data/state.json --allow-origin "*"`. Pastikan state 300 blok terakhir bisa dibaca, karena laporan dan quoter membaca blok yang sudah lewat. **Berubah:** `$PORT` milik pintu publik yang membatasi metode, dan `anvil` sendiri hanya mendengarkan di port privat (D-33). Akun berisi ETH di chain itu juga bukan milik `anvil` yang kata-katanya diketahui semua orang (D-106). Kata-katanya sendiri ada di argumen `anvil`, jadi hanya proses di container yang sama yang bisa melihatnya.
- Multicall3: baca kode dari testnet dengan `eth_getCode`, pasang dengan `anvil_setCode` di alamat yang sama.
- WETH: pakai kontrak uji sendiri, karena WETH asli berada di belakang proxy.

## 6. Dockerfile acuan (service Node)

```dockerfile
FROM node:24-slim AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages packages
COPY services services
RUN pnpm install --frozen-lockfile
RUN pnpm --filter @kireal/api run build

FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /repo/services/api/dist ./dist
USER node
CMD ["node", "--enable-source-maps", "dist/main.js"]
```

`pg` dan `pg-boss` ikut dibundel. Modul opsional `pg-native` ditandai `external`. Image reporter menambah tahap yang mengunduh biner mesin B dan memeriksa SHA-256. **Berubah:** Dockerfile yang berlaku ada di setiap service. Semuanya memasang pnpm lewat `npm` dan hanya menyalin paket yang dipakainya.

Bila `corepack` tidak ada di image Node yang dipakai, pasang pnpm versi terkunci lewat `npm i -g pnpm@<versi>`.

## 7. Matriks fitur ke kode dan uji

| Fitur | Kontrak | Backend | Web | Uji |
|---|---|---|---|---|
| F1 Exit report | n/a | reporter | `/t/[address]` | R1–R17, W3, W4, `reports-live` |
| F2 Permanent report | n/a | `GET /v1/reports/…` | `/r/[hash]`, worker | W5, W6, F4 |
| F3 Chain check | n/a | `check.ts` | `CheckTag` | R1–R9, `reports-live` |
| F4 Anchor | `KirealReports` | `anchors.ts` | Tombol Anchor | L8, W9 |
| F5 Locks | `KirealLocks` | `locks.ts` | `/locks` | L1–L6, W7, W8 |
| F6 Unlock pressure | `vestedAt` | `GET /v1/tokens/…` | Bagian Unlocks | L7 |
| F7 Curve lab | `curveBuy`, `curveSell` | n/a | `/lab/curve` | Sifat C1–C3, W10 |
| F8 Vesting lab | `vested` | n/a | `/lab/vesting` | Sifat V1 dan V2, W7, W10 |
| F9 Math explorer | `KirealMath` | `verdict.json` | `/lab/math` | `MathParity`, W10 |
| F10 Developer | ABI | OpenAPI | `/docs`, CLI | `api` |
| F11 History | n/a | `history` | Grafik | W3 |
| F12 Status | n/a | `/v1/status` | `/status` | A5, `status.db.test.ts`, W1 |

"Sifat" berarti sifat mesin di `04` §7 dan §8. Suite `content` dan `reports-live` juga punya kasus bernama C1–C11 dan V1–V5, yang berbeda (D-66).

S11 menuntut setiap baris punya bukti lulus.
