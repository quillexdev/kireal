# 11 · Deploy

Sintaks CLI di bawah sesuai dokumentasi saat ditulis. Cek `railway --help` dan `vercel --help` sebelum pemakaian pertama, dan selalu pakai flag non-interaktif (`--yes`, `--json`) supaya tidak ada perintah yang menunggu jawaban.

## 1. Urutan

```
repo → workbench → rehearsal (gladi penuh) → staging siap → production terbuka untuk laporan
→ [Run 1 selesai] → saldo testnet → autopilot testnet → 24 jam + gerbang → saldo mainnet → autopilot mainnet
```

**Production bisa dibuka di akhir Run 1.** Laporan hanya membaca chain, tidak butuh kontrak Kireal, dan tidak memegang dana. Begitu suite `reports-live` (`12` §4) lulus di mainnet, situs dibuka untuk umum dengan data sungguhan. Locks dan Anchor menyala sendiri setelah kontrak mainnet ada.

## 2. Railway

- Satu project `kireal`, tiga environment: `rehearsal`, `staging`, `production`.
- Setiap service memakai Dockerfile sendiri lewat variabel `RAILWAY_DOCKERFILE_PATH`, misalnya `services/api/Dockerfile`. Konteks build adalah akar repo.
- Deploy: `railway up --service <svc> --environment <env> --detach`, lalu pantau status sampai sukses atau gagal. Jangan memakai GitHub Actions.
- Variabel yang dibutuhkan saat build dideklarasikan dengan `ARG`. **Private key tidak pernah menjadi `ARG`.**

| Service | Environment | Healthcheck | Sumber daya | Catatan |
|---|---|---|---|---|
| `postgres` | semua | bawaan | 2 GB, volume 20 GB | |
| `api` | semua | `/readyz` | 1 vCPU / 1 GB | Domain publik. Pre-deploy: migrasi |
| `indexer` | semua | `/readyz` | 1 vCPU / 1 GB | |
| `reporter` | semua | `/readyz` | 2 vCPU / 2 GB, 1–4 replika | Biner mesin B dengan SHA-256 |
| `ops` | semua | `/readyz` | 4 vCPU / 8 GB | Foundry, Node, Playwright |
| `chain` | `rehearsal` | RPC | 2 vCPU / 4 GB, volume 5 GB | `anvil` di port publik, dan **proxy gangguan** di port privat 8546 (lihat di bawah) |
| `workbench` | `rehearsal` | `/healthz` | 8 vCPU / 16 GB, volume 30 GB | Tanpa rahasia |
| `rattle-forge` | `rehearsal` | n/a | Maksimum satu replika, volume 60 GB | Tanpa rahasia. **Berubah:** tanpa volume (D-23) |

**Berubah:** paket yang dipakai memberi paling banyak 8 GB memori per replika dan 5 GB per volume, jadi ukuran di atas diturunkan (D-23). Ukuran yang berlaku ada di `scripts/railway.mjs`.

**Proxy gangguan.** Program kecil di service `chain` yang meneruskan RPC ke `anvil`. Di `rehearsal`, `RPC_URLS_B` menunjuk ke sana. Suite `faults` mengaturnya lewat jaringan privat: matikan, lambatkan, atau ubah jawaban satu metode. Tanpa ini F2 dan F3 tidak bisa diuji.

**Batas biaya Run 1:** hentikan `workbench` dan `rattle-forge` ketika tidak dipakai lebih dari 1 jam. Catat pemakaian Railway di `FINAL.md`.

## 3. Workbench

Service yang selalu menyala selama Run 1, berisi Node, pnpm, Foundry, Rust, Slither, dan salinan repo di volume. **Tidak memegang kunci atau variabel rahasia.** **Berubah:** volumenya hanya 5 GB (D-23), jadi salinan repo ada di disk container dan hanya log yang ada di volume. Setelah deploy ulang, repo diambil dan dipasang lagi.

```
railway ssh --service workbench --environment rehearsal -- node /opt/run.mjs <commit> "<perintah>"
```

`run.mjs`:
1. Ambil commit dari GitHub, `checkout --force`, `pnpm install --frozen-lockfile`.
2. Jalankan perintah dengan batas waktu, alirkan keluaran, simpan log penuh di volume.
3. Cetak baris terakhir `EXIT:<kode>`. Pemanggil menilai dari baris ini.

Perintah yang lebih lama dari 10 menit dijalankan dengan `--detach`, mengembalikan ID pekerjaan, dan ditanyakan lewat `status <id>`. Dengan begitu putusnya SSH tidak membatalkan pekerjaan.

