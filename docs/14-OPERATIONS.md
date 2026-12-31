# 14 · Operasi

## 1. Alarm

Dikirim ke `ALERT_WEBHOOK_URL` bila ada, dan selalu ke log tingkat `error` serta tabel `alarms` (D-52). Alarm yang menghitung persentase baru menyala dari 3 kegagalan (D-53). Alarm yang sama tentang hal yang sama dikirim lagi paling cepat 15 menit kemudian (D-89). `AUTOPILOT_STOPPED`, `INDEX_GAP`, `JOB_OVERDUE`, dan `SERVICE_DOWN` diulang sekali sehari selama masalahnya masih ada. Pesan yang tidak diterima webhook tidak dihitung, jadi dikirim lagi saat masalahnya diperiksa berikutnya (D-111).

| Alarm | Tingkat | Pemicu |
|---|---|---|
| `ENGINES_DISAGREE` | Kritis | Dua mesin berbeda hasil |
| `CHECK_DIFFERS` | Kritis | Hasil berbeda dari quoter Uniswap |
| `RECOMPUTE_MISMATCH` | Kritis | `recompute-audit` menghitung sebuah laporan dan hasilnya berbeda. Bila separuh laporan atau lebih tidak bisa diunduh, audit gagal tanpa alarm ini, dan `JOB_OVERDUE` menyusul (D-114) |
| `LOCK_DRIFT` | Kritis | Saldo token < `lockedOf`, atau database berbeda dari kontrak. Token yang bermasalah hanya disebut sekali, dan baru lagi setelah 24 audit tanpa masalah (D-67, D-111). Juga, paling sering sekali sehari, bila 1.500 permintaan tidak cukup untuk menanyakan semua token |
| `ENGINE_HASH` | Kritis | SHA-256 biner tidak cocok saat mulai |
| `INDEX_GAP` | Kritis | `index-check` menemukan pool v4 yang hilang, berlebih, atau berbeda dari sumber B (D-103), atau laporan yang pencatat pertamanya di database berbeda dari `KirealReports` (D-111) |
| `SOURCES_DISAGREE` | Tinggi | > 5% laporan dalam 1 jam |
| `REPORT_FAILURES` | Tinggi | > 20% laporan gagal dalam 1 jam |
| `INDEXER_LAG` | Tinggi | Sebagian indeks berhenti maju atau tertinggal > 5 menit, atau belum pernah dibaca. Umur bloknya dihitung dari jam. Juga bila sumber A tertinggal > 2 menit dari sumber B, karena itu lebih cepat terlihat dan bukan salah indexer. Sendiri-sendiri untuk setiap bagian |
| `DATABASE_FULL` | Tinggi | Database memakai > 70% volume (D-53) |
| `NEW_FEE_TIER` | Tinggi | Uniswap v3 mengaktifkan tingkat fee yang belum dikenal (D-53) |
| `AUTOPILOT_STOPPED` | Tinggi | Autopilot berhenti dengan `needs_agent` (§5) |
| `SERVICE_DOWN` | Tinggi | `api`, `indexer`, `reporter`, atau database tidak ada dalam tiga kali periksa berturut-turut, sekali tiap 5 menit, jadi 10–15 menit setelah `api` atau database hilang (D-104), dan 12,5–18 menit untuk `indexer` dan `reporter`, karena detaknya baru dianggap berhenti setelah 3 menit (D-114). `ops` mengingatnya di `/data/watch.json`, juga selagi database tidak menjawab dan `ops` terus dimulai ulang |
| `JOB_OVERDUE` | Tinggi | Job rutin di `ops` tidak lulus terlalu lama (`06` §5) |
| `BACKUP_FAILED` | Sedang | `backup` atau `restore-test` gagal. Selama volume tidak punya ruang untuk salinan kedua, alarm ini datang setiap jam |

## 2. Penanganan insiden

