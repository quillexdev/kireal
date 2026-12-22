# 16 · Keputusan dan fakta

Agent menambah entri di §4 saat membuat keputusan baru. Format: tanggal, keputusan, alasan, akibat.

## 1. Keputusan

| ID | Keputusan | Alasan |
|---|---|---|
| D-01 | Financial Engine dijadikan alat ukur hasil jual token | Di catatan awal, modul ini hanya pustaka dan program baris perintah. Exit value memakai semua bagiannya (Uniswap, curve, vesting) dan menjawab pertanyaan orang biasa |
| D-02 | Hasil harus sama persis dengan Uniswap, termasuk berhenti di tepi kata tick | Selisih kecil sekalipun membuat laporan tidak bisa dicocokkan dengan quoter |
| D-03 | Pool ber-hook dipisah dan memakai kuotasi chain | Hook bisa mengubah hasil dengan kode apa pun. Mesin tidak boleh berpura-pura tahu. Banyak token launchpad di chain ini memakai hook |
| D-04 | Tiga kontrak tanpa admin | Tidak ada yang perlu diatur, jadi tidak ada kunci yang bisa disalahgunakan |
| D-05 | `KirealMath` di chain memakai pustaka MIT Uniswap | Menjadi pembanding ketiga yang bisa dipanggil siapa saja |
| D-06 | Tanpa nilai dolar, skor, atau peringkat | Butuh sumber harga lain atau penilaian subjektif |
| D-07 | Rattle sebagai mesin kedua, dengan cadangan Rust | Rattle adalah riset yang tidak dipelihara, dan compiler-nya butuh RAM lebih besar dari satu replika Railway Pro |
| D-08 | Production dibuka untuk laporan di akhir Run 1 | Hanya membaca chain, tidak memegang dana, dan sudah dicocokkan dengan 60 token sungguhan |
| D-09 | Locks dibuka setelah canary mainnet | Kontrak itu memegang token orang |
| D-10 | Kunci tidak bisa dibatalkan siapa pun | Kunci yang bisa dibatalkan bukan jaminan |
| D-11 | Alamat kontrak dari nonce 0–2 Treasury | Diketahui di muka, jadi tidak ada deploy ulang setelah kontrak muncul |
| D-12 | Satu pengerjaan tanpa henti, semua uji di Railway | Permintaan pemilik: tidak ada pertanyaan, uji lokal, atau CI GitHub |
| D-13 | Tidak ada teks "not audited", dan tidak ada klaim audit | Permintaan pemilik, dengan syarat tidak menyesatkan. Fakta dan batas ditampilkan di `/security` |
| D-14 | Tidak ada laporan otomatis | Riwayat hanya berisi laporan yang diminta orang, dan biaya RPC terkendali |
| D-15 | Pembaca curve launchpad bersyarat | Rumus Pons V2 tidak dipublikasikan di sumber yang ditemukan. Hanya dipasang bila terbukti cocok |
| D-16 | Uniswap uji dipasang dari bytecode resmi | Versi compiler-nya berbeda-beda dan terkunci. Kompilasi ulang akan menghentikan pengerjaan |
| D-17 | Chain check menanyakan jumlah yang terjual | Quoter v4 menolak jumlah yang tidak terserap, padahal hasilnya bisa dicocokkan bila yang ditanya jumlah terserap |
| D-18 | Biome, bukan ESLint | Tidak bergantung pada dukungan alat lain terhadap TypeScript 7 |
| D-19 | Dompet ketiga lingkungan dibuat di S5 | Semua alamat harus diketahui sebelum service pertama dideploy |
| D-20 | 5 token mainnet dicocokkan di S6 | Masalah pada pool sungguhan ditemukan sebelum web dibangun di atasnya |

## 2. Fakta yang sudah dicek (22 Desember 2026)

| Fakta | Sumber |
|---|---|
| Alamat Uniswap v3 dan v4 di `4663` | `github.com/Uniswap/contracts` `deployments/4663.md`, dikuatkan beberapa repo lain. **Cek ulang di chain** |
| `FullMath`, `TickMath`, `SqrtPriceMath`, `SwapMath` MIT. `Pool`, `PoolManager` BUSL-1.1 sampai paling lambat 15 Juni 2027 | Paket `@uniswap/v4-core` 1.0.2 |
| Bit izin hook, rumus fee v4, perilaku `swap` | Source `@uniswap/v4-core` 1.0.2 |
| Mesin acuan sama dengan `@uniswap/v3-sdk` 3.31.12: 128.000 rumus dan 5.712 penjualan, termasuk dari batas tick | Dijalankan saat spesifikasi ditulis |
| Artefak resmi `UniswapV3Factory`, `QuoterV2`, `PoolManager`, `StateView`, `V4Quoter`, `PoolModifyLiquidityTest`, `PoolSwapTest` ada di paket npm. `PoolManager` dikunci ke 0.8.26 | Isi paket npm |
| ABI di `17` §4 lolos `parseAbi` viem 2.58.15 | Dijalankan saat spesifikasi ditulis |
| Pons V2: pool v4 dengan fee 0 dan hook yang mengambil fee, tick spacing 200 | `docs.bitquery.io` |
| Rattle commit `3237c14`, tidak dipelihara, bukan untuk produksi, bootstrap 32 GiB | `github.com/anthropics/rattle` |
| Satu replika Railway Pro: 24 vCPU, 24 GB. Build: Pro 90 menit | `docs.railway.com`, `railway.com/pricing` |
| Chain ID, RPC, explorer, `block.number` = perkiraan L1 | `docs.robinhood.com/chain` |
| Versi paket di `02` §5 | npm |

