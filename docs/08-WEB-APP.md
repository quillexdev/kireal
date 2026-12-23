# 08 · Aplikasi web

Next.js App Router di `apps/web`. Semua teks Inggris di bawah adalah **teks final**. Pakai apa adanya.

## 1. Prinsip

1. Jawaban dulu, rincian kemudian. Satu kalimat dan satu gambar harus cukup untuk memahami laporan.
2. Semua halaman baca bisa dipakai tanpa dompet.
3. Angka selalu disertai aset, blok, dan waktu.
4. Setiap laporan bisa dihitung ulang dari halaman yang sama.
5. Menampilkan angka, bukan penilaian. Tidak ada warna "bagus" atau "buruk" pada exit ratio.
6. Tidak ada angka karangan. Bagian tanpa data tidak dirender atau memakai *empty state*.

## 2. Peta halaman

Semua rute dirender dinamis karena CSP memakai nonce. Yang di-cache adalah data, bukan HTML.

| Rute | Nama |
|---|---|
| `/` | Home |
| `/t/[address]` | Token |
| `/r/[hash]` | Report permanen |
| `/locks`, `/locks/new`, `/locks/[id]` | Locks |
| `/lab/curve`, `/lab/vesting`, `/lab/math` | Labs |
| `/verify` | Verify |
| `/docs/[[...slug]]` | Docs |
| `/security`, `/status`, `/terms`, `/privacy` | Informasi |
| `/launch` | Hanya `rehearsal` dan `staging`. Production 404 |

Navigasi atas: **Locks · Labs · Docs**, kolom cari token (di halaman kunci petunjuknya `Find a token`, D-81), dan tombol dompet (hanya di halaman yang membutuhkannya). Kaki halaman: Security, Status, Verify, API, GitHub, Terms, Privacy, alamat kontrak.

**Sebelum kontrak Kireal ada (`contractsReady = false`), atau sebelum canary mainnet lulus (`locksOpen = false`):** laporan, Labs, Verify, dan Docs bekerja penuh. `/locks` menampilkan `Locks aren't live on this network yet.` Tombol *Anchor* dan kolom hasil on-chain di Math explorer tidak dirender. Halaman menyesuaikan diri dalam 60 detik setelah kontrak ada, tanpa muat ulang.

**Bila Uniswap tidak ada di jaringan itu:** `Uniswap isn't on this network yet, so there are no pools to read.`

## 3. Home

- Judul: `See what a token can actually be sold for.`
- Penjelas: `Market cap assumes everyone sells at the last price. Kireal works out what the pools would really pay.`
- Kolom besar: `Paste a token address or search by symbol`. Tombol: `Read the pools`.
- **Gambar utama:** *Face and Content* (`09` §6) dari laporan terbaru yang lolos chain check. Di bawahnya: `{SYMBOL} at block {n}, {time}` dengan tautan ke laporannya. Bila belum ada laporan, tampilkan gambar cara kerja tanpa angka.
- **How it's worked out** (urutan nyata):
  1. `Read every pool at one block` / `Kireal finds the token's Uniswap v3 and v4 pools and copies their state from two separate sources.`
  2. `Set aside what can't be sold` / `Burned tokens, tokens already in the pools, and locked tokens that haven't vested don't count.`
  3. `Sell it, step by step` / `Two engines run the same integer math as Uniswap's contracts, down to the last unit.`
  4. `Check it against the chain` / `Uniswap's own quoter prices the same sale at the same block.`
- **Recent reports:** tabel sepuluh terbaru. Kosong: tidak dirender.

## 4. Halaman token `/t/[address]`

Server merender laporan terakhir yang tersimpan, bila ada. Setelah itu browser meminta laporan baru, atau memakai yang < 30 detik. Permintaan hanya datang dari browser, supaya perayap mesin pencari tidak membuat laporan.

**Memuat:** `Reading pools at block {n}` → `Computing` → `Checking with Uniswap`. Laporan lama, bila ada, tetap tampil dengan `Updating. Showing block {n} from {time ago}.`

**Susunan:**

