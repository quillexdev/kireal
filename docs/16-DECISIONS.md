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

- [x] Semua alamat Uniswap di mainnet, dan apakah ada di testnet (`reports/run-1/S1.md`, D-26)
- [x] Alamat USDG di chain (`reports/run-1/S1.md`)
- [x] RPC B independen, dan berapa lama state lama tersedia (`reports/run-1/S1.md`, D-25)
- [x] Bagian pool v4 yang ber-hook, supaya teks UI proporsional: 24% dari semua pool, 71% dari pool 24 jam terakhir (`reports/run-1/S5.md`)
- [ ] Next 16.5, TypeScript 7, dan Drizzle berjalan bersama di build Vercel dan Railway (Drizzle dan TypeScript 7 di Railway: ya, sejak S5)
- [x] Biaya gas nyata tiap fungsi `KirealLocks` (`reports/run-1/S5.md`)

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
| 2026-12-22 | D-31: Kunci dompet disimpan sebagai variabel tersegel di Railway. Alasan: nilai yang disegel tidak bisa dibaca lagi lewat CLI maupun dasbor, termasuk oleh sesi agent berikutnya. Akibat: kunci hanya ada di service `ops` dan di cadangan terenkripsi `.secrets/` |
| 2026-12-22 | D-32: Indexer membaca ulang dan mengganti utuh semua baris di atas blok `safe` pada setiap putaran, bukan menandai baris dengan hash blok seperti `06` §3. Alasan: satu aturan memperbaiki blok yang diganti sekaligus node RPC yang tertinggal. Akibat: `chain_cursors` punya `first_block` dan `head_block`, dan `anchors` punya `block_number` |
| 2026-12-22 | D-33: anvil di `rehearsal` hanya mendengarkan di port privat. Pintu publiknya hanya meneruskan metode yang tidak bisa mengubah waktu, saldo, atau kode, dan gangguan untuk uji F1–F9 disetel per jalur. Alasan: anvil yang terbuka ke internet bisa diubah siapa pun saat pengujian. Akibat: `chain` berisi `fault-proxy.mjs` di depan anvil, dan perintah `ops` memakai port privatnya |
| 2026-12-22 | D-34: `ops` menyala terus dengan perintah `idle`, dan perintah lain dijalankan lewat `railway ssh … -- sh /app/run.sh <perintah>`. Alasan: tidak perlu deploy ulang untuk setiap perintah. Akibat: setiap perintah tetap dicatat di `ops_runs` |
| 2026-12-22 | D-35: Alamat web production adalah `kireal-app.vercel.app`. Alasan: `kireal.vercel.app` sudah dipakai orang lain, dan `AGENTS` §9 menetapkan akhiran `-app` |
| 2026-12-22 | D-36: `site_open` dan `locks_open` mulai tertutup di production dan terbuka di `rehearsal` dan `staging`. Alasan: hanya production yang punya gerbang S12 dan canary |
| 2026-12-22 | D-37: Pembaca curve (`06` §3.4) tidak dipasang. Alasan: curve yang ramai tidak memenuhi syaratnya, dan satu-satunya yang memenuhi hanya punya 21 transaksi per hari. Bukti di `reports/run-1/S5.md`. Akibat: token yang masih di curve mendapat teks `NO_POOLS` |
| 2026-12-22 | D-38: Teks `NO_POOLS` menjadi `We found no Uniswap v3 or v4 pool that buys this token for {quote}, so there's nothing to measure.`, bukan kalimat di `08` §11. Alasan: `This token isn't in a Uniswap pool yet` tidak benar untuk token yang punya pool v2, pool dengan aset lain, atau hanya pool untuk aset lawan yang satu lagi, dan `AGENTS` §6 melarang klaim yang tidak benar |
| 2026-12-22 | D-39: Laporan menyebutkan bila token juga punya pool Uniswap v2 yang berisi, berikut jumlah aset lawannya. Alasan: v2 di luar cakupan `04`, tetapi 832 pasangan v2 dibuat dalam 24 jam, dan laporan yang diam tentang pool terbesar token itu akan menyesatkan. Akibat: snapshot dan `reportHash` tidak berubah, keterangannya ada di `meta` |
| 2026-12-23 | D-40: Izin hook yang menentukan jalur sebuah pool ada empat, bukan tiga: `1 << 6` (`afterSwap`) ikut dihitung. Kuotasi pool ber-hook hanya dipakai bila **penjualan percobaan** dengan jumlah yang sama, di blok yang sama, benar-benar menerima jumlah itu dan tidak meninggalkan utang pada siapa pun. Alasan: hook dengan izin itu saja tidak bisa mengubah jumlah, tetapi bisa menolak setiap swap; di mainnet 236 dari 280 pool seperti itu menolak semua penjualan. `V4Quoter` berhenti sebelum `PoolManager` menagih utang, jadi hook bisa menjanjikan berapa pun tanpa pernah membayar (uji R17). Akibat: `contracts/lens/TrialSales.sol` dijalankan lewat `eth_call` tanpa alamat tujuan dan tidak pernah dideploy. Pool tanpa satu pun kuotasi yang terbayar tidak masuk laporan. Angka yang tampil tetap angka quoter Uniswap |
| 2026-12-23 | D-41: Harga di baris `h` adalah harga terbaik per token yang didapat penjualan percobaannya, termasuk tiga penjualan kecil (1/1.000.000, 1/100.000, dan 1/10.000 dari pasokan), bukan `slot0`. Alasan: hook dengan rumus harga sendiri membuat `slot0` tidak berarti; pada hook yang dipakai 16.270 pool, harga itu menghasilkan face value sekitar 10^49 ETH. Akibat: arti `sqrtPriceX96` pada baris `h` berbeda dari `04` §9.1, sedangkan format berkas, kedua mesin, dan vektor tidak berubah |
| 2026-12-23 | D-42: Banyaknya pool yang dibaca dibatasi, dengan aturan yang tidak bisa dipakai untuk menyingkirkan pool lain. Pool biasa: bila lebih dari 8, setiap pool dibaca dulu di dekat harganya (40.000 kata dan tick untuk semuanya) dan hanya hasil jual yang pasti yang dihitung; 16 terbaik dibaca penuh, 8 dipakai. Pool ber-hook: bila lebih dari 16, 600 yang tertua dicoba di lima ukuran, 16 terbaik di semua ukuran, 8 dipakai. Dari satu token, 20.000 pool v4 tertua yang dipertimbangkan. Setiap penjualan percobaan dibatasi 5.000.000 gas. Alasan: siapa pun bisa membuka pool dengan biaya beberapa sen, dan ada token dengan 7.299 pool. Dari 4.067 penjualan percobaan di mainnet, hanya satu yang butuh lebih dari 5.000.000 gas |
| 2026-12-23 | D-43: Alasan pool dilewati bertambah: `REFUSED` (hook-nya menolak setiap penjualan yang dicoba), `FULL_FEE` (D-27), dan `EDGE_PRICE` (harganya di ujung yang diizinkan Uniswap). `NO_LIQUIDITY` berarti pool tidak menerima satu satuan token pun, termasuk pool peluncuran yang harganya tepat di ujung likuiditasnya. `BEYOND_LIMIT` ditulis `A report uses at most 8 pools of each kind`. Alasan: pengguna harus bisa tahu mengapa sebuah pool tidak ikut dihitung. Akibat: `skippedPools` memuat paling banyak 100 pool, dan `skippedCount` menghitung semuanya |
| 2026-12-23 | D-44: `chainCheck` punya nilai kelima, `quoted`, bila semua pool ber-hook: semua angkanya sudah kuotasi Uniswap, jadi tidak ada yang bisa dicocokkan. `check` per ukuran menjadi `null` dalam keadaan itu. Bila mesin menghitung bahwa tidak ada pool yang membayar, quoter tetap ditanya untuk setiap pool. Teks `quoted`: `Priced by Uniswap's quoter, and a trial sale was paid the same` |
| 2026-12-23 | D-45: Keadaan pool v4 dibaca langsung dari penyimpanan `PoolManager` lewat `extsload`, bukan lewat `StateView`. Alasan: 500 slot muat dalam satu panggilan, jadi permintaan per laporan jauh berkurang. Akibat: `StateView` hanya dipakai sebagai pembanding dalam pengujian |
| 2026-12-23 | D-46: Batas quoter v4 adalah 2^127 − 1, bukan `uint128`. Alasan: `V4Quoter` mengubah jumlah itu menjadi `int128`, dan jumlah yang lebih besar dibacanya sebagai keluaran pasti. Pertanyaan ke quoter lewat `UniswapInterfaceMulticall`, yang memberi batas gas per pertanyaan. Quoter yang menolak penjualan yang sudah dihitung mesin dianggap `differs`, kecuali bila gasnya habis (`unavailable`) |
| 2026-12-23 | D-47: `NO_POOLS` punya tiga teks: teks D-38; `We found no Uniswap v3 or v4 pool that buys this token for {quote} yet.` diikuti keterangan indeks bila indeks belum lengkap; dan `The one pool that buys this token for {quote} has a hook that refused every sale we tried.` (atau `The {n} pools …`) bila hanya itu yang ada. Alasan: `AGENTS` §6 melarang klaim yang tidak benar |
| 2026-12-23 | D-48: Reporter membaca sendiri event `Initialize` dari blok yang belum diindeks, paling banyak 100.000 blok. Bila gagal, laporan tetap terbit dengan indeks 99%. Alasan: pool yang baru dibuka beberapa detik lalu belum ada di indeks. Akibat: `v4IndexPercent` adalah bagian riwayat chain yang sudah dicari sampai blok laporan |
| 2026-12-23 | D-49: Satu percobaan laporan dibatasi 30 detik dan 400 permintaan untuk kedua sumber bersama-sama. Sumber kedua dihentikan 5 detik setelah sumber pertama selesai, dan laporan menulis `sources: 1`. Hanya `SOURCES_DISAGREE`, `REPORT_TIMEOUT`, dan `UPSTREAM_UNAVAILABLE` yang diulang sekali di blok baru. Penolakan dari kontrak yang selalu menjawab dianggap `UPSTREAM_UNAVAILABLE`. Galat tak terduga dicatat sebagai `INTERNAL` di `report_failures` |
| 2026-12-23 | D-50: RPC yang gagal diistirahatkan 5 detik sampai 2 menit, dan panggilan berikutnya langsung memakai cadangannya. Badan permintaan dibatasi 124.000 byte. Alasan: RPC resmi membatasi pemakaian selama sekitar 2 menit, dan satu penyedia menolak badan di atas 256 KB |
| 2026-12-23 | D-51: URL dan hash mesin kedua hanya dibaca dari `engine/release.json`, bukan dari `ENGINE_URL` dan `ENGINE_SHA256`. Alasan: dua tempat bisa berbeda, sedangkan berkas di repo ikut ditinjau dan dites. Akibat: kedua variabel di `11` §7 itu tidak dipakai lagi |
| 2026-12-23 | D-52: Tabel baru: `report_stages` (tahap laporan yang sedang dibuat, untuk kemajuan di halaman token) dan `alarms` (nama, tingkat, jumlah, dan waktu setiap alarm). Alarm yang dulu di `heartbeats` hilang saat service dimulai ulang. Kolom `v4_pools.swap_hook` tidak dipakai lagi karena izinnya sudah ada di alamat hook, dan dihapus oleh migrasi berikutnya |
| 2026-12-23 | D-53: Alarm `REPORT_FAILURES` dan `SOURCES_DISAGREE` baru menyala bila ada sedikitnya 3 kegagalan dalam sejam. Alarm baru: `DATABASE_FULL` di atas 70% volume, dan `NEW_FEE_TIER` bila Uniswap v3 mengaktifkan tingkat fee yang belum dikenal Kireal. Di 90% volume, atau bila laporan sehari memakai 10% volume, laporan baru ditolak dengan `REPORTS_BUSY`. Alasan: volume Hobby hanya 5 GB (D-23), dan satu laporan bisa berukuran 1,3 MB. `INDEXER_LAG` dinyalakan `reporter`, karena indexer yang mati tidak bisa melapor |
| 2026-12-23 | D-54: `/readyz` hanya menahan deployment baru. Setelah pernah siap, ia tetap menjawab 200 dan menyebut apa yang sedang kurang. `api`, `indexer`, `reporter`, dan `chain` memakai aturan mulai ulang ALWAYS. Alasan: healthcheck Railway terus berjalan setelah deployment hidup, dan gangguan RPC sebentar tidak boleh mematikan service yang masih bisa menjawab |
| 2026-12-23 | D-55: Laporan dianggap baru selama 30 detik, atau satu detik per 600 byte snapshot bila itu lebih lama. Jawaban JSON laporan disimpan 10 detik karena memuat anchor, sedangkan kedua berkasnya tidak pernah berubah. Riwayat berisi paling banyak 200 titik yang tersebar rata |
| 2026-12-23 | D-56: Permintaan yang ditandatangani dengan `INTERNAL_HMAC_SECRET` tidak dibatasi, dan boleh meminta laporan sebelum situs dibuka. Selain itu, permintaan laporan dijawab 404 sampai `site_open`. Batas 6 laporan per menit hanya menghitung permintaan yang butuh pekerjaan baru. Setiap pengunjung boleh mencari 20 alamat baru per menit. Alasan: uji S12 dan canary harus berjalan di production yang masih tertutup |
| 2026-12-23 | D-57: Bentuk jawaban API bertambah: `Report.v4Pools` (kunci setiap pool v4, supaya siapa pun bisa membacanya lagi), `hookedPools` dengan fee dan harga, `v2`, `v4IndexPercent`, `anchorCount`, dan `Config.locksOpenSince`. `Status` boleh berisi `null` saat database mati, dan `overall` menjadi `down`. Skema yang berlaku adalah `/v1/openapi.json` |
| 2026-12-23 | D-58: `sell` di kedua paket mesin menerima batas harga opsional, dan `buildSnapshot` menerima pool v4, kunci, dan anggaran permintaan yang sudah dibaca pemanggilnya. Alasan: pembacaan pertama D-42 dan halaman `/verify` memakai fungsi yang sama dengan laporan |
| 2026-12-23 | D-59: Deployment dikirim dari salinan bersih sebuah commit (`git worktree`), bukan dari folder kerja. Alasan: `railway up` mengunggah seluruh folder, termasuk perubahan yang belum di-commit. Akibat: setiap deployment sama persis dengan commit yang disebutnya |
