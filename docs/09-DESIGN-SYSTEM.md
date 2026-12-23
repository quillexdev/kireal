# 09 · Sistem desain

## 1. Arah

Dulu nilai koin diuji di kantor penguji logam (*assay office*): koin digoreskan ke batu uji, lalu kadar logam aslinya dibandingkan dengan nilai yang tertulis di mukanya. Kireal melakukan hal yang sama pada token. **Face value** adalah angka di muka koin, **exit value** adalah isinya.

Karakternya seperti lembar hasil uji laboratorium: jelas, dingin, teliti, dengan satu warna goresan yang kuat. Ruang kosong dipakai untuk memberi bobot pada satu angka.

Hindari: hijau dan merah gaya bursa, gradien, koin 3D, angka berpendar, meteran "skor", latar hitam dengan neon, dan deretan kartu ikon seragam.

## 2. Warna

| Token | Terang | Gelap | Pemakaian |
|---|---|---|---|
| `bg` | `#F1F3F6` | `#0E1117` | Latar |
| `surface` | `#FFFFFF` | `#171B24` | Panel, modal. **Berubah:** tabel berdiri di atas `bg` (D-93) |
| `ink` | `#171A21` | `#E8EBF1` | Teks, garis face value |
| `muted` | `#545C6B` | `#A0A9BA` | Teks sekunder |
| `line` | `#D9DEE6` | `#272D39` | Garis hias |
| `line-strong` | `#7D8696` | `#646D7E` | Batas input dan kontrol |
| `streak` | `#8E1B52` | `#F48FBB` | Exit value, aksi utama, tautan |
| `on-streak` | `#FFFFFF` | `#0E1117` | Teks di atas `streak` |
| `ok` | `#0F6E56` | `#63D0AE` | Pemeriksaan yang lolos dan langkah yang selesai. **Berubah:** bukan hanya "Match" dan "Confirmed" (D-93) |
| `warn` | `#7F4F00` | `#F0BE6A` | Chain check sebagian, peringatan |
| `danger` | `#B0271B` | `#FF9C8F` | Tidak cocok, galat |

Kontras sudah dihitung: semua pasangan teks dengan `bg` ≥ 5,5:1, dan `line-strong` dengan `bg` ≥ 3:1. `streak` selalu berarti "yang benar-benar didapat". Pengecualiannya hanya aksi utama, tautan, garis fokus, dan teks yang sedang dipilih; langkah yang berjalan dan bingkai untuk berkas memakai `ink` (D-93). Exit ratio rendah **tidak** diberi warna `danger`. Status selalu disertai kata atau ikon.

Tema mengikuti sistem, dengan pilihan di kaki halaman.

## 3. Huruf

| Peran | Huruf | Catatan |
|---|---|---|
| Judul dan UI | **Instrument Sans** 400/500/600 | Lewat `next/font`, di-host sendiri. **Berubah:** di dalam CSS (D-79) |
| Alamat, hash, isi berkas | **JetBrains Mono** 400/500 | Tidak dipakai untuk label biasa |

Skala: 13 / 15 / 17 / 22 / 30 / 42 / 64 px. Isi 17 px dengan tinggi baris 1,55. Kalimat jawaban 30–42 px, 500, tinggi baris 1,2. Angka memakai `tabular-nums` (dalam kalimat Docs dan halaman teks: lebar alami, D-83). Lebar baca maksimal 66 karakter. Label memakai *sentence case*. **Berubah:** di layar sentuh, huruf dalam kolom isian 16 px (D-81), kecuali di tabel jadwal mulai lebar 1.280 px. Huruf mono di dalam sebuah baris sedikit lebih kecil daripada teks di sekitarnya, karena tampak lebih besar (D-93).

## 4. Ruang dan bentuk

- Kelipatan 4: 4, 8, 12, 16, 24, 32, 48, 72, 120. **Berubah:** ditambah 20, 28, 40, dan 56, serta langkah kecil (2, 6, 10, dan 14) di dalam sebuah komponen (D-93).
- Lebar isi 1.120 px, halaman baca 720 px.
- Sudut 2 px untuk kontrol, 0 untuk panel dan grafik. Bentuk tegas seperti lembar uji.
- Pemisah utama adalah garis dan jarak. Bayangan hanya untuk modal, menu, dan toast, karena ketiganya melayang di atas halaman.
- Halaman tidak dibangun dari deretan kartu.

## 5. Komponen