1. **Kepala:** simbol, nama, alamat (salin, explorer), tab `ETH` dan `USDG` bila keduanya ada.
2. **Jawaban:** `If all {sellable} {SYMBOL} that can be sold went to the pools now, sellers would get {exit} {quote}.` Baris kedua: `That's {ratio} of its {face} {quote} face value.`
   - Bila sebagian tidak terserap: `The pools run dry after {sold} {SYMBOL}. The rest couldn't be sold at any price.` **Berubah:** bila masih ada pool yang tidak bisa dihitung Kireal, kalimatnya `The pools that Kireal can compute run dry after {sold} {SYMBOL}. Others might take some of the rest.`
   - Bila hanya pool ber-hook dan ukuran penuh ditolak: `The largest sale the pool would quote is {pct} of what can be sold, for {out} {quote}.` Persennya memang dari `sellable`, bukan dari suplai.
3. **Face and Content**, dengan penggeser ukuran jual (delapan titik). Kolom `Your amount` untuk jumlah sendiri, dihitung di browser dari snapshot yang sama: `Selling {amount} would get {out} {quote}, {impact} below the current price.` Hanya memakai pool yang dihitung mesin. Bila token hanya punya pool ber-hook: `Custom amounts aren't available, because this token's pools can only be priced by Uniswap's quoter.`
4. **Exit curve:** grafik ukuran jual terhadap hasil, dengan garis face value sebagai pembanding.
5. **Pools:** jenis, fee, harga, bagian yang diserap di ukuran terpilih, status chain check per baris. Pool ber-hook dipisah: `These pools use a hook that can change a swap. Their numbers come from Uniswap's quoter, not from Kireal's engine.` **Berubah:** `These pools use a hook that can change or refuse a swap. Their numbers come from Uniswap's quoter, not from Kireal's engine, and only count if a trial sale at the same block is paid in full.` (D-40)
6. **What isn't counted:** tabel baris `x` dengan alasan: `Burned`, `In the pools`, `Locked until {date}`.
7. **Unlocks in the next 90 days:** tanggal, jumlah, dan `If sold into today's pools: {out} {quote}`. Kosong: `No Kireal locks release this token in the next 90 days.`
8. **History:** grafik exit ratio dari laporan yang ada, minimal tiga titik. Kurang dari itu tidak dirender.
9. **About this report:** blok, waktu, sumber (`Read from two sources` atau `Read from one source`), mesin, chain check, `reportHash`. Tombol `Recompute`, `Anchor on chain`, `Copy link`, `Download snapshot`.
10. **Limits:** `Kireal reads pools, not the token's own rules. A token can still tax, limit or block transfers. New buyers, other exchanges and gas aren't included.`

**Chain check:**

| Nilai | Teks |
|---|---|
| `match` | `Matches Uniswap's quoter` |
| `partial` | `Matches where the quoter could answer ({n} of {m})` |
| `differs` | `Differs from Uniswap's quoter. Treat this report with care while we look into it.` |
| `unavailable` | `Couldn't be checked. Uniswap's quoter gave no answer.` Alasannya bisa banyak: gas quoter habis, jumlah yang terlalu besar (D-46), atau node yang diam |
| `quoted` (D-44) | `Priced by Uniswap's quoter, and a trial sale was paid the same` |

## 5. Report permanen `/r/[hash]`

Isi sama dengan halaman token, tetapi beku: tanpa pembaruan, tanpa kunci terbaru. Di atas: `This is a snapshot from block {n}, {date}.` dengan `See the latest`. Anchor yang ada: `First anchored {date} by {address}`.

**Recompute** berjalan di Web Worker dengan `packages/engine`:

| Langkah | Teks |
|---|---|
| 1 | `Downloading the snapshot ({size})` |
| 2 | `Running {pools} pools at 8 sizes` |
| 3 | `Comparing hashes` |

- Cocok: `Match` / `Your browser computed the same report, byte for byte.`
- Tidak cocok: `No match` / `Your browser got a different result. Don't rely on this report, and tell us about it.` + tautan issue.
- `Check the inputs too` membuka `/verify?report={hash}`, yang membaca ulang blok itu dari RPC pilihan pengguna. Bila state sudah hilang: `This node doesn't keep blocks this old. Paste the address of an archive node to check the inputs.`

Gambar OG: kalimat jawaban, gambar Face and Content, token, blok. Dibuat dari data laporan.

## 6. Locks

**`/locks`:** kolom cari token atau alamat, tabel kunci terbaru. `Your locks` bila dompet terhubung, dibagi `You receive` dan `You created`. Kosong: `No locks yet.` / `Lock tokens on a schedule that nobody can change, including you.` / `Create a lock`.