**Berubah:** `node scripts/system.mjs` menyalakan seluruh Kireal di workbench dari kode sebuah checkout, termasuk situs dan perintah `ops`, untuk menguji perubahan dari ujung ke ujung sebelum apa pun dideploy (D-85). Contoh: `node scripts/wb.mjs --dirty "node scripts/system.mjs 'ops acceptance reports:R1' 'ops acceptance web:W5'"`. Memori workbench yang terukur 8 GB, jadi paling banyak dua sistem berjalan bersamaan.

## 4. Perintah `ops`

`autopilot` · `preflight-rpc` · `estimate-funding` · `contracts-test` · `contracts-build` · `contracts-deploy` · `contracts-verify` · `infra-deploy` · `rehearsal-reset` · `acceptance <suite|all>` · `gate-mainnet` · `canary` · `open-site` · `status`

- Sekali jalan: `OPS_COMMAND`, kebijakan restart `NEVER`. `autopilot`: `ON_FAILURE`. **Berubah:** aturan mulai ulang ALWAYS, dan daftar perintahnya bertambah (D-64). Dari komputer agent, perintah dijalankan dengan `node scripts/ops.mjs <environment> <perintah>` (D-68). Perintah lain di `OPS_COMMAND` berjalan sekali untuk setiap deployment, lalu container-nya diam (D-97).
- **Berubah:** perintah tambahan untuk orang yang menjaga Kireal (D-98): `evidence`, `notice`, `correct`, `locks-pause`, `locks-resume`, `failure-snapshot`, dan `index-check`. `14` §2 menjelaskan kapan masing-masing dipakai.
- Kode akhir perintah: 0 lulus, 1 gagal, 64 nama tidak dikenal. Perintah yang membutuhkan node memeriksanya dulu, dan tidak melakukan apa pun bila tidak ada yang menjawab.
- Hasil ditulis ke tabel `ops_runs` dan log dalam bentuk JSON. **Berubah:** `check-contracts`, `preflight-rpc`, dan `try-reports` hanya membaca jaringan publik. Ketiganya bisa berjalan di mana saja, mencetak tabel, dan tidak dicatat.
- `contracts-build` berjalan di tahap build image dan menyimpan artefak, standard JSON input, serta bytecode ke dalam image. Yang dideploy ke testnet dan mainnet adalah artefak yang sama dengan yang diuji di `rehearsal`.
- `contracts-deploy` menolak berjalan bila: chain ID RPC tidak cocok, nonce Treasury bukan yang diharapkan, kode sudah ada di alamat tujuan, atau chain `4663` tanpa gerbang yang lulus untuk commit yang sama.
- `infra-deploy` menolak chain `4663`, dan melanjutkan dari nonce yang belum terpakai bila dimulai ulang.

## 5. Vercel

- Tiga project dari repo yang sama, *root directory* `apps/web`: `kireal-rehearsal`, `kireal-staging`, `kireal`.
- Deploy dari akar repo: `vercel deploy --prod --yes --project <nama>`. **Berubah:** dari salinan bersih sebuah commit (D-59). Deploy pertama sebuah project selalu menjadi deploy production.
- *Deployment Protection* dimatikan untuk domain production ketiga project agar publik dan suite uji bisa membuka.
- `kireal-rehearsal` dan `kireal-staging` memakai `noindex`.
- `siteOpen` dibaca saat berjalan dari `GET /v1/config`. Selama `false`, situs production hanya menampilkan `Kireal opens soon.` beserta Docs dan Security.
- Domain bawaan `*.vercel.app` cukup. Bila `CUSTOM_DOMAIN` ada, pasang dan tulis catatan DNS yang diperlukan di `FINAL.md`. **Berubah:** domain itu, misalnya `kireal.example`, menjadi alamat situs production di semua variabel. Karena itu setel ulang variabel `api`, `ops`, dan situs, lalu deploy ketiganya. API kemudian hanya menerima permintaan laporan dari alamat baru, jadi alihkan alamat `vercel.app` yang lama ke sana.

## 6. Alamat kontrak yang sudah diketahui

Ketiga kontrak dideploy sebagai **tiga transaksi pertama** dari dompet Treasury yang baru. Alamatnya bisa dihitung sebelum ada saldo:

```ts
KirealMath    = getContractAddress({ from: treasury, nonce: 0n })
KirealLocks   = getContractAddress({ from: treasury, nonce: 1n })
KirealReports = getContractAddress({ from: treasury, nonce: 2n })
```

