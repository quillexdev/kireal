# 02 · Arsitektur

## 1. Gambaran

```mermaid
flowchart LR
  subgraph Chain["Robinhood Chain"]
    U3[Uniswap v3 pools]
    U4[Uniswap v4 PoolManager]
    Q[Uniswap quoters]
    M[KirealMath]
    L[KirealLocks]
    R[KirealReports]
  end
  subgraph Railway
    I[indexer]
    RP[reporter<br/>engine A + engine B]
    API[api]
    DB[(Postgres)]
    O[ops]
  end
  subgraph Vercel
    W[web app<br/>engine A in a worker]
  end
  U4 & L & R --> I --> DB
  U3 & U4 -- RPC A and RPC B --> RP
  Q -- chain check --> RP
  RP --> DB --> API --> W
  W -- lock, release, anchor --> L & R
  W -- recompute, compare --> M
  O -- deploys --> M & L & R
```

## 2. Prinsip

1. **Hasil harus sama persis dengan Uniswap**, bukan mendekati. Selisih satu satuan adalah bug.
2. **Dua mesin.** TypeScript dan Rattle/Rust menghitung snapshot yang sama. Laporan terbit hanya bila byte-nya identik.
3. **Dua sumber.** Snapshot dibaca dari dua RPC di blok yang sama dan hash-nya dibandingkan.
4. **Satu pembanding luar.** Quoter Uniswap menilai keduanya.
5. **Laporan tidak pernah diubah.** Identitasnya adalah hash isinya.
6. **Tidak ada kunci panas.** Setelah deploy dan canary, tidak ada service yang menandatangani transaksi. Semua transaksi berasal dari dompet pengguna.
7. **Gagal berarti tidak terbit.** Tidak ada angka perkiraan sebagai pengganti.

## 3. Service

| Service | Tipe | Replika | Publik | Memegang kunci |
|---|---|---|---|---|
| `postgres` | Database | 1 | Tidak | Tidak |
| `api` | Web | 1. **Berubah:** bukan 1–3, karena batas laju dihitung di memori satu proses (D-88) | Ya | Tidak |
| `indexer` | Worker | 1 | Tidak | Tidak |
| `reporter` | Worker, antrean | 1–4 | Tidak | Tidak |
| `ops` | Autopilot, atau sekali jalan | 1 | Tidak | `DEPLOYER_PRIVATE_KEY`, `CANARY_PRIVATE_KEY` di production, dompet uji di luar production. **Berubah:** selalu menyala (D-34, D-64) |
| `chain` | `anvil`, hanya `rehearsal` | 1 | Ya. **Berubah:** hanya lewat pintu yang membatasi metodenya (D-33) | Tidak |
| `workbench` | Terminal jarak jauh agent, hanya `rehearsal` | 0–1 | Tidak | Tidak |
| `rattle-forge` | Pembuat mesin Rattle, hanya `rehearsal` | 0–1 | Tidak | Tidak |
| `web` | Vercel | n/a | Ya | Tidak |

**Tiga lingkungan** (`AGENTS.md` §5): `rehearsal` membuktikan seluruh sistem dengan chain privat dan Uniswap asli yang dipasang di sana, `staging` memakai testnet, `production` memakai mainnet. Kode dan image-nya sama.

**Keadaan `awaiting_contracts`.** Sebelum kontrak Kireal ada, laporan sudah bisa berjalan penuh, karena hanya membaca Uniswap. Hanya Locks, Anchor, dan pembanding `KirealMath` yang menunggu. Begitu kode muncul di alamat yang sudah dihitung (`11` §6), fitur itu menyala tanpa deploy ulang. Di kode, keadaan ini bernama `contractsReady: false` di `/v1/config`, dan aliran `waiting` di log `indexer`. **Berubah:** di production, Locks dan Anchor juga menunggu `locks_open`, yang dipasang setelah canary (D-36).

## 4. Struktur repo

Daftar berkas lengkap dan tanda tangan modul ada di `17`.

```
kireal/
  AGENTS.md  CLAUDE.md  README.md  LICENSE  NOTICE  SECURITY.md  .gitignore  .gitattributes
  docs/  reports/  deployments/
  contracts/      src/  script/  test/
  packages/
    engine/       # formulas, snapshot, result. Runs in browser and Node
    chain/        # clients, Uniswap readers, snapshot builder, chain check
    db/           # Drizzle schema and SQL migrations
    cli/          # kireal report | recompute | check | math
  services/
    api/  indexer/  reporter/  ops/            # each with a Dockerfile
    chain/  workbench/  rattle-forge/          # rehearsal only
  engine/
    rust/  rattle/  vectors/
  apps/web/       # Next.js
```

**`packages/cli`:**

- `kireal report <token> --quote ETH --rpc <url>`: buat snapshot langsung dari chain, hitung, cetak hasil.
- `kireal recompute <snapshot file | report hash>`: hitung ulang dan cetak `reportHash`.
- `kireal check <report hash> --rpc <url>`: bandingkan dengan quoter, butuh RPC yang menyimpan state lama.
- `kireal math <fungsi> <argumen…>`.

