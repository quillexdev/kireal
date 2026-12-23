# 10 · Chain dan dompet

## 1. Jaringan

| | Production | Staging |
|---|---|---|
| Nama | Robinhood Chain | Robinhood Chain Testnet |
| Chain ID | `4663` | `46630` |
| RPC publik | `https://rpc.mainnet.chain.robinhood.com` | `https://rpc.testnet.chain.robinhood.com` |
| Explorer | `https://robinhoodchain.blockscout.com` | `https://explorer.testnet.chain.robinhood.com` |
| API verifikasi | `https://robinhoodchain.blockscout.com/api/` | `https://explorer.testnet.chain.robinhood.com/api/` |
| Faucet | n/a | `https://faucet.testnet.chain.robinhood.com` |
| Definisi viem (**Berubah:** tidak dipakai, D-91) | `robinhood` | `robinhoodTestnet` |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` | Sama |
| WETH | `0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73` | `0x7943e237c7F95DA44E0301572D358911207852Fa` |
| USDG (6 desimal) | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` | Tidak ditemukan alamat resmi |

## 2. Uniswap

**Mainnet**, dari `Uniswap/contracts` `deployments/4663.md`:

| Kontrak | Alamat |
|---|---|
| `UniswapV3Factory` | `0x1f7d7550b1b028f7571e69a784071f0205fd2efa` |
| `QuoterV2` | `0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7` |
| `PoolManager` (v4), mulai blok 9070 | `0x8366a39cc670b4001a1121b8f6a443a643e40951` |
| `StateView` | `0xf3334192d15450cdd385c8b70e03f9a6bd9e673b` |
| `V4Quoter` | `0x8dc178efb8111bb0973dd9d722ebeff267c98f94` |
| `UniswapInterfaceMulticall`, untuk bertanya ke quoter dengan batas gas per pertanyaan | `0x282a3c4d320cc7f0d5eaf56b8029e4b88338f0a3` |
| `UniswapV2Factory`, hanya untuk menyebut bahwa ada pasangan v2 (D-57) | `0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f` |

**Testnet:** alamat resmi tidak ditemukan saat spesifikasi ditulis. Pada S1, cari di repo dan halaman deployment Uniswap. Bila memang tidak ada, autopilot memasang salinan untuk pengujian (§3).

**Wajib sebelum dipakai:** cocokkan `eth_chainId`, kode tidak kosong, `symbol()` dan `decimals()` token, serta hubungan antar-kontrak: `StateView.poolManager()`, `V4Quoter.poolManager()`, dan `QuoterV2.factory()` harus menunjuk kontrak di tabel yang sama. Simpan hasilnya di `reports/run-1/S1.md`.

## 3. Infrastruktur uji

Hanya untuk `rehearsal`, dan untuk `staging` bila Uniswap resmi tidak ada di sana. **Tidak pernah di mainnet.**

`ops infra-deploy` memasang **bytecode resmi** dari paket npm (tabel di `03` §8), tanpa mengompilasi source-nya, dari dompet **TestInfra** dengan urutan tetap. Alamatnya karena itu bisa dihitung di muka.

| Nonce | Kontrak |
|:-:|---|
| 0 | `TestWETH` (dipakai di `rehearsal`; di testnet tetap dideploy tetapi yang dipakai WETH resmi) |
| 1 | `UniswapV3Factory` |
| 2 | `QuoterV2` (factory, WETH yang dipakai) |
| 3 | `PoolManager` |
| 4 | `StateView` |
| 5 | `V4Quoter` |
| 6 | `PoolModifyLiquidityTest` |
| 7 | `PoolSwapTest` |
| 8 | `V3Helper` buatan sendiri |
| 9–12 | Token uji: 18 desimal, 6 desimal, berbiaya transfer, tanpa nilai kembali |
| 13 | `Create2Deployer` buatan sendiri, yang memasang hook uji |
| 14 | `UniswapInterfaceMulticall` |

- Hook uji yang mengambil fee harus punya alamat dengan bit izin yang benar. Cari *salt*-nya, lalu pasang lewat `Create2Deployer`. Hook uji lain: yang hanya menghitung, yang hanya tahu likuiditas baru, yang menolak semua penjualan, dan yang berbohong kepada quoter (D-40). `infra-deploy` memasang apa pun yang belum ada, jadi boleh dijalankan lagi.
- TestInfra terpisah dari Treasury supaya nonce Treasury tetap bersih.
- `PoolManager` berlisensi BUSL-1.1, yang mengizinkan pemakaian non-produksi, dan jaringan uji termasuk di dalamnya. Lisensinya menjadi MIT paling lambat 15 Juni 2027.
- Langkah yang sama dipakai di `rehearsal` dan testnet, jadi sudah teruji sebelum testnet.

API production menolak mulai bila ada alamat uji di konfigurasinya.

## 4. Perilaku chain yang memengaruhi kode

| Fakta | Akibat |
|---|---|
| Blok kira-kira tiap 100 ms | Semua pembacaan laporan dikunci ke satu nomor blok |
| RPC publik menolak state lama | Seluruh laporan harus selesai dalam hitungan detik. Pemeriksaan ulang masukan lama butuh node arsip |
| `block.number` di kontrak = perkiraan blok **L1** | Kontrak memakai `block.timestamp`. `l2Block` datang dari pemanggil |
| Biaya = gas L2 + biaya data L1 | Selalu pakai `eth_estimateGas` |
| RPC publik dibatasi dan tidak disarankan untuk produksi | Sediakan cadangan dan penyedia sendiri |
| Batas `eth_getLogs` beda jauh antar-penyedia | Rentang adaptif (`06` §3) |

