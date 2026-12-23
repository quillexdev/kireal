# 05 · Mesin Rattle

> Potongan Rattle dan AnTT di sini ditulis menurut dokumentasi resmi pada commit `3237c14`, tetapi **belum pernah dikompilasi**. Bila sintaksnya ditolak, ikuti compiler dan pertahankan arti kontraknya.

## 1. Peran

`kireal_engine` adalah mesin hitung kedua. Program ini dipakai **reporter** untuk menghitung ulang setiap snapshot. Laporan hanya terbit bila byte-nya sama dengan mesin TypeScript.

- Masukan: `kireal-snapshot,1` lewat stdin.
- Keluaran: `kireal-result,1` lewat stdout. Kode keluar sesuai `04` §9.3.
- Tidak ada jaringan, berkas, waktu, atau rahasia.

**Berubah:** program ini juga punya mode `kireal_engine math` untuk menghitung satu fungsi (D-30). Tingkat yang berjalan sekarang adalah L0, karena paket Railway yang dipakai tidak cukup besar untuk membangun toolchain Rattle (D-23).

Rattle dipilih karena build-nya gagal bila bukti tidak lolos. Overflow dan indeks di luar batas menjadi kewajiban bukti, bukan bug yang ditemukan belakangan.

## 2. Fakta yang membentuk rancangan

Dari README, panduan, dan threat model resmi:

| Fakta | Akibat |
|---|---|
| Hanya menghasilkan executable **x86-64 Linux** | Kontrak tetap Solidity, browser tetap TypeScript |
| Tidak ada rilis biner. Compiler dibangun dari source: **4–6 jam, 12 core, RAM 32 GiB**, rustup | Perlu service khusus `rattle-forge` |
| Pemakaian harian: AVX2 (x86-64-v3), RAM 16 GiB, disk 10 GB, gcc, Bazelisk (Bazel 9.3.1) | Build mesin bisa di Railway Pro |
| Berstatus *research preview*, tidak dipelihara, dan pembuatnya meminta tidak dipakai untuk produksi | Rattle **tidak pernah menjadi satu-satunya penentu**. Mesin TypeScript harus menghasilkan byte yang sama, dan quoter Uniswap menilai keduanya |
| Celah yang diketahui: cache basi, kontrak yang tampak lebih kuat dari isinya, bug front end | Selalu build bersih, kontrak ditinjau, hasil dibandingkan dengan mesin lain |
| FFI menjadi aksioma | Tidak ada FFI |
| Kode total tidak boleh melakukan I/O | Logika di `kireal_core`, I/O di `kireal_engine` |
| `main` yang memakai `println!` harus `#[unconfined]` | Tulis stdout lewat `io::write` seperti program `cat` resmi |

## 3. Tiga tingkat, dan jalur yang tidak memblokir rilis

| Tingkat | Nama | Isi | Teks yang boleh tampil di `/status` dan `/security` |
|---|---|---|---|
| **L0** | `rust` | `engine/rust`, dikompilasi `cargo` | "Second engine: Rust" |
| **L1** | `rattle-safe` | Berkas `.rs` yang sama dikompilasi Rattle dengan bukti aktif | "Second engine: Rattle. Its build proves memory safety." |
| **L2** | `rattle-proved` | Inti ditulis `.rt` dengan kontrak §5 | "Second engine: Rattle. Its build proves the rounding of every price formula, and that a launch curve always keeps enough to pay sellers." |

**Aturan rilis:** L0, L1, dan L2 sama-sama sah untuk rilis, selama lolos semua uji §8.

- `rattle-forge` dimulai di S1, jadi berjalan paralel dengan seluruh Run 1.
- Di awal setiap langkah S4–S11, periksa apakah toolchain sudah jadi. Bila sudah, kerjakan L1 lalu L2.
- Bila sampai S11 selesai toolchain belum ada, atau sebuah bukti macet melewati kotak waktu §4, **Run 1 ditutup dengan tingkat tertinggi yang sudah lolos**. Run 1 tidak menunggu.
- Kode `.rt` yang belum pernah lolos build tidak boleh masuk `main`. Simpan di branch `rattle-wip` dan tulis keadaannya di `KNOWN_LIMITS.md`.
- Naik tingkat setelah rilis hanya mengganti biner reporter. Kontrak dan laporan lama tidak berubah.

