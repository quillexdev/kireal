# 12 · Pengujian

Tidak ada pengujian lokal dan tidak ada CI. Semua berjalan di Railway terhadap sistem yang sudah ter-deploy.

## 1. Lapis

| Lapis | Tempat | Kapan | Isi |
|---|---|---|---|
| Cepat | `workbench` | Setiap modul | Tipe, lint, unit, `forge test`, kesamaan mesin |
| **Gladi penuh** | `rehearsal` | S9–S11 | Semua suite, dengan Uniswap asli yang dipasang di chain privat |
| **Mainnet baca saja** | `production` | S12 | Laporan token sungguhan dicocokkan dengan quoter |
| Chain asli | `staging`, lalu `production` | Autopilot | Kontrak dan transaksi |

| Suite | `rehearsal` | `staging` | `production` |
|---|:-:|:-:|:-:|
| `contracts`, `engine` (di `workbench`) | ✓ | | |
| `reports` (§2) | ✓ | ✓ setelah infrastruktur ada | |
| `reports-live` (§4) | | | ✓ di S12 |
| `locks` (§3) | ✓ | ✓ | |
| `faults` (§5) | ✓ | | |
| `api` | ✓ | ✓ | baca saja |
| `web` (§6) | ✓ | ✓ | W1–W6, W12, W13, W15 |
| `content` (§7 bawah) | ✓ | ✓ | ✓ |

`rehearsal-reset` mengosongkan chain dan database, lalu memulai dari Treasury tanpa saldo. Suite `all` menjalankan autopilot dari keadaan itu, mengirim saldo setelah 60 detik seperti yang akan dilakukan pemilik, lalu semua suite yang bertanda `rehearsal` di tabel, kecuali `contracts`, `engine`, dan `faults`. Harus lulus **3× berturut-turut**. `faults` dijalankan sendiri di S10, karena mematikan service.

## 2. Suite `reports`

| ID | Skenario | Lulus bila |
|---|---|---|
| R1 | Satu pool v3 | Delapan ukuran sama persis dengan `QuoterV2` |
| R2 | Satu pool v4 tanpa hook, dengan dan tanpa protocol fee | Sama persis dengan `V4Quoter` |
| R3 | Token sebagai token0 dan token1 | Keduanya cocok |
| R4 | Posisi yang rapat, tick spacing 1, 10, 60, 200 | Cocok, termasuk saat melewati banyak kata tick kosong |
| R5 | Empat pool dengan harga berbeda | Hasil gabungan sama dengan jumlah swap sungguhan per pool, dan tidak kalah dari satu pool |
| R6 | Swap **sungguhan** sesuai rute laporan | Saldo yang diterima sama dengan laporan |
| R7 | Pool yang habis sebelum semua terjual | Jumlah tak terserap benar |
| R8 | Pool ber-hook yang mengambil fee | Masuk jalur kuotasi, angkanya sama dengan quoter |
| R9 | Hook tanpa izin mengubah swap | Tetap dihitung mesin |
| R10 | Burn, saldo pool, kunci sebagian cair | `sellable` benar |
| R11 | Pool ETH dan USDG | Dua laporan terpisah |
| R12 | Lebih dari 8 pool | Yang terdalam dipakai, sisanya disebutkan |
| R13 | Pool berubah saat laporan dibuat | Semua angka tetap dari satu blok |
| R14 | Bukan token, desimal aneh, tanpa pool, semua terkunci | Galat yang benar |
| R15 | Pool yang swap terakhirnya berhenti tepat di tick aktif | Cocok dengan quoter dari keadaan itu |
| R16 | Hook yang menolak semua penjualan (D-40) | Pool disebut dan tidak dihitung |
| R17 | Hook yang menjanjikan uang kepada quoter dan tidak pernah membayarnya (D-40) | Pool disebut dan tidak dihitung |

## 3. Suite `locks`