## 5. RPC

- `RPC_URLS_A` dan `RPC_URLS_B`: daftar URL dipisah koma dari penyedia berbeda. `RPC_URL_PRIMARY` dan `RPC_URL_SECONDARY` dari `owner.env` menjadi yang pertama di daftar masing-masing.
- Calon tanpa API key untuk mainnet: RPC resmi dan `https://rpc.ordofi.network` (bawaan viem). Penyedia yang disebut dokumentasi resmi: Alchemy, Chainstack, QuickNode, dRPC, dan lainnya, semuanya butuh akun pemilik.
- **S1:** ukur tiap calon dengan `ops preflight-rpc`: `getLogs` 1.000, 10.000, 100.000 blok; `eth_call` pada blok 10 detik, 5 menit, dan 1 jam lalu; 500 panggilan dalam satu multicall; 10 permintaan per detik selama 60 detik. Tulis tabelnya.
- Bila RPC B tidak memadai, **jangan bertanya dan jangan berhenti**. Laporan terbit dengan `sources: 1` dan keterangannya, dan butir RPC di gerbang mainnet gagal sampai `RPC_URLS_B` diisi.
- Browser memakai RPC publik, tidak pernah URL yang berisi API key.

## 6. Dompet

| Dompet | Lingkungan | Dipakai oleh | Kuasa |
|---|---|---|---|
| **Treasury** | Satu per lingkungan | `ops` | Deploy tiga kontrak. Tidak punya kuasa atas kontrak setelahnya |
| **TestInfra** | `rehearsal`, `staging` | `ops` | Infrastruktur uji |
| Dompet uji | `rehearsal`, `staging`: 10 dari satu mnemonic | `ops` | Tidak ada |
| Dompet canary | `production`: 1 | `ops` | Tidak ada |

Treasury harus **baru dan belum pernah mengirim transaksi**, karena alamat kontrak bergantung pada nonce 0, 1, dan 2 (`11` §6). Tidak ada service lain yang memegang kunci.

**Pembuatan.** Skrip `services/ops/scripts/create-wallets.mjs`, dijalankan **di S5 untuk ketiga lingkungan sekaligus** di komputer kerja, supaya semua alamat kontrak sudah diketahui sejak service pertama kali dideploy:

1. Buat kunci dengan `generatePrivateKey()` dari viem, dipasang di folder terpisah: `pnpm --dir .run/wallets add viem@2.58.15`. **Berubah:** 2.58.14 (D-22).
2. Kirim setiap kunci lewat **stdin** ke `railway variable set <NAME> --stdin --service ops --environment <env> --skip-deploys`.
3. Tulis cadangan terenkripsi (scrypt + AES-256-GCM) ke `.secrets/<env>.wallets.enc`, dan kata sandi acaknya ke `.secrets/<env>.password.txt`. Folder `.secrets/` diabaikan git.
4. Cetak **alamat saja**, termasuk alamat ketiga kontrak yang dihitung dari nonce.
5. Menolak berjalan bila variabelnya sudah ada, kecuali dengan `--rotate`. **Berubah:** variabel yang belum disegel dibandingkan dengan cadangannya, lalu disegel. Sejak dompet baru ada di cadangan sampai semuanya tersimpan di Railway, ada berkas `.secrets/<env>.unfinished`. Bila skrip berhenti selama berkas itu ada, jalankan lagi **tanpa** `--rotate`, dan ia melanjutkan dengan dompet yang sama. Bila berhenti sebelumnya, Railway masih memakai dompet lama, jadi mulai lagi dengan `--rotate`.

## 7. Pendanaan

Pemilik mengirim ke **satu alamat Treasury** per lingkungan. Kireal tidak punya biaya gas rutin, jadi saldo hanya untuk deploy dan pengujian.

`ops estimate-funding` memakai gas yang terukur di `rehearsal`, ditambah biaya data L1 dari `eth_estimateGas` di jaringan tujuan, dikali `eth_gasPrice` saat itu:

```
testnet = 3 × (deploy 3 kontrak + infrastruktur uji bila perlu + acceptance penuh)
mainnet = 3 × (deploy 3 kontrak + canary) + nilai yang dikunci canary
```

**Berubah:** biaya data hanya dihitung untuk yang dideploy. Gas untuk suite dan canary adalah angka tetap yang diukur di `rehearsal` dan diukur ulang setiap kali kasusnya bertambah. Faktor 3 menutup selisihnya. `ops estimate-funding` dan halaman `/launch` menghitung dengan kode yang sama, dan yang sudah ada di dompet uji atau di tangan canary ikut dihitung. Autopilot mulai dari dua kali biaya (D-105).

Angkanya diperbarui tiap jam sampai saldo masuk, dibulatkan ke atas, dan ditampilkan di `/launch`. Autopilot memeriksa saldo tiap 60 detik. Agent tidak memakai faucet.

Sisa saldo setelah selesai tetap di Treasury. Pemilik bisa mengambilnya dengan kunci di `.secrets/`. Autopilot tidak pernah mengirim ke alamat di luar dompet Kireal.