**`ENGINES_DISAGREE` atau `CHECK_DIFFERS`**
1. Ambil snapshotnya. Untuk laporan yang gagal: `ops failure-snapshot latest`, atau dengan nomor dari log, lalu `node scripts/ops.mjs <environment> --get snapshots <folder>`. Kegagalan disimpan 30 hari. Untuk laporan yang terbit: `/v1/reports/<hash>/snapshot`.
2. Bandingkan kedua mesin, `@uniswap/v3-sdk`, dan `KirealMath` atas snapshot itu: `node scripts/wb.mjs --dirty=<folder>/<nomor>.snapshot "node packages/engine/parity/snapshot.ts <folder>/<nomor>.snapshot"`. Perintah itu menjual ke setiap pool satu per satu, untuk setiap ukuran, dan menyebut selisih yang pertama. Kode akhirnya 0 bila tidak ada selisih, 1 bila ada, dan 70 bila perbandingannya sendiri gagal, yang tidak mengatakan apa pun tentang kedua mesin. Pool dengan hook yang ikut menentukan harga dilewati, karena hanya quoter Uniswap yang bisa menghitungnya.
3. Perkecil sampai pool dan jumlah terkecil yang masih berbeda. Tambahkan ke vektor uji.
4. Perbaiki, jalankan semua uji kesamaan dan `reports-live`, lalu rilis.
5. Bila laporan yang sudah terbit terpengaruh, ikuti `13` §6.

**`LOCK_DRIFT`**
1. Pastikan bukan token rebasing atau pembekuan.
2. Bila benar bug kontrak: pasang pemberitahuan di web (`ops notice "<teks>"`), matikan pembuatan kunci di UI (`ops locks-pause`), jelaskan token mana yang terpengaruh. Kontrak tidak bisa dijeda. Situs menampilkan keduanya dalam semenit. Kembali seperti semula dengan `ops notice --clear` dan `ops locks-resume`.
3. Pemegang kunci yang sudah matang sebagian disarankan mencairkan. Sediakan tautan langsung.

**`INDEX_GAP`**
1. Alarm menyebut berapa pool yang hilang, berlebih, atau berbeda, di blok mana, dan tiga contohnya. Laporan token yang pool-nya hilang tidak lengkap, dan halamannya tidak tahu itu. Bila alarmnya menyebut `anchors`, contohnya adalah hash laporan yang pencatat pertamanya salah atau hilang.
2. Baca ulang alirannya dari awal, seperti di bagian "Database rusak atau hilang" langkah 4, dengan `stream = 'v4-pools'`, atau `stream = 'reports'` untuk `anchors`.
3. Jalankan `ops index-check` lagi. Yang sudah benar hilang dari hitungannya. Bila isi alirannya berubah, pemeriksaan pool juga mulai lagi dari blok pertama dengan sendirinya. Di mainnet itu butuh sekitar 3 hari, dan `percent` di ringkasannya menyebut sampai di mana.
4. Bila yang sama hilang lagi, node pertama di `RPC_URLS_A` menyembunyikan event. Tukar urutannya, lalu ulangi langkah 2.

**`SERVICE_DOWN`:** lihat status dan log service itu (`node scripts/railway.mjs status`, `railway logs --service <nama> --environment <env>`), lalu mulai ulang. Bila databasenya yang tidak menjawab, alarm ini hanya sampai ke log dan webhook.

**`JOB_OVERDUE`:** cari galat job itu di log `ops`, lalu jalankan sendiri dengan `node scripts/ops.mjs <environment> <nama job>`. Bila log-nya tidak menyebut apa pun, job sebelumnya mungkin macet. Mulai ulang `ops`.

**RPC bermasalah:** pindah ke cadangan, turunkan jumlah pekerjaan bersamaan (`REPORT_CONCURRENCY` di `reporter`, bawaan 4), tampilkan keadaan di `/status`.

**`DATABASE_FULL`:** laporan baru berhenti sendiri di 90%, dan indexer di 95% termasuk log Postgres sendiri (`The database's volume is almost full` di log-nya, D-110). Yang sudah ada tetap bisa dibaca. Perbesar volume, lalu naikkan `DATABASE_VOLUME_BYTES` di `api`, `indexer`, `reporter`, dan `ops`. Paket Hobby memberi paling banyak 5 GB per volume (D-23), jadi pemilik harus menaikkan paket Railway lebih dulu. Baris `reports` tidak boleh dihapus (`06` §2).