`packages/engine` tidak boleh mengimpor API Node, jaringan, atau jam.

## 5. Versi acuan

Dicek di npm pada 22 Desember 2026. Kunci persis. Bila dua paket tidak cocok, ikuti `15` §6.

| Paket | Versi | Catatan |
|---|---|---|
| Node.js | 24 LTS atau 22 LTS | Sama di semua image |
| pnpm | 12.30.1 | Lewat `packageManager` |
| esbuild | 0.28.2 | Bundel service |
| typescript | 7.1.2 | Bila alat lain belum mendukung v7, pakai 5.9.3 (minimum untuk wagmi 3) |
| next / react | 16.5.3 / 19.3.1 | App Router |
| viem | 2.58.15 | **Berubah:** 2.58.14 (D-22). Punya definisi `robinhood` dan `robinhoodTestnet`, tetapi Kireal memakai definisinya sendiri (D-91) |
| wagmi | 3.7.12 | **Jangan pakai RainbowKit 2.2.11**, karena meminta wagmi 2. **Berubah:** WalletConnect tidak dipasang (D-70) |
| @tanstack/react-query | 5.108.9 | **Berubah:** hanya dimuat bersama wagmi (D-69) |
| tailwindcss | 4.3.5 | |
| hono | 5.0.5 | API. **Berubah:** 5.0.3 (D-22) |
| drizzle-orm / pg | 0.45.4 / 8.23.1 | |
| pg-boss | 12.43.0 | Antrean laporan |
| zod / pino | 4.6.7 / 10.4.0 | |
| @noble/hashes | 2.5.1 | `keccak_256` dari `@noble/hashes/sha3.js` |
| @uniswap/v4-core | 1.0.2 | Pustaka MIT untuk `KirealMath` |
| @uniswap/v3-sdk | 3.31.12 | Pembanding di uji. **Tidak ikut** ke bundel web atau service |
| @openzeppelin/contracts | 5.6.1 | |
| @playwright/test | 1.66.1 | Hanya di `ops` |
| @biomejs/biome | 2.6.11 | Lint dan format. Tidak bergantung pada versi TypeScript, jadi ESLint tidak dipakai |
| vitest | 5.1.2 | Uji unit di `workbench` |
| @hono/zod-openapi / @hono/node-server | 1.6.5 / 2.1.13 | **Berubah:** zod-openapi 1.6.4 (D-22) |
| @next/mdx / @tailwindcss/postcss | 16.5.3 / 4.3.5 | |
| qrcode | 1.5.4 | QR di `/launch` |
| @axe-core/playwright / lighthouse | 4.14.1 / 13.9.1 | Hanya di `ops` |
| @uniswap/v3-core, v3-periphery, v4-periphery | 1.0.1, 1.4.4, 1.0.3 | **Hanya artefaknya**, untuk jaringan uji |
| forge-std | tag rilis terbaru saat S1 | Salin ke `contracts/lib/forge-std` dan commit. Jangan pakai submodule atau paket npm |
| Solidity | 0.8.30 | |
| Rattle | commit `3237c1496bb7566637d2bacf51c67d8c984d4e56` | Satu-satunya commit saat spesifikasi ditulis |

Grafik dibuat sendiri dengan SVG. Tidak perlu pustaka grafik.

## 6. Alur satu laporan

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as API
  participant R as Reporter
  participant C as Chain
  U->>A: POST /v1/tokens/{address}/reports
  A->>R: job, or a report younger than 30 s
  R->>C: read pools at block B from RPC A
  R->>C: read the same block from RPC B
  R->>R: compare snapshots, run both engines
  R->>C: ask Uniswap's quoters at block B
  R->>A: store report under its hash
  A-->>U: report hash
  U->>A: snapshot file
  U->>U: Recompute in a worker, compare hashes
```

## 7. Batas kapasitas v1

| Batas | Nilai | Bila terlewati |
|---|---|---|
| Pool per laporan | 8 persis + 8 ber-hook | Ambil yang terdalam, sebutkan jumlah yang dilewati |
| Tick per pool | 20.000 | `TOO_MANY_TICKS`, pool dilewati dan disebutkan |
| Permintaan RPC per laporan | 400, digabung lewat Multicall3 | Laporan gagal dengan alasan. **Berubah:** untuk kedua sumber bersama-sama (D-49) |
| Waktu per laporan | 30 detik | Coba sekali lagi di blok baru, lalu gagal dengan alasan |
| Laporan per token | Satu tiap 30 detik per aset lawan | Kembalikan yang terbaru. **Berubah:** lebih lama untuk laporan besar (D-55) |
| Laporan per hari | `REPORTS_PER_DAY_MAX`, bawaan 20.000 | `REPORTS_BUSY`, laporan lama tetap bisa dibuka |
| Kunci per transaksi | 100 | Dibagi beberapa transaksi |