**`/locks/new`:**
1. **Token** — alamat, saldo dompet, peringatan: `Rebasing tokens aren't supported. If the issuer can freeze addresses, take tokens back or limit how much may move at once, it can do that to locked tokens too. Then releases can fail.`
2. **Schedules** — tabel yang bisa diketik, ditempel, atau diunggah sebagai CSV: `beneficiary, amount, start, cliff, end, transferable`. Bisa diisi dari Vesting lab. Galat per baris: `Line {n}: {reason}`. Lebih dari 100 baris: `This takes {n} transactions.`
3. **Review** — grafik pencairan, jumlah total, dan kotak centang wajib: `I understand that nobody can cancel, change or speed up these locks.`
4. `Approve {amount} {SYMBOL}` lalu `Create {n} locks`. Persetujuan hanya sebesar yang dibutuhkan, tidak pernah tanpa batas.

Setelah selesai: daftar tautan kunci dan `Copy all links`.

**Ditambah: kunci baru dijeda** (`ops locks-pause`, `14` §4). Pengunjung yang belum mengisi apa pun hanya melihat `New locks are paused on this site.` / `We're looking into a problem. Existing locks work as before, and whatever has vested can be released.` / `See existing locks`. Yang sudah mengisi sesuatu melihat kalimat yang sama sebagai pemberitahuan di atas formulir, ditambah `What you've filled in stays here.`; tombolnya mati dengan alasannya, dan formulir hidup lagi sendiri setelah jeda selesai. Pengaturan ditanyakan lagi sebelum setiap persetujuan, selama menunggu persetujuan, dan sebelum setiap transaksi. Tanpa jawaban dalam 8 detik tidak ada yang dikirim. API menyimpan pengaturan selama 5 detik, jadi jeda berlaku untuk permintaan baru ke dompet setelah sekitar 5 detik. Halaman kunci yang ada, daftar kunci, dan pencairan tidak melihat pengaturan ini.

**`/locks/[id]`:** token, penerima, pembuat, grafik jadwal dengan titik "now", `Vested`, `Released`, `Still locked`, tanggal cliff dan akhir. Tombol `Release {amount}` untuk siapa saja: `Anyone can send this. The tokens go to {beneficiary}.` Beneficiary melihat `Transfer to another address` bila diizinkan. Riwayat dengan tautan transaksi.

**Ditambah: token yang hilang.** Saat dibuka dan setelah setiap transaksi sendiri, halaman menanyakan `lockedOf(token)` dan `balanceOf(KirealLocks)` di blok yang sama. Bila saldo lebih kecil, muncul `Some locked tokens are gone.` atau `The locked tokens are gone.` dengan kedua jumlahnya. Itu berlaku untuk semua kunci token itu bersama-sama, jadi bisa muncul juga di halaman kunci yang sudah cair seluruhnya. Bila isinya kurang dari yang bisa dicairkan kunci ini, halaman tidak lagi bilang bahwa itu bisa dicairkan. Tanpa jawaban dari jaringan tidak ada pemberitahuan dan tidak ada galat.

## 7. Labs

Semua kolom **kosong** saat dibuka, dengan contoh format sebagai *placeholder*. Isian tersimpan di URL supaya bisa dibagikan. Hasil dihitung di browser seketika.

**Curve lab** — masukan: ETH virtual awal, token virtual awal, token yang dijual di curve, fee. Keluaran: harga awal dan akhir, ETH yang terkumpul bila curve habis, grafik harga, tabel pembelian dan penjualan yang bisa ditambah satu per satu, serta `If everyone sold back: {out} ETH, {pct} of what buyers put in. The rest is fees.` Kosong: `Enter the starting reserves to draw the curve.`

**Vesting lab** — baris jadwal per penerima atau kelompok. Keluaran: grafik pasokan cair bertumpuk, tabel per bulan, ekspor CSV, `Turn this into locks`. Kosong: `Add a schedule to see when tokens unlock.`

**Math explorer** — satu bagian per fungsi `KirealMath`: rumus dalam kalimat, masukan, hasil browser, hasil kontrak, dan `Same` atau `Different`. Status bukti dari `verdict.json`: `Proved` atau `Tested`. **Ditambah:** setiap fungsi menyebut setidaknya satu sifat dari `verdict.json`, dan sebuah uji memintanya. Selama kontrak atau kunci belum dibuka, halaman hanya menampilkan hasil browser, tanpa kolom kontrak.