Bila `lock_events` yang memenuhinya, seseorang sengaja menawarkan kunci yang sama berulang kali (`KNOWN_LIMITS.md`). Tawaran yang sudah diganti hanya bagian dari riwayat di halaman kunci itu, jadi dalam keadaan darurat boleh dibuang dengan `psql` di container `Postgres`:

```sql
begin;
lock table lock_events in access exclusive mode;
create temporary table kept on commit drop as
  select e.* from lock_events e
  join (
    select lock_id, max(array[block_number, log_index]) filter (where kind <> 'released') as newest
    from lock_events group by lock_id
  ) l on l.lock_id = e.lock_id
  where e.kind <> 'offered' or array[e.block_number, e.log_index] = l.newest;
truncate lock_events;
insert into lock_events select * from kept;
commit;
```

Sesudahnya `ops index-rebuild` menyebut aliran `locks` berbeda. Itu benar, karena chain masih menyimpan semuanya.

**`INDEXER_LAG`:** alarmnya menyebut bagian dan alasannya. Bila sumber A yang tertinggal, tukar urutan `RPC_URLS_A`. Bila satu bagian berhenti maju, sebabnya ada di log `indexer`:
- `The database's volume is almost full`: lihat `DATABASE_FULL`.
- `Events of block N are missing`, berulang selama beberapa menit: semua node di `RPC_URLS_A` menyangkal event yang pernah diberikan salah satunya. Periksa blok itu di explorer. Bila event-nya memang tidak ada, mulai ulang `indexer`: ia lalu melupakan jawaban lama dan membaca ulang semua blok yang belum final.
- `Lock N is missing`, berulang: tidak ada node di sana yang memberikan kunci itu. Tambahkan node lain ke `RPC_URLS_A`.

**`NEW_FEE_TIER`:** tambahkan tingkat fee itu ke `KNOWN_FEES` di `packages/chain/src/pools-v3.ts` dan ujinya. Daftar itu ikut dibangun ke setiap bagian yang membaca pool, jadi deploy ulang `reporter`, `api`, `indexer`, dan situs, lalu terbitkan versi baru CLI. Bila hanya `reporter` yang diperbarui, `Check the inputs too` dan `kireal check` menyebut laporan yang benar sebagai berbeda. Sampai saat itu, laporan tidak melihat pool dengan fee tersebut.

**Database rusak atau hilang**
1. Kunci dan catatan ada di chain, jadi tidak pernah hilang. Yang hanya ada di database adalah laporan dan pengaturan. Yang lebih baru dari backup terakhir, jadi paling banyak satu hari, tidak bisa dikembalikan.
2. Setel `OPS_COMMAND=idle` di `ops` dan deploy ulang, lalu hentikan `api`, `indexer`, dan `reporter`. Dengan `idle`, container tetap hidup tanpa database. Autopilot akan berhenti sendiri tanpa skema dan memutus sesi SSH bersama pemulihannya, atau mulai menulis ke tabel yang belum lengkap. `api` akan membuat tabelnya sendiri, dan `pg_restore` lalu gagal.
   Di container `ops` (`railway ssh --service ops --environment <env>`) pilih folder terbaru di `/data/backups`.
3. Pulihkan ke database kosong: `pg_restore --exit-on-error --no-owner --no-privileges --dbname "$DATABASE_URL" /data/backups/<nama>/database.dump`. Perintah `restore-test` melakukan hal yang sama ke database sementara setiap hari dan membandingkan isinya.
4. Nyalakan lagi ketiga service, `api` lebih dulu, dan kembalikan `OPS_COMMAND=autopilot`. `indexer` melanjutkan dari kursor yang ikut dipulihkan, setua apa pun backup itu. **Berubah (D-82):** `ops index-rebuild` tidak mengubah database. Ia membaca pool, kunci, dan catatan dari chain ke database sementara, lalu menyebut aliran mana yang berbeda. Untuk membaca ulang satu aliran dari awal: hentikan `indexer`, jalankan `update chain_cursors set next_block = first_block, head_block = first_block - 1 where stream = '<aliran>'` dengan `psql` di container `Postgres` (`railway ssh --service Postgres --environment <env>`), lalu nyalakan lagi. Isinya diganti sedikit demi sedikit, dan situs tetap jalan.
5. Jalankan `ops lock-audit` dan `ops recompute-audit`.

