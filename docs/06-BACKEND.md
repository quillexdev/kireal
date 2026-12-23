# 06 · Backend

## 1. Umum

- Node.js, TypeScript, satu Dockerfile multi-stage per service, pengguna non-root, `NODE_ENV=production`.
- Setiap service menyajikan `GET /healthz` (proses hidup) dan `GET /readyz` (database, RPC, dan pekerjaan pertama siap). Railway memakai `/readyz` sebagai healthcheck. **Berubah:** setelah pernah siap, `/readyz` tetap 200 (D-54), dan `ops` juga siap selagi semua node mati (D-97).
- Log JSON lewat `pino` dengan `service`, `env`, `requestId`, `token`, `reportHash`. Header otorisasi dan URL RPC berisi API key disensor.
- `SIGTERM`: berhenti mengambil pekerjaan, selesaikan yang berjalan (maks 25 detik), tutup koneksi.
- `indexer` memegang `pg_advisory_lock` di koneksi khusus. Bila dua instance menyala saat deploy, yang kedua menunggu.
- **`awaiting_contracts`** (di kode: `contractsReady: false`, dan aliran `waiting` di log `indexer`): bila alamat kontrak Kireal belum punya kode, service tetap `ready`. Laporan berjalan normal, hanya fitur Locks dan Anchor yang menunggu. Diperiksa ulang setiap 60 detik. **Berubah:** `api` dan `reporter` memeriksanya setiap 15 detik, supaya halaman yang terbuka lebih cepat tahu.
- Migrasi hanya dijalankan `api` lewat *pre-deploy command*. Service lain menunggu versi skema yang diharapkan sampai 5 menit, lalu berhenti dengan pesan jelas.

## 2. Skema (Postgres)

```sql
create table chain_cursors (
  stream text primary key,                 -- 'v4-pools', 'locks', 'reports'
  next_block bigint not null, updated_at timestamptz not null default now()
);

create table tokens (
  address text primary key, symbol text, name text, decimals integer,
  created_block bigint, first_seen timestamptz not null default now(),
  status text not null default 'ok'        -- ok | not_erc20 | bad_decimals
);

create table v4_pools (
  id text primary key,                     -- 32-byte pool id
  currency0 text not null, currency1 text not null,
  fee integer not null, tick_spacing integer not null, hooks text not null,
  swap_hook boolean not null,              -- any of the three bits in docs/04 §2
  block_number bigint not null
);
create index on v4_pools (currency0); create index on v4_pools (currency1);

create table reports (
  hash text primary key,                   -- keccak256 of the result file
  token text not null, quote text not null,
  block_number bigint not null, block_time bigint not null,
  snapshot_hash text not null,
  snapshot_gzip bytea not null, result_gzip bytea not null, raw_bytes integer not null,
  sellable numeric(78,0) not null, face numeric(78,0) not null,
  exit_full numeric(78,0) not null,        -- best at 10000 bps
  exit_full_known boolean not null,        -- false when no route could be priced for the full supply
  chain_check text not null,               -- match | differs | partial | unavailable
  checks jsonb not null, meta jsonb not null,   -- skipped pools, sources, engine versions, timings
  created_at timestamptz not null default now()
);
create index on reports (token, quote, block_number desc);
create index on reports (created_at desc);

create table report_failures (
  id bigserial primary key, token text not null, quote text not null,
  code text not null, detail jsonb not null, at timestamptz not null default now()
);

create table locks (
  id bigint primary key,
  token text not null, creator text not null, beneficiary text not null, pending_beneficiary text,
  total numeric(78,0) not null, released numeric(78,0) not null default 0,
  start_at bigint not null, cliff_at bigint not null, duration bigint not null,
  transferable boolean not null,
  created_tx text not null, created_block bigint not null, created_at timestamptz not null
);
create index on locks (token); create index on locks (beneficiary); create index on locks (creator);

create table lock_events (
  tx_hash text not null, log_index integer not null, lock_id bigint not null references locks,
  kind text not null, account text, amount numeric(78,0),
  block_number bigint not null, block_time timestamptz not null,
  primary key (tx_hash, log_index)
);

create table anchors (
  tx_hash text not null, log_index integer not null,
  report_hash text not null, token text not null, by_address text not null,
  l2_block numeric(20) not null,        -- dari pemanggil, jadi bisa sebesar apa pun dalam 64 bit (D-102)
  first boolean not null, block_time timestamptz not null,
  primary key (tx_hash, log_index)
);
create index on anchors (report_hash);

create table contract_artifacts (
  name text not null, commit text not null,
  standard_json jsonb not null, abi jsonb not null, bytecode text not null,
  primary key (name, commit)
);
create table settings (key text primary key, value jsonb not null, updated_at timestamptz not null default now());
-- keys: site_open, locks_open, new_locks_paused, notice, hidden_locks
create table launch_steps (
  id text primary key, state text not null, attempt integer not null default 0,
  detail jsonb not null default '{}', started_at timestamptz, finished_at timestamptz
);
create table ops_runs (
  id bigserial primary key, command text not null, commit text not null,
  passed boolean, summary jsonb not null default '{}',
  started_at timestamptz not null default now(), finished_at timestamptz
);
create table heartbeats (
  service text primary key, version text not null, detail jsonb not null, at timestamptz not null
);
```