## 8. Verify

Menerima tautan laporan, hash, atau berkas snapshot. Untuk berkas: hitung, tampilkan `reportHash`, lalu cari di Kireal dan di chain: `Kireal has published this report.` / `No published report has this hash.` / `Anchored {date} by {address}.`

## 9. Docs

*Overview*, *What exit value means*, *How a sale is computed*, *What isn't counted*, *Hooked pools*, *Locks*, *Launch curves*, *Recompute a report yourself*, *Command line*, *API*, *Contracts and addresses*, *FAQ*.

*How a sale is computed* memakai vektor S2 (`04` §11) berlabel `Worked example`.

FAQ mencakup: kenapa berbeda dari market cap di situs lain; kenapa hasil kecil bisa di atas face value; kenapa token tidak ditemukan; apa yang terjadi pada kunci bila Kireal berhenti (`Locks don't depend on Kireal. Anyone can release them from the block explorer.`).

## 10. Security

Isi wajib, semuanya fakta:
1. `Who controls the contracts` — `Nobody. They have no owner, no pause and no upgrade.`
2. `What the locks contract can do` — tabel `03` §2 dalam bahasa Inggris.
3. `How a report is checked` — dua sumber, dua mesin, quoter, tabel properti dari `verdict.json`.
4. `What we rely on` — RPC, sequencer, kontrak Uniswap, kontrak token itu sendiri, dan kode kontrak kunci.
5. `What a report can't tell you` — isi *Limits* dengan penjelasan.
6. `Contracts` — alamat, tautan sumber terverifikasi, repo.
7. `Report a vulnerability` — GitHub private vulnerability reporting.

Jangan menulis kata audit di halaman ini, baik mengklaim maupun menyangkal.

## 11. Galat

| Kode | Teks |
|---|---|
| `NOT_ERC20`, `TOKEN_NOT_FOUND` | `There's no token at this address.` |
| `BAD_DECIMALS` | `This token reports an unusual number of decimals, so we can't read it.` |
| `NO_POOLS` | `This token isn't in a Uniswap pool yet, so there's nothing to measure.` **Berubah:** D-38 dan D-47 |
| `NOTHING_SELLABLE` | `Every token is burned, locked or already in the pools.` |
| `TOO_MANY_TICKS` | `This token's pools are too large to read in one go.` |
| `TOO_MANY_CALLS` (teks sendiri, karena kunci bisa jadi sebabnya) | `This token has too many pools or locks to read in one go.` |
| `ENGINES_DISAGREE` | `Our two engines didn't agree, so we didn't publish a report. We've been notified.` |
| `SOURCES_DISAGREE` | `Our two data sources didn't match. Try again in a moment.` |
| `REPORT_TIMEOUT`, `UPSTREAM_UNAVAILABLE` | `The network is slow to answer. Try again in a moment.` |
| `RATE_LIMITED` | `Too many requests. Try again in {seconds} seconds.` |
| `REPORTS_BUSY` | `Kireal has reached today's report limit. Earlier reports still work.` |
| Dompet: ditolak | `You declined the request. Nothing was sent.` |
| Dompet: jaringan salah | `Switch to Robinhood Chain to continue.` + `Switch network` |
| Saldo gas kurang | `You need about {amount} ETH for gas.` |
| `InvalidSchedule` | `Line {n}: check the amount and dates.` |
| `UnsupportedToken` | `This token can't be locked safely. It may take a fee on transfers, or its locked balance has shrunk.` Kontrak memakai satu galat untuk keduanya (D-100) |
| `SafeERC20FailedOperation` (ditambah, D-100) | `The token's own contract didn't move the tokens. Nothing was sent.` |
| `NothingToRelease` | `Nothing has vested since the last release.` |
| `NotTransferable` | `This lock can't be moved to another address.` |
| `AlreadyAnchored` | `You've already anchored this report.` |
| Tidak ditemukan | `We couldn't find that page.` |
| `BAD_SUPPLY` (ditambah, D-60) | `This token reports an unusual supply, so we can't read it.` |
| `REPORT_NOT_FOUND`, `LOCK_NOT_FOUND` (ditambah) | `This report doesn't exist.`, `This lock doesn't exist.` |
| `JOB_NOT_FOUND` (ditambah) | `This request has expired. Ask for the report again.` |
| `BAD_REQUEST`, `NOT_FOUND` (ditambah, hanya di jawaban API) | `That request isn't valid.`, `There's nothing at this address.` |
| Lainnya | `Something went wrong. Reference: {requestId}` |

