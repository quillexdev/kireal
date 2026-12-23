# 15 · Satu pengerjaan utuh

## 1. Bentuk pengerjaan

```mermaid
flowchart LR
  subgraph RUN["Run 1: agent, tanpa henti"]
    S0[S0 Fondasi] --> S1[S1 Workbench dan fakta chain] --> S2[S2 Mesin] --> S3[S3 Kontrak]
    S3 --> S4[S4 Mesin kedua] --> S5[S5 Data dan indexer] --> S6[S6 Reporter]
    S6 --> S7[S7 API] --> S8[S8 Web] --> S9[S9 Rehearsal] --> S10[S10 Gangguan dan muatan]
    S10 --> S11[S11 Tinjauan menyeluruh] --> S12[S12 Staging siap, production terbuka] --> S13[S13 Tutup]
  end
  S13 --> F1((Saldo testnet<br/>dari pemilik))
  F1 --> AP1[Autopilot testnet T1–T8]
  AP1 --> F2((Saldo mainnet<br/>dari pemilik))
  F2 --> AP2[Autopilot mainnet M1–M5]
```

- **Run 1** dikerjakan agent dari awal sampai akhir. Tidak ada titik tunggu ke pemilik.
- Di akhir Run 1, situs production **sudah terbuka** untuk laporan, dengan data mainnet sungguhan. Yang menunggu kontrak hanya Locks dan Anchor.
- **Autopilot** adalah program di Railway (`services/ops`), bukan agent. Ditulis dan diuji selama Run 1.

## 2. Pemeriksaan awal (S0, menit pertama)

```
gh auth status · railway whoami · railway ssh keys list · vercel whoami · node -v · pnpm -v · git --version
```

Bila sebuah login tidak ada: tulis **satu baris** di `PROGRESS.md` dan di keluaran berisi perintah yang kurang, cek ulang setiap 5 menit, dan **sementara itu tetap menulis kode** S2–S8. Bila SSH tidak tersedia, pakai jalur cadangan §6.

Baca `owner.env` bila ada. Nilai kosong berarti tidak tersedia, bukan alasan bertanya.

## 3. Langkah

Setiap langkah punya **gerbang** yang harus lulus sebelum langkah berikutnya. Gerbang dijalankan di `workbench` atau `ops`.

### S0 · Fondasi
Baca: `AGENTS`, `15`, `02`, `17` §1–§2.
- `.gitattributes`, `.gitignore`, lisensi, NOTICE, SECURITY.md, README publik (Inggris). Pindahkan README ini ke `docs/00-OVERVIEW.md` sebelum menulis README publik, dan perbaiki tautannya. `PROMPT.md` tetap di akar.
- Monorepo, versi terkunci, lockfile.
- Repo GitHub, project Railway dengan tiga environment dan Postgres, tiga project Vercel.

**Gerbang:** repo publik terbuka, semua project terlihat dari CLI, tidak ada workflow CI.

### S1 · Workbench dan fakta chain
Baca: `11` §3, `05` §4, `10`.
- `workbench` hidup dan mengembalikan kode keluar yang benar. Uji dengan perintah yang sengaja gagal.
- Mulai `rattle-forge` di latar belakang.
- `ops preflight-rpc`, lalu pilih RPC A dan B.
- Verifikasi setiap alamat di `10` §1–§2 beserta hubungan antar-kontraknya. Cari Uniswap resmi di testnet.

**Gerbang:** `reports/run-1/S1.md` memuat tabel RPC dan hasil verifikasi alamat.

### S2 · Mesin
Baca: `04`, `17` §3.
- `packages/engine` dan perintah `recompute` dan `math` di `packages/cli`.

**Gerbang:** vektor S1–S7, semua fungsi tunggal, dan semua galat identik; perbandingan dengan `@uniswap/v3-sdk` diulang (128.000 rumus, 3.000 pool beserta penjualan lanjutannya) tanpa selisih; 10.000 snapshot acak; sifat C1–C3 dan V1–V2; bundel browser tidak mengimpor modul Node.