Karena itu semua variabel alamat sudah benar sejak S12, dan **tidak ada deploy ulang setelah kontrak muncul**. Akibatnya:

- `ops` menolak mengirim transaksi lain dari Treasury sebelum ketiganya ada.
- Setiap deploy disimulasikan penuh dulu. Bila sebuah transaksi tetap gagal di chain, nonce-nya hangus dan autopilot berhenti dengan `needs_agent`. Perbaikannya: Treasury baru, alamat baru, deploy ulang variabel.
- Autopilot melanjutkan dari nonce yang belum terpakai bila dimulai ulang di tengah.

## 7. Variabel

**Bersama (Railway)**

| Nama | Rehearsal | Staging | Production |
|---|---|---|---|
| `APP_ENV` | `rehearsal` | `staging` | `production` |
| `CHAIN_ID` | `46630` | `46630` | `4663` |
| `APP_COMMIT` | commit tag | commit tag | commit tag |
| `DATABASE_URL` | masing-masing | masing-masing | masing-masing |
| `MATH_ADDRESS`, `LOCKS_ADDRESS`, `REPORTS_ADDRESS` | §6 | §6 | §6 |
| `UNISWAP_V3_FACTORY`, `UNISWAP_V3_QUOTER`, `UNISWAP_V4_POOL_MANAGER`, `UNISWAP_V4_STATE_VIEW`, `UNISWAP_V4_QUOTER` | infrastruktur uji | resmi atau infrastruktur uji | `10` §2 |
| `WETH_ADDRESS`, `USDG_ADDRESS` | uji | resmi atau uji | `10` §1 |
| `RPC_URLS_A`, `RPC_URLS_B` | `chain` | hasil S1 | hasil S1 |
| `RAILWAY_DEPLOYMENT_ID` | diisi Railway sendiri | diisi Railway sendiri | diisi Railway sendiri |
| `PUBLIC_API_URL`, `WEB_ORIGIN` | masing-masing | masing-masing | masing-masing |
| `EXPLORER_URL`, `EXPLORER_API_URL` | kosong | `10` §1 | `10` §1 |
| `INTERNAL_HMAC_SECRET` | acak | acak, sama dengan production | acak, sama dengan staging |
| `REPORTS_PER_DAY_MAX` | `100000` | `20000` | `20000` |
| `ALERT_WEBHOOK_URL` | kosong | opsional | opsional |

Alamat infrastruktur uji dihitung dari nonce dompet TestInfra, jadi juga diketahui di muka.

**Khusus**

| Service | Nama |
|---|---|
| `reporter` | `DATABASE_VOLUME_BYTES` (opsional, bawaan 5.000.000.000, juga untuk `api` dan `indexer`), `REPORT_CONCURRENCY` (opsional, bawaan 4: laporan yang dibuat bersamaan). Mesin kedua dibaca dari `engine/release.json` (D-51) |
| `ops` | `DEPLOYER_PRIVATE_KEY`, `TEST_INFRA_PRIVATE_KEY` dan `TEST_MNEMONIC` (bukan production), `CANARY_PRIVATE_KEY` (production), `OPS_COMMAND`, `WEB_URL`, `PEER_API_URL` (staging ↔ production), `PREVIEW_SECRET`, dan yang opsional: `DATABASE_VOLUME_BYTES`, `ALERT_WEBHOOK_URL`, `DATA_DIR` (bawaan `/data`), `BACKUP_DIR` (bawaan `/data/backups`). Di `rehearsal` juga `ANVIL_URL`, pintu privat rantai uji |

**Vercel:** `NEXT_PUBLIC_APP_ENV`, `NEXT_PUBLIC_CHAIN_ID`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_RPC_URL`, `NEXT_PUBLIC_EXPLORER_URL`, `NEXT_PUBLIC_MATH_ADDRESS`, `NEXT_PUBLIC_LOCKS_ADDRESS`, `NEXT_PUBLIC_REPORTS_ADDRESS`, `NEXT_PUBLIC_SITE_URL`, `NEXT_PUBLIC_REPO_URL`, `NEXT_PUBLIC_WC_PROJECT_ID` (opsional). Khusus server: `PREVIEW_SECRET`, sama dengan milik `ops`, untuk memeriksa cookie bertanda tangan yang membuka Locks bagi suite canary. Semuanya dipasang dengan `node scripts/vercel.mjs variables <environment>`. **Berubah:** `NEXT_PUBLIC_WC_PROJECT_ID` tidak dipakai (D-70).

Web membandingkan alamat kontraknya dengan `/v1/config`. Bila berbeda, semua transaksi dimatikan dan tampil: `This site's settings don't match its server. Don't send any funds.`