## 12. Dompet

wagmi 3, konektor `injected` dengan EIP-6963. **Berubah:** WalletConnect tidak dipasang (D-70). Tanpa dompet: `No wallet found.` / `Install a wallet extension, or open this page in your wallet's browser.` Setiap transaksi: simulasi → `Confirm in your wallet` → `Sending` → `Confirmed`. wagmi hanya dimuat di rute yang membutuhkannya.

## 13. Kualitas

| Aspek | Target |
|---|---|
| Lighthouse ponsel, halaman publik | Performance ≥ 90, Accessibility 100, Best Practices ≥ 95, SEO ≥ 95 |
| LCP / INP / CLS | ≤ 2,5 dtk / ≤ 200 ms / ≤ 0,1 |
| JS awal halaman publik | ≤ 160 KB gzip |
| Hitung ulang laporan di ponsel kelas menengah | ≤ 3 detik |
| Lebar layar | 360–1920 px tanpa gulir samping |
| Peramban | Dua versi terakhir Chrome, Safari, Firefox, Edge. Cara mengujinya: D-84 |

SEO: metadata per halaman, `sitemap.xml`, `robots.txt`. `/r/[hash]` memakai kanonik ke dirinya sendiri. Situs `rehearsal` dan `staging` memakai `noindex`.

CSP ketat dengan nonce lewat `proxy.ts`, `worker-src 'self' blob:`, `connect-src` hanya API dan RPC. Satu pengecualian: hanya rute `/verify` menambahkan `https:`, karena pengguna boleh memilih node sendiri. Rute itu tidak memuat kode dompet. `frame-ancestors 'none'`. Tidak ada pelacak pihak ketiga. Nama dan simbol token selalu dirender sebagai teks.

## 14. Launch (`/launch`)

Halaman untuk pemilik. Tidak ada di navigasi. Isinya dari `GET /v1/launch`.

1. **Langkah berikutnya**, satu kalimat besar:
   - Menunggu saldo testnet: `Send {amount} testnet ETH to deploy the contracts.` Alamat, salin, QR, saldo, tautan faucet.
   - **Ditambah:** selama biayanya belum diketahui (`requiredWei: null`), di kedua jaringan: `Asking the network what the deployment costs.` Halaman tidak pernah meminta 0 ETH.
   - Berjalan: `Deploying and testing. Nothing to do.`
   - Pengamatan: `Watching the test network. {hours} hours left.`
   - Gerbang gagal: `{n} checks didn't pass.` dengan daftarnya.
   - Gerbang lulus: `Ready for mainnet. Sending {amount} ETH to this address starts the mainnet deployment.` Beserta alamat dan `This uses real funds.`
   - `needs_agent`: teks di `15` §5.
   - Selesai: `Kireal's contracts are live.`
2. **Langkah** T1–T8 dan M1–M5 dengan status, waktu, transaksi.
3. **Gerbang mainnet** (`12` §7) dengan hasil tiap butir.

Halaman ini tidak punya tombol yang mengubah apa pun.

## 15. Dokumen hukum

`/terms` dan `/privacy` ditulis lengkap dalam bahasa Inggris sederhana, tanpa tanda isian.

- **Terms:** apa yang dilakukan Kireal; laporan adalah informasi, bukan saran untuk membeli atau menjual; kunci tidak bisa dibatalkan dan Kireal tidak bisa membantu mengembalikannya; risiko kode kontrak, jaringan, dan token; larangan pemakaian yang melanggar hukum; layanan bisa berubah atau berhenti; kontak lewat GitHub. Jangan mengarang badan hukum, alamat kantor, atau yurisdiksi.
- **Privacy:** token yang dicari dan alamat IP tercatat di log server selama masa simpan penyedia hosting; transaksi di chain bersifat publik; tidak ada akun, pelacak, atau penjualan data; penyedia yang dipakai (Vercel, Railway, RPC).

Tulis di `KNOWN_LIMITS.md` bahwa kedua dokumen perlu dibaca ahli hukum sebelum promosi luas.