Baris `reports` tidak pernah diubah atau dihapus. **Berubah:** kecuali dua keterangan di luar berkasnya: hasil chain check boleh membaik (D-95), dan `correction` boleh diisi (D-89). Migrasi yang mengubah format memakai versi berkas baru (`kireal-result,2`), dan versi lama tetap bisa dihitung ulang.

**Berubah:** kolom dan tabel tambahan ada di D-32, D-44, D-52, dan D-89. Skema yang berlaku ada di `packages/db/migrations`.

## 3. Indexer

1. **Pool v4:** semua event `Initialize` di `PoolManager` sejak blok deploy-nya, disimpan bila salah satu sisinya ETH, WETH, atau USDG.
2. **Locks dan Reports:** event ketiga kontrak Kireal.
3. Rentang blok **menyesuaikan diri**: mulai 10.000, kalikan dua bila ringan, bagi dua bila RPC menolak. Batas antar-penyedia berkisar 100 sampai 100.000 blok, sebagian membatasi ukuran jawaban.
4. Log dan kursor ditulis dalam satu transaksi. Baris di atas blok aman ditandai dan dibaca ulang bila hash blok berubah. **Berubah:** semuanya dibaca ulang di setiap putaran (D-32), bagian demi bagian, dan diganti mulai dari blok pertama yang isinya berubah. Node yang menghilangkan event dari blok yang masih sama tidak dipercaya, kunci yang nomornya terlewat dibaca ulang, dan indexer berhenti sebelum volume database penuh (D-110). Kursor baru melewati sebuah rentang bila node yang menjawab juga punya blok terakhirnya (D-102).
5. Sebelum riwayat pool v4 selesai dibaca, laporan tetap berjalan dengan pool v3, dan menyebutkan: `Still indexing Uniswap v4 pools ({percent}%). Some pools may be missing.`

### 3.4 Curve launchpad

Token yang belum punya pool Uniswap mungkin masih diperdagangkan di curve launchpad-nya. Pembaca curve hanya boleh dipasang bila **semua** ini terpenuhi pada langkah S5:

- Sumber kontraknya terverifikasi di explorer, dan keadaan curve bisa dibaca lewat fungsi publik.
- Rumus `04` §7, atau fungsi kuotasi kontrak itu sendiri, cocok dengan 200 transaksi beli dan jual nyata yang diambil acak, tanpa selisih.

Bila tidak terpenuhi, **jangan memasangnya**. Halaman token menampilkan `This token isn't in a Uniswap pool yet, so there's nothing to measure.` Keputusan dan buktinya ditulis di laporan S5.

**Berubah:** pembaca curve tidak dipasang (D-37), dan teksnya ada di D-38 dan D-47.

## 4. Reporter

Antrean `pg-boss`, kunci unik `(token, quote)`, maksimal 4 pekerjaan bersamaan per replika.

```mermaid
stateDiagram-v2
  [*] --> reading: ambil blok terbaru B dari RPC A
  reading --> verifying: snapshot A lengkap
  verifying --> computing: snapshot B sama
  verifying --> reading: berbeda, ulangi sekali di blok baru
  computing --> checking: mesin A dan B identik
  computing --> failed: ENGINES_DISAGREE
  checking --> stored: bandingkan dengan quoter
  reading --> failed: galat RPC, terlalu besar, tidak ada pool
```

**Langkah**

1. Validasi token: ada kode, `decimals()` ≤ 36, `totalSupply()` > 0. Simbol dan nama dibersihkan dari karakter kontrol dan pengubah arah, dipotong 32 karakter.
2. Pilih blok `B` = blok terbaru RPC A. Tunggu sampai RPC B melihat blok itu (maks 5 detik), lalu cocokkan **hash blok** dari keduanya. Berbeda berarti salah satu di cabang lain: ulangi dengan blok baru. **Berubah:** RPC A sudah dibaca selama RPC B ditunggu (D-90). Satu sumber bisa terdiri dari beberapa node, jadi hash blok yang dibaca bersama datanya juga dicocokkan, dan sekali lagi sebelum sebuah laporan ditandai `differs`. Bila node yang menjawab ternyata punya blok lain di ketinggian itu, laporan dimulai lagi sekali, lalu gagal dengan `SOURCES_DISAGREE`.
3. Baca semua data `04` §2 di blok `B`, digabung lewat Multicall3 (maks 500 panggilan per permintaan).
4. Untuk pool ber-hook, panggil `V4Quoter.quoteExactInputSingle` di blok `B` untuk delapan ukuran.
   **Berubah:** setiap kuotasi harus terbukti terbayar oleh penjualan percobaan (D-40, D-42).