Teks di UI selalu mengikuti tingkat yang benar-benar berjalan.

L0 dan L1 memakai source yang sama. `.rs` di Rattle memakai "dialek Rust": overflow dan indeks salah membuat program berhenti, dan build membuktikan tidak ada *undefined behavior*.

## 4. Service `rattle-forge`

Tujuan: menghasilkan toolchain, lalu biner mesin beserta verdict-nya. Satu volume dipasang di `/forge`. **Berubah:** volumenya tidak dipasang, karena bootstrap tidak bisa berjalan di paket ini (D-23).

**Langkah**

1. Catat kemampuan mesin: `nproc`, batas memori cgroup, `/proc/cpuinfo` (wajib `avx2`, `bmi2`, `fma`), ruang disk.
2. Pasang rustup, Bazelisk sebagai `bazel`, gcc, git, Bash ≥ 4.4, coreutils ≥ 8.31. **Berubah:** Bazelisk v1.27.0, dan `forge.sh` memeriksa SHA-256-nya (`e1508323f347ad1465a887bc5d2bfb91cffc232d11e8e997b623227c6b32fb76`) sebelum menjalankannya.
3. Clone `anthropics/rattle` dan checkout commit `3237c1496bb7566637d2bacf51c67d8c984d4e56`. Cocokkan hash penuh.
4. `(cd antt && rustup target add x86_64-unknown-linux-musl)` lalu `cd rattle && ./bootstrap.sh`, di latar belakang dengan log ke `/forge/logs`. Build yang sehat bisa diam selama satu jam. **Berubah:** setelah 12 jam prosesnya dihentikan.
5. Cek instalasi: `echo hello | bazel run //tests/programs/cat` mencetak `hello`.
6. Simpan `build/rattle` dan SHA-256-nya di `/forge/toolchain/`.
7. Build `engine/rattle`, salin hasil ke `/forge/artifacts/<git-sha>/`.

**Memori.** Kebutuhan resmi bootstrap adalah 32 GiB, sedangkan dokumentasi Railway menyebut satu replika Pro maksimal **24 vCPU dan 24 GB**. Jadi bootstrap di Railway **mungkin gagal**, dan jalur cadangan harus siap sejak awal. Setelah toolchain jadi, build mesin sehari-hari (16 GiB) muat di Railway Pro.

Bila `RATTLE_SSH_TARGET` diisi (Linux x86-64, ≥ 12 core, ≥ 32 GiB), jalankan langkah 1–6 di sana dengan skrip yang sama, lalu salin `build/rattle` dan SHA-256-nya ke volume `/forge`. Ini opsional dan tidak ditunggu.

| Kondisi | Tindakan |
|---|---|
| RAM ≥ 32 GiB dan ≥ 12 core | Jalankan bootstrap. **Berubah:** `forge.sh` juga menolak mesin dengan kurang dari 12 core, berapa pun memorinya |
| RAM 20–31 GiB | Coba **satu kali**. Bila proses dimatikan karena memori, ke baris berikutnya |
| Tidak cukup, dan `RATTLE_SSH_TARGET` ada di `owner.env` | Jalankan bootstrap di sana |
| Tidak cukup, tanpa mesin lain | Pakai L0. Tulis di laporan bahwa L1/L2 butuh mesin 32 GiB, dan lanjut |

**Kotak waktu:** bootstrap maksimal 12 jam waktu nyata, lalu pembuktian L2 maksimal 40 siklus build per modul. Modul yang tidak selesai tetap `tested`. Hentikan replika setelah selesai supaya tidak terus ditagih.

**Bazel di container.** Bila sandbox gagal karena namespace, pakai `--spawn_strategy=local`. Selalu mulai dari `bazel clean --expunge` untuk build yang verdict-nya dipakai, dan jangan mengubah berkas selama build berjalan. Keduanya menutup celah yang dicatat threat model.

**Railway mematikan proses?** Bootstrap berjalan sebagai proses utama service, bukan di tahap build image, karena build image punya batas waktu. Skrip harus bisa dilanjutkan: cek berkas penanda sebelum mengulang langkah.

## 5. L2: modul dan kontrak