## 3. Harus dibuktikan agent

- [ ] Semua alamat Uniswap di mainnet, dan apakah ada di testnet
- [ ] Alamat USDG di chain
- [ ] RPC B independen, dan berapa lama state lama tersedia
- [ ] Bagian pool v4 yang ber-hook, supaya teks UI proporsional
- [ ] Next 16.5, TypeScript 7, dan Drizzle berjalan bersama di build Vercel dan Railway
- [ ] Biaya gas nyata tiap fungsi `KirealLocks`

## 4. Log

| Tanggal | Entri |
|---|---|
| 2026-12-22 | Spesifikasi versi 1 dibuat |
| 2026-12-22 | Versi 2: mesin acuan dipercepat, vektor S6–S7, Uniswap uji dari bytecode resmi, urutan dompet dan indeks dimajukan (D-16 sampai D-20) |
| 2026-12-22 | D-21: `nodeLinker: hoisted` dan aturan usia rilis ditulis di `pnpm-workspace.yaml`, bukan `.npmrc`. Alasan: pnpm 12 hanya membaca setelan registry dan jaringan dari `.npmrc`. Akibat: letaknya berbeda dari `15` §6 dan `17` §5, perilakunya sama |
| 2026-12-22 | D-22: `viem` 2.58.14, `hono` 5.0.3, dan `@hono/zod-openapi` 1.6.4, bukan versi di `02` §5. Alasan: versi di `02` berumur kurang dari 3 hari, sedangkan `13` §2 mewajibkan usia minimum 3 hari dan urutannya lebih tinggi. Akibat: tidak ada pengecualian usia rilis |
| 2026-12-22 | D-23: Railway memakai paket Hobby (8 GB RAM per replika, 5 GB per volume), bukan Pro. Alasan: menaikkan paket dilarang `AGENTS` §9. Akibat: ukuran service di `11` §2 diturunkan, dan bootstrap Rattle (32 GiB) hampir pasti tidak bisa. L0 menjadi jalur utama, dibuktikan dengan pengukuran di S1 |
| 2026-12-22 | D-24: commit di repo ini memakai alamat noreply GitHub. Alasan: repo publik, dan alamat email pemilik tidak perlu terbit |
| 2026-12-22 | D-25: RPC A memakai Robinhood lalu dRPC, dan RPC B memakai Allnodes (publicnode) lalu Daybreak dan Pocket. Alasan: `rpc.ordofi.network` di `10` §5 tidak bisa dihubungi, sedangkan penyedia ini diukur di S1 dan tidak butuh akun. Akibat: laporan dibaca dari dua penyedia yang tidak berhubungan, termasuk cadangannya |
| 2026-12-22 | D-26: Tidak ada Uniswap resmi di testnet, jadi `staging` memakai infrastruktur uji `10` §3. Alasan: tidak tercantum di `Uniswap/contracts` maupun `sdk-core`, dan explorer berisi sepuluh salinan atau lebih dari orang yang berbeda. Akibat: autopilot menjalankan T4 |
| 2026-12-22 | D-27: Pool v4 yang seluruh fee-nya (LP ditambah protokol) mencapai 100% tidak masuk laporan. Alasan: pool itu tidak pernah membayar apa pun, dibuktikan `test_aFeeOf100PercentPaysNothing`, dan `04` §9 hanya menerima `feePips` di bawah 1.000.000. Akibat: `packages/chain` menyaringnya, dan halaman token menyebut jumlah pool yang dilewati |
| 2026-12-22 | D-28: `KirealMath.swapStep` dengan jumlah 0 dihitung lewat jalur masukan pasti dengan fee 0. Alasan: `SwapMath` membaca 0 sebagai keluaran pasti, sedangkan mesin menghitungnya sebagai langkah kosong. Akibat: kontrak dan kedua mesin memberi jawaban yang sama untuk semua masukan |
| 2026-12-22 | D-29: Sumber Solidity dari npm disalin ke `contracts/deps/` oleh `collect-artifacts.mjs`, bukan dibaca langsung dari `node_modules`. Alasan: `node_modules` di root memuat OpenZeppelin lama milik Uniswap v3. Akibat: hanya berkas MIT yang versinya sudah diperiksa yang bisa ikut terkompilasi |
| 2026-12-22 | D-30: Mesin Rust punya mode tambahan `kireal_engine math` untuk menghitung fungsi tunggal. Alasan: `05` §7 meminta reporter menguji semua fungsi tunggal pada biner itu saat mulai. Akibat: tanpa argumen, perilakunya tetap seperti `05` §1 |
