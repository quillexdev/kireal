# 07 · API

## 1. Aturan umum

- Basis: `${PUBLIC_API_URL}/v1`. JSON UTF-8. Hono + Zod, skema OpenAPI 3.1 dihasilkan dari Zod dan disajikan di `/v1/openapi.json`.
- Jumlah: string desimal dalam satuan terkecil. Waktu: detik Unix. Alamat: huruf kecil.
- CORS: semua `GET` terbuka. `POST` hanya dari `WEB_ORIGIN` dan klien tanpa `Origin` (CLI).
- Batas laju per IP: 120/menit untuk `GET`, 6/menit untuk membuat laporan. Respons 429 menyertakan `Retry-After`. **Berubah:** 6/menit hanya menghitung permintaan yang butuh pekerjaan baru, dan setiap pengunjung boleh mencari 20 alamat baru per menit (D-56).
- Paginasi: `?limit=` (bawaan 25, maks 100) dan `?cursor=`. Respons: `{ "items": [...], "nextCursor": "…" | null }`.
- Laporan, snapshot, dan hasil: `Cache-Control: public, max-age=31536000, immutable`. Daftar: 10 detik. **Berubah:** hanya kedua berkas sebuah laporan yang tidak pernah berubah. JSON laporan disimpan 10 detik, karena memuat catatan anchor (D-55). Riwayat sebuah token selalu ditanyakan lagi (`no-cache`): halaman menampilkannya di bawah laporan yang mungkin baru saja diminta, dan riwayat itu harus berakhir dengan laporan yang sama.

```json
{ "error": { "code": "REPORT_NOT_FOUND", "message": "This report doesn't exist.", "requestId": "…" } }
```

## 2. Endpoint

| Endpoint | Isi |
|---|---|
| `GET /v1/config` | Chain, alamat kontrak Kireal dan Uniswap, `contractsReady`, `locksOpen`, `siteOpen`, aset lawan, ukuran, versi, commit |
| `GET /v1/stats` | Jumlah laporan, token, kunci aktif. Dari database |
| `GET /v1/search?q=` | Token menurut alamat, simbol, atau nama. Sumber: tabel `tokens`, lalu `GET /api/v2/search?q=` di Blockscout dengan batas waktu 2 detik. Explorer mati berarti hanya hasil lokal |
| `GET /v1/tokens/:address` | Metadata, laporan terbaru per aset lawan, kunci, pencairan 90 hari |
| `POST /v1/tokens/:address/reports` | Isi `{ "quote": "ETH" \| "USDG" }`. Menjawab `200 { hash }` bila ada laporan < 30 detik, selain itu `202 { jobId }` |
| `GET /v1/jobs/:id` | `queued \| reading \| computing \| checking \| done \| failed`, dengan `hash` atau galat |
| `GET /v1/tokens/:address/history?quote=` | Titik `{ hash, blockTime, face, exitFull }` |
| `GET /v1/reports?token=&quote=` | Daftar terbaru |
| `GET /v1/reports/:hash` | Laporan terurai, pemeriksaan, catatan anchor |
| `GET /v1/reports/:hash/snapshot` | Berkas `kireal-snapshot,1`, `text/plain`, gzip |
| `GET /v1/reports/:hash/result` | Berkas `kireal-result,1` |
| `GET /v1/locks?token=&beneficiary=&creator=` | Daftar kunci |
| `GET /v1/locks/:id` | Detail, sudah cair, belum cair, riwayat |
| `GET /v1/status` | Kondisi sistem dan `verdict.json` |
| `GET /v1/launch` | Hanya `rehearsal` dan `staging`: autopilot, pendanaan, gerbang. Production: 404 |
| `GET /v1/internal/launch` | Antar-environment, dengan HMAC. Tanpa tanda tangan: 404 |
| `GET /v1/openapi.json` | Skema |

Satu-satunya tulisan adalah permintaan laporan. Tidak ada sesi, akun, atau tanda tangan pengguna.

## 3. Bentuk utama

```ts
type Report = {
  hash: Hex; snapshotHash: Hex;
  token: { address: Address; symbol: string | null; name: string | null; decimals: number };
  quote: { asset: "ETH" | "USDG"; decimals: number };
  blockNumber: string; blockTime: number;
  supply: string; sellable: string; face: string;
  excluded: { address: Address; reason: "burn" | "pool" | "lock"; amount: string }[];
  pools: { index: number; kind: "v3" | "v4"; id: Hex; feePips: number; spotPrice: string }[];
  hookedPools: { index: number; id: Hex; hook: Address }[];
  sizes: {
    bps: number; amount: string; faceValue: string;
    engine: { sold: string; out: string; legs: { pool: number; sold: string; out: string }[] };
    quotes: { pool: number; out: string }[];
    best: { source: "engine" | "hook" | "none"; pool: number | null; out: string };
    check: "match" | "differs" | "unavailable";
  }[];
  chainCheck: "match" | "differs" | "partial" | "unavailable";
  sources: 1 | 2;
  skippedPools: { id: Hex; reason: "TOO_MANY_TICKS" | "BEYOND_LIMIT" | "NO_LIQUIDITY" }[];
  engines: { a: string; b: string; level: "rust" | "rattle-safe" | "rattle-proved" };
  anchors: { by: Address; at: number; tx: Hex; first: boolean }[];
};
```

`spotPrice` adalah string desimal hasil pembagian bilangan bulat dengan 18 angka di belakang koma, hanya untuk tampilan.

**Berubah:** nilai dan kolom tambahan ada di D-43, D-44, D-55, D-57, dan D-89. Bentuk yang berlaku ada di `/v1/openapi.json`.

```ts
type Status = {
  overall: "operational" | "delayed" | "down";
  chainId: number; latestBlock: string;
  services: { name: "api" | "indexer" | "reporter"; state: "ok" | "delayed" | "down"; lastSeen: number; version: string }[];
  v4IndexPercent: number;
  engine: Verdict;                          // docs/05 §7
  last24h: { reports: number; medianSeconds: number | null; checksMatched: number; checksRun: number; failed: number };
  recompute: { matched: number; run: number };
};
```

`delayed`: detak > 3 menit atau indexer tertinggal > 120 detik. `down`: > 15 menit. **Berubah:** indexer juga tertinggal bila salah satu bagian indeksnya (`v4-pools`, dan setelah kontrak Kireal ada juga `locks` dan `reports`) berhenti maju atau belum pernah dibaca. Umur blok terakhirnya dihitung dari jam, jadi node yang tertinggal dari chain juga terlihat. `api` juga `delayed` selama node-nya sendiri tidak menjawab, dan `indexer` selama node itu tidak bisa memberi blok terakhir indeksnya (D-114).

`Launch` memakai bentuk yang dijelaskan di `11` §9.

## 4. Header keamanan

`Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Content-Security-Policy: default-src 'none'`. Batas badan permintaan 4 KB.

## 5. Kode galat

`BAD_REQUEST`, `NOT_FOUND`, `TOKEN_NOT_FOUND`, `NOT_ERC20`, `BAD_DECIMALS`, `BAD_SUPPLY` (D-60), `NO_POOLS`, `NOTHING_SELLABLE`, `TOO_MANY_TICKS`, `TOO_MANY_CALLS`, `ENGINES_DISAGREE`, `SOURCES_DISAGREE`, `REPORT_TIMEOUT`, `REPORTS_BUSY`, `REPORT_NOT_FOUND`, `LOCK_NOT_FOUND`, `JOB_NOT_FOUND`, `RATE_LIMITED`, `UPSTREAM_UNAVAILABLE`, `INTERNAL`.