```
engine/rattle/
  MODULE.bazel  .bazelversion (9.3.1)
  kireal_core/    # rattle_library, #![total], no IO
    BUILD.bazel
    src/lib.rt  src/u256.rt  src/amounts.rt  src/ticks.rt  src/step.rt  src/swap.rt
        src/route.rt  src/curve.rt  src/vesting.rt  src/parse.rt  src/keccak.rt
    specs/Lib.antt  specs/U256.antt  specs/Amounts.antt  specs/Curve.antt  specs/Vesting.antt
    proofs/Lib.antt  proofs/Invariants.antt  …
  kireal_engine/  # rattle_binary, o3 = True
    BUILD.bazel  src/main.rt
```

```python
# MODULE.bazel
bazel_dep(name = "rattle")
local_path_override(module_name = "rattle", path = "/forge/src/rattle/rattle")
```

```python
# kireal_core/BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_library")
rattle_library(name = "kireal_core", deps = ["@rattle//library/std"])

# kireal_engine/BUILD.bazel
load("@rattle//bazel:rules.bzl", "rattle_binary")
rattle_binary(name = "kireal_engine", o3 = True, deps = ["//kireal_core", "@rattle//library/std"])
```

Setiap akar crate dimulai dengan `#![targets("x86_64-linux")]`, supaya bukti tidak perlu mencakup `usize` 32 bit.

### 5.1 `u256`

`U256` disimpan sebagai delapan limb `u32`, little endian. Perkalian limb pas di `u64`, jadi buktinya lebih sederhana daripada limb 64 bit.

```rattle
#[derive(Drop, Clone, Copy)]
pub struct U256 { limbs: [u32; 8] }

impl Model for U256 {
    ghost Value = { ℕ };
    ghost U256 = { λ limbs. specs.value limbs };
}

/// floor(a * b / d) through a 512-bit product.
#[total]
pub fn mul_div(a: U256, b: U256, d: U256) -> Option<U256>
    ensures some { (r : ℕ) → result ≡ Some r → (r * d ≤ a * b) × (a * b < (r + 1) * d) }
    ensures none { result ≡ None → (d ≡ 0) ⊎ (2 ^ 256 * d ≤ a * b) }

/// ceil(a * b / d)
#[total]
pub fn mul_div_up(a: U256, b: U256, d: U256) -> Option<U256>
    ensures some { (r : ℕ) → result ≡ Some r → (a * b ≤ r * d) × (r * d < a * b + d) }
```

`mul_div` memakai pembagian panjang per bit: 512 putaran dengan invariant `q · d + rem = awalan hasil kali` dan `rem < d`.

### 5.2 Target bukti

| ID | Modul | Pernyataan | Prioritas |
|---|---|---|:-:|
| E1 | `u256` | `mul_div` dan `mul_div_up` tepat, atau ditolak | 1 |
| V1, V2 | `vesting` | Sifat `04` §8 | 1 |
| C1–C3 | `curve` | Sifat `04` §7 | 1 |
| E2 | `amounts` | Pembulatan ke atas ≥ ke bawah, selisihnya paling banyak 1 | 2 |
| E3 | `step` | Jumlah masuk + fee tidak melebihi sisa, dan harga tidak melewati target | 2 |
| E5 | `ticks` | `sqrt_price_at_tick` di dalam batas untuk semua tick sah | 2 |
| E6 | `ticks` | Naik tegas, dan `tick_at_sqrt_price` adalah kebalikannya | 3, sulit |
| E4 | `swap` | Langkah demi langkah sama dengan Uniswap | Diuji, bukan dibuktikan |

**Berubah:** bukti yang tertulis di `verdict.json` untuk E4 dihitung dari perbandingan yang baru saja berjalan: berapa snapshot acak, berapa yang menghasilkan laporan yang sama, dan sisanya ditolak kedua mesin dengan alasan yang sama. E6 berlaku untuk ke-1.774.545 tick, dan jalan baliknya untuk 1.774.544 tick di bawah yang terakhir. Harga tick terakhir ditolak, sama seperti di Uniswap, karena tidak ada pool yang bisa mencapainya.