| ID | Skenario | Lulus bila |
|---|---|---|
| L1 | Buat 1 dan 100 kunci | Event, API, dan saldo cocok |
| L2 | Pencairan sebelum cliff, tepat di cliff, di tengah, dan setelah selesai | Jumlah sama dengan mesin sampai satuan terkecil |
| L3 | Orang lain mencairkan | Token masuk ke beneficiary |
| L4 | Pemindahan beneficiary | Dua langkah, dan ditolak bila tidak diizinkan |
| L5 | Token berbiaya transfer | Ditolak, tidak ada dana berpindah |
| L6 | CSV 250 baris dengan 3 baris salah | Galat per baris, lalu tiga transaksi setelah diperbaiki |
| L7 | Kunci memengaruhi laporan | `sellable` turun, dan pencairan 90 hari tampil |
| L8 | Catat laporan dua kali oleh dua dompet | Pencatat pertama tetap |
| L9 | Hanya chain asli: ketiga kontrak terverifikasi di explorer | Sumber tampil |

Di testnet, L2 memakai `start` di masa lalu dengan `duration` 1–3 jam, supaya semua fase terlewati dalam masa pengamatan.

**Berubah:** lama kunci uji, L9, dan nama kasus tambahan ada di D-66.

## 4. Suite `reports-live` (mainnet, baca saja)

Bukti terpenting sebelum situs dibuka. Tidak butuh dompet atau saldo.

1. Pilih 60 token dari pool yang terindeks: 20 v3, 20 v4 tanpa hook, 20 ber-hook, tersebar dari yang dalam sampai yang dangkal.
2. Buat laporan untuk semuanya.
3. **Lulus bila:** tidak ada satu pun `differs`; tidak ada `ENGINES_DISAGREE`; median waktu ≤ 8 detik; semua laporan `Match` saat dihitung ulang di browser; galat yang muncul punya penjelasan benar. **Berubah:** quoter juga harus mengonfirmasi sedikitnya 95% bagian penjualan, dan alasan galat dicocokkan dengan chain. Token yang belum pernah punya laporan didahulukan (D-109).
4. Daftar token tidak ditulis di repo atau laporan publik, cukup jumlah dan jenisnya.

Satu `differs` berarti bug. Cari penyebabnya, tambahkan snapshot-nya ke vektor uji, perbaiki, ulangi dari nol.

## 5. Uji gangguan (`rehearsal`)

| ID | Gangguan | Lulus bila |
|---|---|---|
| F1 | Mesin B diubah satu pembulatan | `ENGINES_DISAGREE`, tidak ada laporan terbit, alarm |
| F2 | RPC B memberi saldo salah | `SOURCES_DISAGREE` |
| F3 | RPC A mati di tengah laporan | Lanjut dari cadangan pada blok yang sama, atau gagal rapi |
| F4 | Snapshot di database diubah satu byte | Browser menampilkan `No match` |
| F5 | Token jahat: jawaban raksasa, gas habis, simbol berisi HTML dan karakter pembalik | Layanan tetap sehat, teks aman |
| F6 | 200 permintaan serentak | Antrean tertib, tidak ada laporan ganda, batas laju bekerja |
| F7 | Reporter dimatikan saat bekerja | Pekerjaan diulang, tidak ada baris setengah jadi |
| F8 | Database dipulihkan dari backup, dan dibangun ulang dari nol | Kunci dan catatan kembali sama. Laporan kembali dari backup |
| F9 | Autopilot dimatikan di setiap langkah lalu dinyalakan lagi | Lanjut dari langkah itu, tanpa kontrak ganda |

**Berubah:** F3 memutus node setelah 0, 2, 4, 7, dan 10 permintaan lagi, jadi di tahap yang berbeda-beda. F8 butuh sedikitnya satu laporan dan satu kunci di dalam backup, jadi jalankan `reports` dan `locks` lebih dulu. F9 mengosongkan semuanya, jadi ia yang terakhir. Ia mematikan autopilot di T1–T4, T6–T8, dan M1–M5. T5 dilewati, karena `rehearsal` tidak punya explorer.