Langkah 2 sampai 5 bisa dicoba tanpa risiko dengan `scripts/try-restore.mjs` di sistem sementara (D-85). Skrip itu benar-benar menghapus database, memulihkannya, dan membandingkan isinya: 105 kunci yang belum dikenal backup terbaca lagi dari chain, dan laporan yang ada di backup kembali byte demi byte.

**Kireal berhenti beroperasi**
1. Umumkan minimal 60 hari sebelumnya.
2. Terbitkan arsip laporan dan CLI di GitHub Release.
3. Kunci tetap berjalan tanpa Kireal. Panduan pencairan lewat explorer tetap daring selama mungkin.

## 3. Rutin

| Kapan | Apa |
|---|---|
| Mingguan | Tinjau kegagalan laporan, waktu median, biaya RPC dan Railway |
| Bulanan | Uji pemulihan backup di `staging`, perbarui dependensi yang punya celah. **Berubah:** pemulihan diuji sendiri setiap hari (`restore-test`), dan seluruh langkahnya bisa dicoba dengan `scripts/try-restore.mjs` |
| Tiap rilis mesin | Semua uji kesamaan, perbarui `engine/release.json`, catat verdict |
| Uniswap merilis versi baru | Laporan lama tetap. Dukungan baru lewat `kind` baru dan versi berkas baru |

## 4. Rilis

1. Commit dan push. `node scripts/wb.mjs "pnpm run check"` harus hijau.
2. Deploy ke `rehearsal` (`PROGRESS.md` menyebut perintahnya), lalu `acceptance all`. Untuk perubahan mesin, reporter, atau kontrak: tiga kali berturut-turut, ditambah `faults`.
3. Beri tag `run-<n>-rc<m>`, lalu deploy tag itu ke `staging` dan `production`. `api` selalu lebih dulu karena hanya `api` yang menjalankan migrasi.
4. Selama gerbang mainnet belum lulus, bukti harus dari commit yang sama. `ops evidence` mencetaknya dari `ops_runs`: di `rehearsal` setelah `acceptance all` yang ketiga dan sebelum yang berikutnya, dan di `production` untuk butir `live`. Gabungkan keduanya dengan butir `contracts` dan `review` di satu berkas `reports/….json`, push ke `main`, lalu jalankan `gate-evidence` di `staging` dengan alamat berkas itu di `raw.githubusercontent.com`, dengan commit lengkap di dalamnya. GitHub butuh sampai 5 menit sebelum menyajikannya. Setelah kontrak mainnet ada, versi baru tidak menyentuh kontrak.
5. Mundur: deploy tag sebelumnya. Migrasi hanya menambah, melonggarkan (tipe yang lebih besar, syarat yang menerima lebih banyak), mengganti indeks, atau menghapus kolom dan tabel yang sudah tidak dipakai oleh versi yang sedang berjalan, jadi versi sebelumnya tetap bisa membaca database (D-114).

## 5. Bila autopilot berhenti

Keadaan `needs_agent` selalu aman: tidak ada transaksi baru yang dikirim. Pemilik membuka folder proyek dengan agent dan menempel isi `PROMPT.md`. Agent membaca `/v1/launch` dan log `ops`, memperbaiki penyebabnya, membuktikannya di `rehearsal`, lalu membuat tag baru dan men-deploy-nya. Versi baru memulai lagi langkah yang gagal dengan sendirinya. Hanya bila versinya tetap sama, langkah itu disetel ulang dengan `ops launch-reset <langkah>` (`ops status` menyebut langkahnya, D-114). Alamat dan transaksi kontrak yang sudah ada tetap diingat. Bila yang berubah adalah kontrak, S3, S9, S10, dan S11 diulang, dan Treasury baru dibuat bila nonce-nya sudah terpakai.
