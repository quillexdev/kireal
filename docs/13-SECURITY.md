# 13 · Keamanan

## 1. Yang dilindungi

1. Token di `KirealLocks`.
2. Kebenaran setiap angka di laporan.
3. Kepercayaan bahwa laporan tidak diubah setelah terbit.
4. Kunci deploy, sampai deploy selesai.

## 2. Ancaman dan penahan

| Ancaman | Penahan | Sisa risiko |
|---|---|---|
| Bug di `KirealLocks` | Kontrak kecil, tanpa admin, invariant, cakupan 100%, mutasi, tinjauan berulang | Bug yang tidak ditemukan bisa mengunci atau membocorkan token, dan tidak ada yang bisa menghentikannya |
| Pembuat kunci menyesal atau salah isi | Ringkasan dan kotak centang sebelum tanda tangan | Tidak bisa dibatalkan. Itu memang tujuannya |
| Kunci yang sama ditawarkan jutaan kali untuk memenuhi database | Indexer membaca bagian demi bagian dan berhenti di 95% volume, laporan baru di 90% (D-110) | Laporan baru dan indeks berhenti sampai ada tempat lagi. Biayanya ada di `KNOWN_LIMITS.md` |
| Penerbit token membekukan atau mengubah saldo | Peringatan sebelum mengunci. Kunci baru ditolak selama saldo token itu kurang dari yang terutang (D-100) | Pencairan bisa terhenti |
| Token menjawab "berhasil" tanpa memindahkan apa pun | Pencairan hanya sah bila saldo kontrak berkurang (D-100) | Token yang memindahkan kurang dari jumlahnya tetap tercatat lunas |
| Rumus salah | Dua mesin, quoter Uniswap, `KirealMath`, hitung ulang di browser | Kesalahan yang sama di semuanya |
| RPC berbohong | Dua penyedia pada blok yang sama | Keduanya salah dengan cara sama |
| Satu node menyembunyikan sebuah pool | Pool v3 ditanyakan ke factory lewat kedua sumber. Daftar pool v4 dari sumber A dibandingkan dengan sumber B setiap hari (D-103) | Sampai pemeriksaan itu sampai di bloknya, laporan bisa melewatkan sebuah pool v4 |
| Pool dimanipulasi sesaat sebelum laporan | Blok dan waktu selalu tampil, riwayat, harga acuan dari pool terdalam | Laporan tetap benar untuk blok itu, walau blok itu sendiri dimanipulasi |
| Token menipu lewat pajak, larangan jual, atau nama tiruan | Batas laporan ditulis di setiap halaman, alamat selalu tampil | Kireal tidak memeriksa aturan token |
| Hook mengubah atau menolak penjualan | Dipisah, memakai kuotasi quoter, dan setiap kuotasi harus dibayar oleh penjualan percobaan (D-40) | Hook bisa mengenali simulasi, membayarnya dengan uang yang benar-benar ada di sana, lalu menolak penjualan sungguhan |
| Laporan diubah di server | Identitas = hash isi, dihitung ulang di browser, bisa dicatat di chain | |
| Orang lain lebih dulu menerbitkan salinan sumber kontrak dengan komentar palsu | Kodenya memuat hash sumbernya, dan hanya kecocokan penuh yang dihitung (D-101) | Salinannya bisa tampil di explorer sampai sumber yang asli diterima |
| Catatan di chain dengan nomor blok yang mustahil | Nomor itu disimpan apa adanya dan tidak dipakai untuk apa pun (D-102) | |
| Node menjawab "tidak ada event" untuk blok yang belum dimilikinya | Node ditanya event hanya setelah menunjukkan blok terakhir rentangnya (D-102, D-113) | |
| Token jahat menyerang layanan | Batas gas, batas ukuran, teks selalu di-*escape* | |
| Kunci Treasury bocor | Tidak punya kuasa atas kontrak | Hanya sisa ETH deploy |
| Situs dipalsukan | Alamat kontrak dan domain di repo, persetujuan token sebesar yang dibutuhkan saja | Phishing tetap mungkin |
| Rantai pasok npm | Versi dikunci, lockfile, skrip instalasi dimatikan kecuali daftar izin, usia rilis minimum 3 hari | |
| Rattle sendiri | Tidak pernah penentu tunggal. Verdict diperiksa, hash biner dikunci | |

## 3. Aturan kunci

- Hanya `ops` yang memegang kunci dompet. `api`, `indexer`, `reporter`, `workbench`, `rattle-forge`, `chain`, dan Vercel tidak memegang satu pun.
- Rahasia lain (`11` §7): `INTERNAL_HMAC_SECRET` di `api` dan `ops`, `PREVIEW_SECRET` di `ops` dan Vercel, dan alamat node milik pemilik, yang bisa berisi API key, di `api`, `indexer`, `reporter`, dan `ops`. Bila salah satu tempat itu bocor, ganti rahasia yang ada di sana. `scripts/railway.mjs variables` memakai lagi nilai yang masih dipegang service lain. Jadi `INTERNAL_HMAC_SECRET` dan `PREVIEW_SECRET` harus dihapus dulu di `api` dan `ops` pada semua environment yang berbagi (`staging` dan `production` berbagi), baru perintah itu membuat yang baru (D-114).
- Setelah canary selesai, Treasury production tidak dipakai lagi.
- Mnemonic uji hanya ada di `rehearsal` dan `staging`.

## 4. Kode kontrak

- Tidak ada owner, `delegatecall`, `selfdestruct`, assembly buatan sendiri, atau upgrade.
- Semua pengiriman token lewat `SafeERC20`.
- Semua perubahan keadaan yang berarti memancarkan event. Galat memakai `custom error`.
- Perubahan pada `contracts/src` setelah gerbang mainnet membatalkan hasil gerbang.

## 5. Batas awal di web

Kontrak tidak punya batas nilai dan tidak bisa dijeda. Karena itu **UI** membatasi pembuatan kunci selama 30 hari pertama di mainnet:

- Maksimal 25 kunci per transaksi.
- Peringatan pada langkah *Review* yang tidak bisa dilewati: `Kireal's lock contract is new. Start with an amount you're comfortable testing.`

Kalimat itu fakta dan tetap tampil sampai pemilik menghapusnya. Agent tidak menghapusnya sendiri. Siapa pun yang memanggil kontrak langsung tidak terikat batas ini.

## 6. Kejujuran

- Kireal **tidak** mengklaim audit. Bila ditanya, jawab apa adanya bahwa belum ada audit pihak ketiga, sampai memang ada.
- Persetujuan deploy mainnet datang dari pemilik dalam bentuk saldo, setelah `/launch` menampilkan hasil setiap pemeriksaan apa adanya.
- Laporan yang `differs` tidak pernah disembunyikan.
- Bila ditemukan kesalahan rumus setelah rilis, terbitkan pemberitahuan di web (`ops notice`), tandai laporan yang terpengaruh (`ops correct`, dengan `--dry-run` lebih dulu untuk melihat berapa laporan yang kena), dan jelaskan besarnya.

## 7. Laporan kerentanan

`SECURITY.md` di repo mengarah ke GitHub private vulnerability reporting. Tanggapan pertama ≤ 72 jam. Jangan menjanjikan hadiah uang.