### S3 · Kontrak
Baca: `03`, `13`, `17` §4.
**Gerbang:** `forge build` tanpa peringatan yang belum dijelaskan; unit, fuzz 10.000, invariant 256 × 100; `MathParity` dan `PoolParity` 0 selisih; cakupan `KirealLocks` dan `KirealReports` 100%; Slither tanpa temuan *high*/*medium* terbuka; 15 mutasi tertangkap; ABI cocok dengan `17` §4; tidak ada kode BUSL di bytecode.

### S4 · Mesin kedua
Baca: `05`.
- `engine/rust` lengkap. Bila `rattle-forge` sudah menghasilkan toolchain: L1, lalu L2. Bila belum, lanjut dan periksa lagi di awal setiap langkah.

**Gerbang:** `05` §8 lulus untuk mesin yang akan dipakai reporter.

### S5 · Data dan indexer
Baca: `06` §1–§3, `17` §5.
- Jalankan `create-wallets.mjs` untuk ketiga lingkungan, hitung semua alamat, pasang variabel.
- Nyalakan `chain`, `ops contracts-deploy`, lalu `ops infra-deploy` di `rehearsal`.
- Deploy `postgres`, `api`, dan `indexer` di `production` dengan `siteOpen = false`, supaya pengindeksan pool v4 mainnet mulai sekarang. Datanya dipakai terus sampai rilis.
- Putuskan pembaca curve (`06` §3.4).

**Gerbang:** migrasi maju dari nol; membangun ulang database dari chain memberi isi yang sama.

### S6 · Reporter
Baca: `06` §4–§6.
**Gerbang:** R1–R17 lulus di `rehearsal`, dan 5 token mainnet dibaca dari `workbench` cocok dengan quoter. Menemukan masalah chain asli di sini jauh lebih murah daripada di S12.

### S7 · API
Baca: `07`.
**Gerbang:** setiap endpoint diuji untuk sukses, tidak ditemukan, masukan salah, dan batas laju; skema OpenAPI valid; respons cocok dengan skema Zod.

### S8 · Web
Baca: `08`, `09`.
**Gerbang:** W1–W16 lulus di `rehearsal`. Setiap tangkapan layar **dibuka dan dilihat**, lalu diperbaiki sampai `09` §9 terpenuhi.

### S9 · Gladi penuh
Baca: `12`.
**Gerbang:** `ops acceptance all` lulus tiga kali berturut-turut dari keadaan kosong, tanpa mengubah kode di antaranya.

### S10 · Gangguan dan muatan
**Gerbang:** F1–F9 lulus, dan snapshot terberat selesai dalam batas `05` §8.

### S11 · Tinjauan menyeluruh
Kerjakan sebagai peninjau yang belum pernah melihat kodenya. Pakai subagent baru bila alat Anda mendukung. Bila tidak, baca ulang dari berkas, bukan dari ingatan.

1. **Kontrak:** jawab setiap pertanyaan `03` §10 dengan bukti. Coba mencuri, mengunci, dan menggandakan token.
2. **Kesesuaian:** untuk setiap pernyataan di `01`–`14`, cari buktinya di kode atau di layar. Tulis matriks `reports/run-1/TRACE.md`: pernyataan, bukti, status.
3. **Angka:** pilih 10 laporan dan telusuri satu angka di masing-masing dengan tangan, dari chain sampai layar.
4. **Isi:** suite `content`, lalu baca semua teks sebagai orang yang tidak paham kripto.
5. **Pengalaman pertama:** jalani setiap fitur di `01` §5 di ponsel dan desktop.
6. **Rahasia:** pindai riwayat git, log, dan bundel.

Perbaiki semua temuan, ulangi gerbang yang terpengaruh, lalu **ulangi S11 sampai satu putaran penuh tidak menghasilkan temuan baru.**

**Gerbang:** `TRACE.md` 100% terisi, tanpa baris "tidak sesuai" yang belum masuk `KNOWN_LIMITS.md`.

### S12 · Staging siap, production terbuka
Baca: `10` §6–§7, `11`.
- Tag `run-1-rcN`. Deploy semua service `staging` dan `production` dari tag itu, dengan dompet dan alamat dari S5.
- Jalankan `reports-live` di production (`12` §4). Setelah lulus: `ops open-site`.
- Autopilot menyala di kedua environment, dalam keadaan `waiting_for_funds` dan `locked`.

**Gerbang:** semua `/readyz` hijau; `reports-live` lulus; W15 lulus di production; `/launch` staging menampilkan alamat, jumlah, dan status yang benar. Alamatnya diturunkan ulang dari kunci di `ops` dan harus sama.

### S13 · Tutup
- `reports/run-1/FINAL.md`, `KNOWN_LIMITS.md`, `PROGRESS.md` akhir.
- Hentikan `workbench`, `rattle-forge`, dan semua service `rehearsal` (setel tanpa replika, jangan dihapus).
- Kirim pesan penutup §8.

## 4. Run Definition of Done

- [ ] S0–S12: semua gerbang lulus untuk **commit yang sama** dengan tag rilis
- [ ] `ops acceptance all` lulus 3× berturut-turut di `rehearsal`
- [ ] `reports-live` lulus: 60 token mainnet, tanpa satu pun selisih dari quoter
- [ ] Situs production terbuka untuk umum, laporan bekerja dengan data mainnet, tanpa data contoh
- [ ] Locks dan Anchor siap, tertutup rapi, dan akan menyala sendiri
- [ ] Service staging dan production sehat
- [ ] Autopilot testnet menunggu saldo, alamat dan jumlahnya tampil di `/launch`
- [ ] Autopilot mainnet terkunci sampai gerbang lulus
- [ ] Putaran S11 terakhir tanpa temuan baru
- [ ] Tidak ada `TODO`, stub, tautan mati, atau rahasia
- [ ] `KNOWN_LIMITS.md` jujur, dan UI tidak menjanjikan apa pun yang ada di sana

**Yang tersisa bagi pemilik:** mengirim ETH testnet.

## 5. Autopilot

Mesin keadaan di `ops`. Setiap langkah idempoten, disimpan di tabel `launch_steps`, dan dilanjutkan setelah restart.

**Testnet**

| ID | Langkah | Gagal |
|---|---|---|
| T1 | Tunggu saldo Treasury ≥ kebutuhan. Cek tiap 60 detik. **Berubah:** halaman meminta tiga kali biayanya, dan autopilot mulai dari dua kali (D-105) | Terus menunggu |
| T2 | Simulasikan, lalu deploy tiga kontrak di nonce 0, 1, 2 | `needs_agent` |
| T3 | Cek pasca-deploy (`11` §8) | `needs_agent` |
| T4 | Bila Uniswap resmi tidak ada: danai TestInfra, pasang infrastruktur dan pool uji | Ulangi 5× |
| T5 | Verifikasi sumber di explorer | Ulangi 10× dalam 24 jam, tidak menahan T6. **Berubah:** sesudahnya diulang sekali sehari sampai berhasil, dan tidak menahan gerbang |
| T6 | Suite `reports`, `locks`, `api`, `web`, `content`. **Berubah:** sebelum setiap suite, sisa di dompet uji dikumpulkan ke Treasury | Ulangi 2×, lalu `needs_agent` |
| T7 | Pengamatan 24 jam: `lock-audit` tiap jam, kunci uji dicairkan sampai selesai. **Berubah:** gagal juga bila kontrak memegang kurang dari utangnya untuk token kunci uji itu | `needs_agent` |
| T8 | Gerbang mainnet (`12` §7) | Tampilkan butir yang gagal |

**Mainnet**

| ID | Langkah | Gagal |
|---|---|---|
| M1 | Tunggu gerbang T8 lulus untuk commit yang sama. Baru setelah itu `/launch` menampilkan alamat mainnet. **Berubah:** langkah ini juga mengulang `reports-live`, dan menyebut alasannya selama menunggu | Terus menunggu. Hanya laporan yang salah, saat kedua node sepakat, yang dihitung gagal |
| M2 | Tunggu saldo. Saldo dari pemilik adalah persetujuan deploy | Terus menunggu |
| M3 | Deploy tiga kontrak, cek, verifikasi. **Berubah:** Locks tidak terbuka sebelum sumbernya terbit, jadi di sini verifikasi yang gagal 10× adalah kegagalan | `needs_agent` |
| M4 | Canary (`12` §7) | `needs_agent`, Locks tetap tertutup |
| M5 | Buka Locks dan Anchor di production, jalankan suite production | |

Pada M3, kontrak sudah ada tetapi UI Locks dan Anchor baru terbuka setelah M4 lulus, lewat `settings.locks_open`. Selama M4, suite canary membukanya dengan cookie bertanda tangan `PREVIEW_SECRET`.

`needs_agent` berarti autopilot berhenti dengan aman, dan `/launch` menampilkan: `This step needs attention. Open the project with your coding agent and paste PROMPT.md.`

## 6. Cadangan resmi

| Hambatan | Lakukan |
|---|---|
| `railway ssh` tidak bisa dipakai | Jalankan pemeriksaan lewat `ops` dengan `OPS_COMMAND`, baca hasil dari log. Setiap deployment menjalankannya tepat sekali, juga bila container-nya dimulai ulang (D-97). Setelah itu kembalikan ke `autopilot`, atau `idle` di `rehearsal` |
| Nama repo atau project terpakai | Tambahkan `-app`, lalu `-hq` |
| Environment tidak bisa dibuat lewat CLI | Railway GraphQL API dengan token login. Bila tetap gagal, buat tiga project terpisah |
| *Root directory* Vercel tidak bisa disetel lewat CLI | Vercel REST API `PATCH /v9/projects/{id}` dengan `rootDirectory` |
| Dua paket tidak cocok | Turunkan yang lebih baru satu versi minor, lalu mayor. Catat |
| TypeScript 7 bermasalah dengan alat lain | 5.9.3 |
| Kontrak gagal kompilasi | Perbaiki tulisan, pertahankan perilaku dan ABI |
| Build uji gagal karena versi compiler Uniswap | Jangan kompilasi source-nya. Pakai artefak resmi (`03` §8) |
| Foundry tidak menemukan paket di balik symlink pnpm | `nodeLinker: hoisted` di `pnpm-workspace.yaml` (D-21) |
| Stack too deep | Pecah ke fungsi internal, baru `via_ir = true` |
| Toolchain Rattle gagal | L0 (`05` §3). Ini hasil yang sah, bukan kegagalan |
| Mesin berbeda dari quoter pada jenis pool tertentu | Cari penyebabnya lewat §2 di `14`. Jenis pool boleh dipindahkan ke jalur kuotasi **hanya** bila penyebabnya terbukti di source kontraknya dan cirinya bisa dibaca di chain, misalnya bit hook. Tidak pernah menurut alamat token atau pool, dan tidak pernah sekadar agar uji lulus. Jelaskan di `/docs` |
| Indeks pool v4 mainnet belum selesai di S12 | Laporan tetap dibuka dengan keterangan persentase. `reports-live` memakai pool yang sudah terindeks |
| RPC B mainnet tidak memadai | `sources: 1` dengan keterangan. Gerbang mainnet menahan sendiri |
| Explorer mati | Lewati verifikasi, ulangi terjadwal |
| Lighthouse kurang dari target | Perbaiki sampai 3 putaran, lalu catat angka sebenarnya |
| Batas laju atau gangguan penyedia | Tunggu dengan jeda naik sambil mengerjakan langkah lain |
| Konteks agent hampir penuh | Perbarui `PROGRESS.md`, commit, lanjutkan dari sana |

## 7. Urutan kerja di dalam modul

1. Tulis tipe dan antarmuka dari `17`.
2. Tulis implementasi, lalu uji, termasuk kasus gagal.
3. Baca ulang diff seperti peninjau. Cari: `await` yang hilang, `number` untuk nilai token, pembulatan ke arah yang salah, urutan tak pasti, galat yang ditelan, data dari blok berbeda.
4. Commit, push, jalankan pemeriksaan di `workbench`.
5. Perbaiki sampai hijau. Perbarui `PROGRESS.md`.

## 8. Pesan penutup

Satu pesan, bahasa Indonesia, tanpa jargon:

> **Kireal selesai dibangun, dan laporannya sudah bisa dipakai umum.**
> - Web: {url}
> - Web staging: {url}
> - Repo: {url}
> - Pengujian: {n} dari {n} lulus, termasuk {n} token mainnet yang dicocokkan dengan Uniswap. Rincian: {tautan FINAL.md}
> - Mesin kedua: {Rust | Rattle, bukti memori | Rattle, bukti rumus}
> - Batasan yang masih ada: {daftar singkat dari KNOWN_LIMITS.md, atau "tidak ada"}
>
> **Yang tersisa untuk Anda:** kirim **{jumlah} ETH testnet** ke `{alamat}` di jaringan Robinhood Chain Testnet (46630). Setelah itu kontrak ter-deploy dan teruji sendiri. Pantau di {url}/launch.
>
> Simpan berkas di `.secrets/` ke dua tempat berbeda, lalu hapus dari komputer ini.