```rattle
/// The curve after a sale. `x0 * y0 = k` never changes.
#[total]
pub fn curve_sell(state: Curve, tokens: U256) -> Option<Sale>
    requires valid { (state.x0 * state.y0 ≡ state.k) × (state.k ≤ state.x * state.y) × (state.x0 ≤ state.x) }
    ensures keeps  { (s : Sale) → result ≡ Some s → state.k ≤ s.x * s.y }
    ensures solvent { (s : Sale) → result ≡ Some s → (state.x0 ≤ s.x) × (s.out + s.fee + s.x ≡ state.x) }
```

`solvent` menyatakan C3 dengan bentuk yang dipakai pemanggil: setelah penjualan apa pun, cadangan virtual tidak pernah turun di bawah awalnya, dan setiap wei yang keluar berasal dari selisihnya.

### 5.3 `kireal_engine`

`main` hanya: baca seluruh stdin (batas 32 MiB), panggil `kireal_core::run(&bytes) -> Result<Vec<u8>, Failure>`, tulis stdout atau stderr, kembalikan kode keluar `u8`. Tulisan parsial harus diulang sampai habis. Contoh resmi: `rattle/tests/programs/cat`.

## 6. Urutan kerja

1. Tulis versi sederhana di `engine/rust` dengan modul yang sama, tanpa dependensi luar. **Lolos semua vektor `04` §11.**
2. L1: bangun source yang sama dengan Rattle. Batasi diri pada `for`, `while`, `Vec`, larik, dan struct. Hindari iterator berantai, closure yang meminjam `&mut`, `dyn`, dan `Cell`.
3. L2 per modul: `u256` → `vesting` → `curve` → `amounts` → `ticks` → `step` → `swap` → `route` → `parse`. Tulis spesifikasi dan kontrak dulu, jalankan tanpa bukti untuk mencocokkan vektor, baru buktikan.
4. Pakai skill resmi di repo Rattle: `skills/rattle/SKILL.md` dan `skills/antt/SKILL.md`.
5. **Sabotase:** untuk setiap kontrak, rusak satu baris implementasi (misalnya `floor` jadi `ceil`) dan pastikan build menolak. Catat hasilnya. Ini menangkap kontrak yang terlalu lemah.

**Dilarang** membuat build lolos dengan `proved = False`, `unproved`, `axioms`, melemahkan `ensures`, atau memperketat `requires`. Bila sebuah klaim tidak terbukti, turunkan statusnya di tabel properti.

## 7. Verdict dan pengiriman ke reporter

**Berubah:** verdict dibaca dari `engine/verdict.json` di repo, dan biner dari rilis yang disebut `engine/release.json` beserta hash-nya (D-51, D-61).

Setiap build menghasilkan `verdict.json`:

```json
{
  "level": "rattle-proved",
  "engineSha256": "…",
  "sourceCommit": "…",
  "rattleCommit": "3237c1496bb7566637d2bacf51c67d8c984d4e56",
  "axioms": [],
  "provedAt": "2027-01-10T12:00:00Z",
  "properties": [
    { "id": "C3", "statement": "A launch curve can always pay every seller", "status": "proved" },
    { "id": "E4", "statement": "A sale matches Uniswap step by step", "status": "tested" }
  ]
}
```

- `status` hanya `proved` bila klausulnya ada di crate yang verdict-nya lolos. `axioms` dibaca dari `NAME.verdict.axioms`.
- Biner dan `verdict.json` diunggah sebagai aset GitHub Release `engine-vX`, lengkap dengan SHA-256. Ini berlaku juga untuk L0, dengan `level: "rust"` dan semua sifat berstatus `tested`.
- Dockerfile reporter mengunduh aset itu dan **memeriksa SHA-256 yang tertulis di repo**. Hash tidak cocok berarti build gagal.
- Saat mulai, reporter menghitung ulang SHA-256 biner, menjalankan S1–S7, semua fungsi tunggal, dan semua vektor galat, lalu baru menerima pekerjaan.
- `/v1/status` menyajikan isi `verdict.json`. UI hanya boleh menampilkan klaim yang ada di sana.

## 8. Uji kesamaan

Di `workbench`: vektor kanonik, 10.000 snapshot acak, 200 snapshot rusak (kode galat harus sama), dan satu snapshot terberat: 8 pool dengan 20.000 tick masing-masing. Target snapshot terberat: ≤ 3 detik dan ≤ 512 MiB di reporter. `node scripts/heaviest.mjs <env>` mengukurnya di container itu, sendirian dan empat sekaligus (D-94).
