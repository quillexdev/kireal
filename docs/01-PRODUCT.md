# 01 · Produk

## 1. Masalah

Kapitalisasi pasar mengalikan harga terakhir dengan jumlah token, seolah semua orang bisa menjual di harga itu. Di pool on-chain, setiap penjualan menurunkan harga. Token dengan "nilai pasar" jutaan dolar bisa saja hanya mampu membayar sebagian kecilnya.

Orang yang ingin tahu angka sebenarnya menghadapi tiga hambatan:

1. Quoter menjawab satu jumlah di satu pool, bukan gambaran penuhnya.
2. Alat analisis menampilkan perkiraan yang tidak bisa diperiksa ulang.
3. Token yang akan cair (*unlock*) hampir tidak pernah dihubungkan dengan kemampuan pool menyerapnya.

Sudah ada pihak yang membahas likuiditas keluar di chain ini, misalnya Stalkchain dan beberapa alat simulasi jual. Pembeda Kireal: **laporan lengkap pada satu blok, dihitung persis seperti Uniswap, dan bisa dihitung ulang siapa saja di browser.**

## 2. Kalimat produk

- Judul: **"See what a token can actually be sold for."**
- Penjelas: `Market cap assumes everyone sells at the last price. Kireal works out what the pools would really pay.`

## 3. Pengguna

| Peran | Tujuan |
|---|---|
| **Pemegang dan calon pembeli** | Tahu berapa yang bisa keluar, sebelum masuk |
| **Tim proyek** | Menunjukkan likuiditas dan jadwal pencairan yang bisa diperiksa. Mengunci token tim |
| **Analis dan media** | Mengutip angka dengan tautan permanen yang bisa dihitung ulang |
| **Developer** | Memakai rumus dan API yang sama dengan kontrak Uniswap |

## 4. Istilah (konsisten di UI)

| UI (Inggris) | Arti |
|---|---|
| **Face value** | Pasokan yang bisa dijual × harga sekarang |
| **Exit value** | Hasil bila dijual ke pool yang ada |
| **Exit ratio** | Exit value ÷ face value |
| **Sellable supply** | Pasokan di luar burn, pool, dan kunci yang belum matang |
| **Report** | Hasil hitung untuk satu token, satu aset lawan, satu blok |
| **Snapshot** | Semua masukan laporan |
| **Lock** | Token yang dikunci dengan jadwal tetap |
| **Chain check** | Perbandingan dengan quoter Uniswap di blok yang sama |

Jangan memakai "guaranteed", "safe", "scam", "rug", "buy", "sell now", "undervalued", atau skor dan peringkat token. Kireal menampilkan angka, bukan penilaian. **Berubah:** "buy" dan "sell now" dilarang sebagai ajakan, tetapi boleh menyebut sebuah transaksi, misalnya `Add a buy` di Curve lab (D-87).

## 5. Fitur v1

### F1 · Exit report
Tempel alamat token. Dalam hitungan detik muncul face value, exit value untuk delapan ukuran, rute per pool, dan pasokan yang dikecualikan.

### F2 · Permanent report
Setiap laporan punya tautan tetap dari hash-nya. Tombol **Recompute** menghitung ulang di browser.

### F3 · Chain check
Setiap angka mesin dicocokkan dengan quoter Uniswap di blok yang sama. Hasilnya ditampilkan apa adanya: cocok, berbeda, atau tidak bisa diperiksa.

### F4 · Anchor
Siapa saja bisa mencatat hash laporan di chain sebagai bukti bahwa laporan itu ada pada waktu itu.

### F5 · Locks
Mengunci token dengan jadwal linear dan cliff yang tidak bisa diubah siapa pun. Bisa banyak penerima sekaligus. Ada halaman publik per kunci dan tombol pencairan.

### F6 · Unlock pressure
Halaman token menampilkan pencairan 90 hari ke depan dan berapa yang akan didapat bila dijual ke pool hari ini.

### F7 · Curve lab
Merancang curve peluncuran: harga awal, titik jual, fee, hasil setiap pembelian dan penjualan, dan cadangan bila semua orang keluar.

### F8 · Vesting lab
Merancang jadwal untuk banyak penerima, melihat grafik pasokan cair, mengekspor CSV, lalu mengubahnya menjadi kunci sungguhan.

### F9 · Math explorer
Setiap rumus mesin bisa dicoba. Hasil browser ditampilkan bersama hasil kontrak `KirealMath` di chain.

### F10 · Developer access
API publik, CLI, berkas snapshot, ABI, dokumentasi.

### F11 · History
Grafik exit value dan exit ratio dari laporan yang benar-benar pernah dibuat untuk token itu.

### F12 · Status
Kondisi sistem dari pengukuran nyata.

## 6. Yang tidak dibuat di v1

| Tidak dibuat | Alasan |
|---|---|
| Swap atau rekomendasi beli/jual | Kireal alat ukur, bukan tempat transaksi atau penasihat |
| Skor risiko dan label token | Penilaian subjektif, mudah salah dan merugikan orang |
| Deteksi pajak atau larangan transfer | Butuh simulasi per token. Keterbatasannya ditulis jelas di setiap laporan |
| Nilai dalam dolar | Butuh sumber harga lain. Kireal menampilkan ETH dan USDG apa adanya |
| Peluncuran token dari Curve lab | Launchpad sudah banyak |
| Penguncian posisi likuiditas (NFT) | Setelah v1 |
| Token Kireal, poin, biaya | Tidak dibutuhkan produk |
| Pembacaan curve launchpad yang belum pindah ke Uniswap | Hanya bila rumusnya terbukti cocok dengan kontraknya (`06` §3.4) |

## 7. Alur utama

**Pemeriksa:** tempel alamat → laporan → geser ukuran jual → *Recompute* → bagikan tautan.

**Tim:** Vesting lab → susun jadwal → connect → buat kunci → tautkan halaman kunci.

**Beneficiary:** buka halaman kunci → lihat yang sudah cair → *Release*.

## 8. Ukuran keberhasilan

| Metrik | Target 90 hari pertama |
|---|---|
| Laporan dengan chain check cocok, dari yang bisa diperiksa | 100% |
| Laporan yang cocok saat dihitung ulang | 100% |
| Waktu dari tempel alamat sampai laporan tampil (median) | ≤ 8 detik |

**Berubah:** ukuran keempat, laporan yang dibagikan atau dibuka ulang, dihapus (D-86).

## 9. Catatan hukum untuk pemilik

Kireal memberi informasi, bukan nasihat investasi. Teks UI menghindari rekomendasi. Kunci token tetap bisa menyentuh aturan setempat tentang aset digital. Spesifikasi ini bukan nasihat hukum, dan konsultasi sebelum promosi luas disarankan.