## 6. Web (Playwright terhadap URL Vercel)

Dompet uji: skrip awal mendaftarkan penyedia EIP-6963 yang ditandatangani kunci uji di `ops`. Kode ini hanya ada di suite. **Berubah:** W3, W9, W12, dan W16 terbagi dalam beberapa kasus (D-77). Di production, kasus yang butuh dompet uji tidak ada, dan sisanya hanya membaca. Suite ini memakai Chromium. Firefox dan mesin Safari diperiksa dengan `scripts/browsers.mjs` dari workbench (D-84).

| ID | Alur |
|---|---|
| W1 | Home tampil tanpa dompet, tanpa galat konsol |
| W2 | Cari token menurut alamat dan simbol |
| W3 | Laporan: memuat, selesai, dan semua nilai chain check |
| W4 | Penggeser ukuran dan jumlah sendiri sama dengan mesin |
| W5 | Recompute cocok, dan berkas rusak menampilkan `No match` |
| W6 | Tautan `/r/[hash]` dan gambar OG benar |
| W7 | Buat kunci: ketik, tempel, unggah CSV, dari Vesting lab |
| W8 | Halaman kunci: semua fase, pencairan, pemindahan |
| W9 | Anchor laporan |
| W10 | Labs: kosong, terisi, tautan yang dibagikan |
| W11 | Tanda tangan ditolak, jaringan salah, gas kurang |
| W12 | axe: 0 pelanggaran serius di semua halaman, dua tema |
| W13 | Lebar 360, 768, 1280, 1920: tidak ada gulir samping. Simpan tangkapan layar dan **lihat satu per satu** |
| W14 | Navigasi papan tik untuk laporan, kunci, dan penggeser |
| W15 | Sebelum kontrak ada: Locks dan Anchor tertutup rapi, lalu terbuka tanpa muat ulang |
| W16 | Lighthouse memenuhi `08` §13 |

## 7. Gerbang mainnet, canary, dan isi

**Gerbang** (langkah T8), untuk commit yang sama dengan production:

- [ ] Semua suite `rehearsal` lulus 3× berturut-turut (dari Run 1)
- [ ] `reports-live` lulus di mainnet (dari Run 1), dan diulang sekarang dengan 60 token lain
- [ ] `locks`, `api`, `web`, `content` lulus di staging
- [ ] Slither, cakupan `KirealLocks` 100%, `PoolParity` 0 selisih, dan 15 mutasi lulus (S3)
- [ ] Putaran tinjauan S11 terakhir tanpa temuan baru
- [ ] Staging berjalan **24 jam**: `lock-audit` tanpa selisih, semua kunci uji selesai dicairkan penuh
- [ ] Production membaca dari dua RPC berbeda
- [ ] Backup berhasil dipulihkan (F8)
- [ ] Bytecode production bebas dari kode BUSL

Satu butir gagal berarti alamat mainnet tidak ditampilkan dan tidak ada deploy.

**Canary mainnet** (langkah M4): bungkus sedikit ETH menjadi WETH, kunci dengan `start` 1 jam lalu dan `duration` 2 jam, cairkan di tengah dan di akhir lewat UI production, catat satu laporan, lalu buka kembali semuanya. Penerimanya dompet canary milik Kireal. Kunci ini disembunyikan dari daftar publik.

**Suite `content`:**
- Tidak ada `lorem`, `dummy`, `TODO`, `not audited`, `unaudited`, `audited`, `beta`, `guaranteed`, `risk-free`, `scam`, `rug`. Kata `demo`, `sample`, `safe`, dan `100%` ditinjau satu per satu, karena bisa muncul wajar.
- Production tidak memuat `testnet`, `46630`, atau alamat uji.
- Tidak ada teks non-Inggris, kecuali nama dan simbol token.
- Bundel JS tidak memuat kunci, URL RPC berisi API key, atau `@uniswap/v3-sdk`.
- Semua tautan hidup.