`Button` (primary, secondary, quiet; sedang memuat; nonaktif dengan alasan), `TokenSearch`, `AddressChip`, `Amount` (maks 6 angka penting, nilai penuh di tooltip, `<0.000001 ETH` untuk nilai sangat kecil), `Ratio`, `Answer`, `FaceAndContent`, `ExitCurve`, `SizeSlider`, `PoolTable`, `CheckTag`, `ScheduleChart`, `ScheduleTable`, `DataTable` (menjadi daftar di < 640 px), `Field`, `Dialog`, `Toast`, `HashCompare`, `StepProgress`, `EmptyState`, `ErrorState`, `Skeleton`, `CodeBlock`, `WalletModal`.

**Berubah:** empat di antaranya punya nama lain di kode: `Ratio` adalah `formatRatio` di mesin, `PoolTable` adalah `Pools`, `Toast` adalah `toast()` dan `Toasts`, dan `WalletModal` terbagi menjadi `wallet/connect.tsx` dan `wallet/wallets.tsx`.

`Ratio`: satu angka desimal di atas 10%, dua angka di bawahnya, `<0.01%` untuk yang lebih kecil. Tidak pernah dibulatkan menjadi `0%`. Tepat seluruhnya ditulis `100%` (D-76).

Tombol menyebut hasilnya: `Create 12 locks`, `Release {amount} {SYMBOL}`. Kata yang sama dipakai di toast.

## 6. Face and Content: elemen khas

Satu gambar yang menjelaskan seluruh produk.

- Bidang besar bergaris tepi `ink` mewakili face value ukuran jual yang dipilih. **Luas** bagian terisi `streak` mewakili exit value, pada skala yang sama. Perbandingan luas = exit ratio.
- Isian berupa **goresan**: sapuan mendatar dengan ujung tidak rata, seperti logam di batu uji. Ujungnya ditentukan `reportHash`, jadi setiap laporan punya bentuk tetap yang berbeda.
- Label langsung di gambar: `Face value {x}` di tepi, `Exit value {y}` di goresan. Bila goresan terlalu kecil, labelnya di luar dengan garis penunjuk.
- Penggeser ukuran jual mengubah kedua luas seketika. **Berubah:** hanya goresan dan kedua label (D-71).
- Bila hasil melebihi face value, goresan memenuhi bidang dan labelnya menyebut angka sebenarnya.
- Bila nilai penuh tidak diketahui, bagian yang tidak diketahui diarsir dengan label `Not quoted`.
- SVG murni, `role="img"` dengan kalimat jawaban sebagai teks alternatif.
- **Saat Recompute:** goresan digambar ulang mengikuti progres nyata, lalu tepi bidang menebal ketika hash cocok.

## 7. Grafik

- Sumbu berlabel aset dan satuan. Garis exit value `streak` 2,5 px, face value `ink` 1,5 px putus-putus.
- Label langsung di ujung garis, tanpa legenda.
- Sumbu ukuran jual memakai skala akar supaya 0,1% dan 100% sama-sama terbaca, dan keterangannya ditulis.
- Arahkan atau fokus: nilai persis. Data yang sama tersedia sebagai tabel.

## 8. Gerak

150–220 ms untuk respons antarmuka. Satu momen utama: goresan saat laporan pertama kali muncul dan saat Recompute. Tidak ada animasi masuk di setiap bagian. `prefers-reduced-motion`: langsung ke keadaan akhir.

## 9. Standar visual saat ditinjau

Sebelum gerbang S8, buka setiap tangkapan layar dan jawab:

1. Apakah kalimat jawaban adalah hal pertama yang dilihat?
2. Apakah orang yang baru datang paham gambarnya dalam lima detik?
3. Adakah teks yang terpotong, bertumpuk, atau menempel ke tepi?
4. Apakah alamat, hash, dan angka 30 digit tetap rapi di 360 px?
5. Apakah `streak` hanya berarti "yang benar-benar didapat" dan aksi utama?
6. Apakah halaman kosong tetap terlihat disengaja?

Ulangi sampai semua jawaban baik di empat lebar dan dua tema.

## 10. Logo

Huruf K dari satu garis tegak (muka koin) dan satu goresan miring yang pecah di ujung. Terbaca di 16 px. Hasil: `mark.svg`, `wordmark.svg`, favicon, ikon 180/192/512, versi satu warna. Buatan sendiri, tidak meniru logo lain.

## 11. Aksesibilitas (WCAG 2.2 AA)

Semua bisa dioperasikan dengan papan tik, termasuk penggeser ukuran (panah, Home, End). Fokus terlihat 2 px `streak` dengan jarak 2 px. Sasaran sentuh ≥ 44 px, di setiap lebar layar, juga untuk tautan yang berdiri sendiri. Tautan di tengah kalimat mengikuti tinggi barisnya. Galat formulir terhubung lewat `aria-describedby`. Progres laporan dan transaksi diumumkan lewat `aria-live="polite"`. Zoom 200% tanpa kehilangan fungsi. `lang="en"`.