5. Ulangi langkah 3–4 di RPC B. Bandingkan byte snapshot. Bila RPC B tidak tersedia, lanjut dengan `sources: 1` dan tampilkan keterangannya.
   **Berubah:** batas waktu dan jumlah permintaan ada di D-49 dan D-50.
6. Jalankan mesin A (TypeScript) dan mesin B (proses anak, batas 10 detik dan 512 MiB). Byte harus identik. **Berubah:** batasnya 20 detik untuk masing-masing mesin (D-94).
7. **Chain check:** untuk setiap baris `l`, tanyakan jumlah yang **terjual** (bukan yang diminta) ke `QuoterV2` (v3) atau `V4Quoter` (v4) di blok `B`.
   - Semua sama → `match`.
   - Ada yang berbeda → `differs`. Laporan **tetap disimpan** dengan tanda jelas, dan alarm menyala.
   - Sebagian tidak bisa ditanya, misalnya simulasi melewati ribuan tick dan kehabisan gas `eth_call` → `partial`.
   - State blok `B` sudah hilang → `unavailable`.
   - Semua pool ber-hook → `quoted` (D-44).
8. Simpan `reports` dalam satu transaksi dengan `on conflict (hash) do nothing`, karena dua permintaan pada blok yang sama menghasilkan hash yang sama. **Berubah:** hasil chain check yang lebih lengkap menggantikan yang lama (D-95).

**ENGINES_DISAGREE:** tidak ada laporan yang terbit. Snapshot disimpan di `report_failures`, alarm **kritis**, dan permintaan lain tetap berjalan.

**Batas quoter:** `exactAmount` v4 bertipe `uint128`. Jumlah yang lebih besar dianggap tidak bisa diperiksa. **Berubah:** batas sebenarnya 2^127 − 1 (D-46).

## 5. Job lain

| Job | Service | Jadwal | Isi |
|---|---|---|---|
| `verify-source` | `ops` | Setelah deploy, ulangi 10× | Verifikasi ketiga kontrak di Blockscout. **Berubah:** langkah T5 dan M3 autopilot yang melakukannya, di explorer dan di Sourcify (D-108). T5 mencoba sepuluh kali dalam 24 jam, lalu sekali sehari. M3 mencoba sepuluh kali, lalu dihitung gagal |
| `lock-audit` | `ops` | 1 jam | Bandingkan `locks` dengan `getLock`, dan `lockedOf` dengan saldo token |
| `index-check` | `ops` | Harian | Bandingkan pool v4 di database dengan event dari sumber B, mulai dari akhir run sebelumnya. Satu run paling lama 10 menit dan 1.000 permintaan. Bila belum sampai ujung, dilanjutkan sejam kemudian (D-103). Setiap run juga membandingkan pencatat pertama setiap laporan dengan `KirealReports` (D-111) |
| `recompute-audit` | `ops` | Harian | 20 laporan lama acak: unduh lewat API publik, hitung ulang, cocokkan hash |
| `backup` | `ops` | Harian | `pg_dump` terkompresi ke volume, simpan 7. Versi klien sama dengan server |
| `restore-test` | `ops` | Harian | Pulihkan backup terbaru ke database kosong di server yang sama, bandingkan isinya, lalu hapus (D-104) |
| `prune` | `indexer` | Harian | Hapus `report_failures` > 30 hari dan `ops_runs` > 90 hari |
| `fee-tiers` | `indexer` | Harian | Cari tingkat fee Uniswap v3 yang belum dikenal Kireal (D-53) |

**Berubah:** job yang gagal diulang 10 menit kemudian, `restore-test` sejam kemudian. Yang tidak lulus terlalu lama menyalakan `JOB_OVERDUE`: `lock-audit` setelah 6 jam, yang lain setelah 2 hari (D-104). Arti kegagalan `lock-audit` ada di D-67.

Tidak ada job yang membuat laporan sendiri. Riwayat hanya berisi laporan yang benar-benar diminta orang. **Berubah:** suite `reports-live` dan canary juga meminta laporan di production, sebelum dan sesudah situs dibuka (D-56). Laporan itu dibuat dengan cara yang sama dan ikut dihitung di statistik.

## 6. Ketahanan

- Semua pekerjaan idempoten. Kunci: `hash` untuk laporan, `(tx_hash, log_index)` untuk event.
- Batas waktu di setiap panggilan RPC (8 detik), dengan percobaan ulang ke URL cadangan **pada blok yang sama**.
- Galat satu token tidak memengaruhi token lain.
- Jam yang dipakai untuk vesting adalah `timestamp` blok, bukan jam server.
- Token jahat bisa mengembalikan nilai sangat besar, gagal, atau menghabiskan gas. Panggilan langsung ke token diberi batas gas 5 juta. Panggilan ke quoter memakai batas tertinggi yang diizinkan RPC. Semua jawaban divalidasi panjang dan tipenya.