Setiap service memvalidasi variabelnya dengan Zod saat mulai dan berhenti dengan pesan yang menyebut nama variabel, bukan nilainya.

**Berubah:** sebelum setiap deployment, variabelnya dipasang dengan `node scripts/railway.mjs variables <environment> <service…> --from <folder>`. Folder itu salinan bersih dari commit yang akan dideploy, dan commit-nya menjadi `APP_COMMIT`. Untuk `staging` dan `production`, `--from` wajib. Setiap environment yang menjalankan autopilot membutuhkan `RPC_URLS_B`, karena `index-check` bertanya ke sana.

## 8. Kontrak

1. `Deploy.s.sol` membaca kunci dari environment, tidak pernah dari argumen.
2. Urutan tetap: `KirealMath`, `KirealLocks`, `KirealReports`. **Berubah:** sebelum mengirim apa pun, `contracts-deploy` membandingkan isi image dengan `contracts/code.json`, supaya setiap jaringan mendapat kode yang diuji (D-101).
3. Verifikasi: `forge verify-contract <address> src/KirealLocks.sol:KirealLocks --verifier blockscout --verifier-url <API verifikasi>`. Tidak ada argumen constructor. **Berubah:** sumbernya juga dikirim ke Sourcify. Bila explorer menolak program, `ops contracts-verify --standard-json` menulis tiga berkas ke `/data/sources` untuk formulirnya, dan `node scripts/ops.mjs <environment> --get sources <folder>` mengambilnya (D-108).
4. **Cek pasca-deploy** lewat RPC: alamat sama dengan perhitungan, bytecode sama dengan artefak, `VERSION() = 1`, konstanta sesuai `03` §3, dan `KirealMath` menjawab semua vektor fungsi tunggal dengan benar.
5. `deployments/<chainId>.json` ditulis ke database dan disajikan di `/v1/config`. Agent meng-commit berkasnya pada sesi berikutnya. **Berubah:** isinya dicetak `ops status` (D-99).

**Sesudah T2, jangan mengubah satu huruf pun di `contracts/src`, `contracts/foundry.toml`, atau versi OpenZeppelin, komentar pun tidak.** Kodenya memuat hash sumbernya sendiri (D-101), jadi kode yang sudah terpasang tidak lagi cocok dengan yang di repo, dan T3 serta M3 menolaknya.

Versi baru `KirealLocks` tidak memindahkan kunci lama. **Berubah:** `indexer`, database, API, dan situs mengenal tepat satu alamat. Versi kedua butuh pekerjaan di keempatnya lebih dulu (D-92).

## 9. Bentuk `/v1/launch`

```ts
type LaunchStep = { id: string; state: "pending" | "running" | "done" | "waiting" | "needs_agent"; tx: Hex | null; note: string | null; at: number | null };
type Launch = {
  commit: string;
  testnet: { state: "waiting_for_funds" | "running" | "watching" | "done" | "needs_agent";
             address: Address; requiredWei: string | null; balanceWei: string; steps: LaunchStep[] };
  gate: { passed: boolean; checkedAt: number | null; items: { id: string; label: string; passed: boolean; detail: string }[] };
  mainnet: { state: "locked" | "waiting_for_funds" | "running" | "done" | "needs_agent";
             address: Address | null; requiredWei: string | null; steps: LaunchStep[] };
};
```

`mainnet.address` dan `requiredWei` bernilai `null` sampai gerbang lulus. `testnet.requiredWei` bernilai `null` selama biayanya belum diketahui. `commit` adalah versi yang sedang berjalan, dan sejak T8 lulus: versi yang lulus itu. Kedua environment bertukar keadaan lewat `GET /v1/internal/launch` dengan header `X-Kireal-Signature` (HMAC-SHA256 atas metode, jalur, dan waktu, berlaku 60 detik).

## 10. Rollback

| Bagian | Cara |
|---|---|
| Web | Promote deployment Vercel sebelumnya |
| Service | Redeploy image Railway sebelumnya |
| Database | Migrasi selalu maju dan kompatibel satu versi ke belakang |
| Kontrak | Tidak bisa ditarik. Terbitkan versi baru, arahkan UI ke sana, kunci lama tetap ditampilkan dan bisa dicairkan. Untuk `KirealLocks`, D-92 lebih dulu |
