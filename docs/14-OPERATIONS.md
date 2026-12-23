# 14 · Operasi

## 1. Alarm

Dikirim ke `ALERT_WEBHOOK_URL` bila ada, dan selalu ke log tingkat `error` serta tabel `alarms` (D-52). Alarm yang menghitung persentase baru menyala dari 3 kegagalan (D-53).

| Alarm | Tingkat | Pemicu |
|---|---|---|
| `ENGINES_DISAGREE` | Kritis | Dua mesin berbeda hasil |
| `CHECK_DIFFERS` | Kritis | Hasil berbeda dari quoter Uniswap |
| `RECOMPUTE_MISMATCH` | Kritis | `recompute-audit` gagal |
| `LOCK_DRIFT` | Kritis | Saldo token < `lockedOf`, atau database berbeda dari kontrak. Sekali per token (D-67) |
| `ENGINE_HASH` | Kritis | SHA-256 biner tidak cocok saat mulai |
| `SOURCES_DISAGREE` | Tinggi | > 5% laporan dalam 1 jam |
| `REPORT_FAILURES` | Tinggi | > 20% laporan gagal dalam 1 jam |
| `INDEXER_LAG` | Tinggi | > 5 menit |
| `DATABASE_FULL` | Tinggi | Database memakai > 70% volume (D-53) |
| `NEW_FEE_TIER` | Tinggi | Uniswap v3 mengaktifkan tingkat fee yang belum dikenal (D-53) |
| `AUTOPILOT_STOPPED` | Tinggi | Autopilot berhenti dengan `needs_agent` (§5) |
| `BACKUP_FAILED` | Sedang | Backup harian gagal |

## 2. Penanganan insiden

**`ENGINES_DISAGREE` atau `CHECK_DIFFERS`**
1. Ambil snapshot dari `report_failures` atau `reports`.
2. Jalankan kedua mesin, `@uniswap/v3-sdk`, dan `KirealMath` di `workbench` atas snapshot itu.
3. Perkecil sampai pool dan jumlah terkecil yang masih berbeda. Tambahkan ke vektor uji.
4. Perbaiki, jalankan semua uji kesamaan dan `reports-live`, lalu rilis.
5. Bila laporan yang sudah terbit terpengaruh, ikuti `13` §6.

**`LOCK_DRIFT`**
1. Pastikan bukan token rebasing atau pembekuan.
2. Bila benar bug kontrak: pasang pemberitahuan di web, matikan pembuatan kunci di UI, jelaskan token mana yang terpengaruh. Kontrak tidak bisa dijeda.
3. Pemegang kunci yang sudah matang sebagian disarankan mencairkan. Sediakan tautan langsung.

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
4. Nyalakan lagi ketiga service, `api` lebih dulu, dan kembalikan `OPS_COMMAND=autopilot`. `indexer` melanjutkan dari kursor yang ikut dipulihkan, setua apa pun backup itu. **Berubah (D-82):** `ops index-rebuild` tidak mengubah database. Ia membaca pool, kunci, dan catatan dari chain ke database sementara, lalu menyebut aliran mana yang berbeda. Untuk membaca ulang satu aliran dari awal: hentikan `indexer`, jalankan `update chain_cursors set next_block = first_block where stream = '<aliran>'` dengan `psql` di container `Postgres` (`railway ssh --service Postgres --environment <env>`), lalu nyalakan lagi. Isinya diganti sedikit demi sedikit, dan situs tetap jalan.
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
| Bulanan | Uji pemulihan backup di `staging`, perbarui dependensi yang punya celah |
| Tiap rilis mesin | Semua uji kesamaan, perbarui `engine/release.json`, catat verdict |
| Uniswap merilis versi baru | Laporan lama tetap. Dukungan baru lewat `kind` baru dan versi berkas baru |

## 4. Rilis

1. Commit dan push. `node scripts/wb.mjs "pnpm run check"` harus hijau.
2. Deploy ke `rehearsal` (`PROGRESS.md` menyebut perintahnya), lalu `acceptance all`. Untuk perubahan mesin, reporter, atau kontrak: tiga kali berturut-turut, ditambah `faults`.
3. Beri tag `run-<n>-rc<m>`, lalu deploy tag itu ke `staging` dan `production`. `api` selalu lebih dulu karena hanya `api` yang menjalankan migrasi.
4. Selama gerbang mainnet belum lulus, bukti harus dari commit yang sama: jalankan ulang `gate-evidence` di `staging`. Setelah kontrak mainnet ada, versi baru tidak menyentuh kontrak.
5. Mundur: deploy tag sebelumnya. Migrasi hanya menambah, atau menghapus kolom yang sudah tidak dipakai oleh versi yang sedang berjalan, jadi versi sebelumnya tetap bisa membaca database.

## 5. Bila autopilot berhenti

Keadaan `needs_agent` selalu aman: tidak ada transaksi baru yang dikirim. Pemilik membuka folder proyek dengan agent dan menempel isi `PROMPT.md`. Agent membaca `/v1/launch` dan log `ops`, memperbaiki penyebabnya, membuktikannya di `rehearsal`, membuat tag baru, lalu menyetel ulang langkah yang gagal. Bila yang berubah adalah kontrak, S3, S9, S10, dan S11 diulang, dan Treasury baru dibuat bila nonce-nya sudah terpakai.
