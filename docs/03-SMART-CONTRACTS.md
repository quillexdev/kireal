# 03 · Smart contract

> Sumber di bawah adalah rancangan awal. Yang berlaku adalah `contracts/src`, yang dikompilasi dan diuji sejak S3 (`reports/run-1/S3.md`). Perilaku dan ABI (`17` §4) bersifat mengikat. Bagian yang berbeda ditandai **Berubah**.

## 1. Ringkasan

| Kontrak | Tugas | Memegang dana | Admin |
|---|---|:-:|---|
| `KirealMath` | Rumus yang sama dengan mesin, bisa dipanggil siapa saja | Tidak | Tidak ada |
| `KirealLocks` | Kunci token dengan jadwal cair yang tidak bisa diubah | **Ya, token ERC-20** | Tidak ada |
| `KirealReports` | Mencatat hash laporan dan waktunya | Tidak | Tidak ada |

Tidak ada owner, proxy, upgrade, pause, biaya, atau fungsi tarik dana darurat di kontrak mana pun. Setelah deploy, dompet Kireal tidak punya kuasa apa pun.

## 2. Aturan `KirealLocks`

| Tindakan | Siapa | Catatan |
|---|---|---|
| Membuat kunci | Siapa saja | Token langsung pindah ke kontrak |
| Mencairkan yang sudah matang | Siapa saja | Selalu dikirim ke beneficiary |
| Memindahkan beneficiary | Beneficiary, bila `transferable` | Dua langkah: ajukan, lalu diterima alamat baru |
| Membatalkan, mempercepat, atau mengubah jadwal | **Tidak ada** | Termasuk pembuatnya |

- Jadwal linear dengan cliff. Sebelum cliff, 0. Tepat di cliff, bagian sejak `start` langsung matang. Setelah `start + duration`, semuanya.
- `start` antara 365 hari ke belakang dan 3.650 hari ke depan. `duration` 1 jam sampai 3.650 hari. `start ≤ cliff ≤ start + duration`.
- Token yang memotong biaya saat transfer **ditolak**: jumlah yang diterima harus sama persis dengan yang diminta.
- Token yang mengubah saldo sendiri (rebasing) tidak didukung. Bila saldo kontrak menyusut, pencairan terakhir bisa gagal. UI menyebutkannya.
- Token yang bisa membekukan alamat bisa menghentikan pencairan. UI menyebutkannya.

## 3. Batas dan konstanta

| Konstanta | Nilai |
|---|---|
| `MAX_DURATION` | 3.650 hari |
| `MIN_DURATION` | 1 jam |
| `MAX_PAST_START` | 365 hari |
| `MAX_BATCH` | 100 kunci per panggilan |

Nilainya sama di semua jaringan. Uji di `rehearsal` memajukan waktu chain privat, uji di testnet memakai `start` di masa lalu.

## 4. `KirealMath.sol`

Rumus Uniswap diambil langsung dari pustaka resmi `@uniswap/v4-core` 1.0.2. Berkas `FullMath`, `TickMath`, `SqrtPriceMath`, dan `SwapMath` berlisensi MIT. **Jangan mengimpor `Pool.sol` atau `PoolManager.sol`** ke kontrak ini, karena keduanya BUSL-1.1.

**Berubah:** `swapStep` dengan jumlah 0 dihitung lewat jalur masukan pasti dengan fee 0, supaya jawabannya sama dengan kedua mesin (D-28).

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {FullMath} from "@uniswap/v4-core/src/libraries/FullMath.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {SwapMath} from "@uniswap/v4-core/src/libraries/SwapMath.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @title KirealMath
/// @notice The formulas behind Kireal's reports, callable by anyone. It holds no state and no funds.
///         Prices are Q64.96 square roots. Fees are in hundredths of a basis point unless named Bps.
contract KirealMath {
    uint256 public constant VERSION = 1;
    uint256 private constant BPS = 10_000;

    error InvalidInput();
    error ExceedsCirculating();

    function mulDiv(uint256 a, uint256 b, uint256 d) external pure returns (uint256) {
        return FullMath.mulDiv(a, b, d);
    }

    function mulDivUp(uint256 a, uint256 b, uint256 d) external pure returns (uint256) {
        return FullMath.mulDivRoundingUp(a, b, d);
    }

    function sqrtPriceAtTick(int24 tick) external pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }

    function tickAtSqrtPrice(uint160 sqrtPrice) external pure returns (int24) {
        return TickMath.getTickAtSqrtPrice(sqrtPrice);
    }

    function amount0Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256) {
        return SqrtPriceMath.getAmount0Delta(a, b, liquidity, roundUp);
    }

    function amount1Delta(uint160 a, uint160 b, uint128 liquidity, bool roundUp) external pure returns (uint256) {
        return SqrtPriceMath.getAmount1Delta(a, b, liquidity, roundUp);
    }

    function nextSqrtPriceFromInput(uint160 sqrtPrice, uint128 liquidity, uint256 amountIn, bool zeroForOne)
        external
        pure
        returns (uint160)
    {
        return SqrtPriceMath.getNextSqrtPriceFromInput(sqrtPrice, liquidity, amountIn, zeroForOne);
    }

    /// @notice One exact-input step inside a single price range.
    function swapStep(uint160 sqrtPrice, uint160 target, uint128 liquidity, uint256 amountRemaining, uint24 feePips)
        external
        pure
        returns (uint160 next, uint256 amountIn, uint256 amountOut, uint256 fee)
    {
        if (amountRemaining > uint256(type(int256).max) || feePips >= 1_000_000) revert InvalidInput();
        return SwapMath.computeSwapStep(sqrtPrice, target, liquidity, -int256(amountRemaining), feePips);
    }

    /// @notice Buys from a virtual-reserve launch curve. `k` stays x0 * y0 for the curve's whole life.
    function curveBuy(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 ethIn)
        external
        pure
        returns (uint256 newX, uint256 newY, uint256 fee, uint256 tokensOut)
    {
        if (feeBps > BPS || x == 0) revert InvalidInput();
        fee = FullMath.mulDivRoundingUp(ethIn, feeBps, BPS);
        newX = x + (ethIn - fee);
        newY = _ceilDiv(k, newX);
        if (newY > y) revert InvalidInput();
        tokensOut = y - newY;
    }

    /// @notice Sells into the same curve. `x0` is the virtual ETH reserve that the curve started with.
    function curveSell(uint256 x, uint256 y, uint256 k, uint256 feeBps, uint256 x0, uint256 tokensIn)
        external
        pure
        returns (uint256 newX, uint256 newY, uint256 fee, uint256 ethOut)
    {
        if (feeBps > BPS || x0 == 0) revert InvalidInput();
        newY = y + tokensIn;
        if (newY > k / x0) revert ExceedsCirculating();
        newX = _ceilDiv(k, newY);
        if (newX > x) revert InvalidInput();
        uint256 gross = x - newX;
        fee = FullMath.mulDivRoundingUp(gross, feeBps, BPS);
        ethOut = gross - fee;
    }

    function vested(uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp)
        external
        pure
        returns (uint256)
    {
        return VestingMath.vested(total, start, cliff, duration, timestamp);
    }

    function _ceilDiv(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }
}

/// @dev Shared by KirealMath and KirealLocks, so that the site and the locks can't disagree.
library VestingMath {
    function vested(uint256 total, uint64 start, uint64 cliff, uint64 duration, uint64 timestamp)
        internal
        pure
        returns (uint256)
    {
        if (timestamp < cliff || timestamp < start) return 0;
        uint256 elapsed = uint256(timestamp) - start;
        if (elapsed >= duration) return total;
        return FullMath.mulDiv(total, elapsed, duration);
    }
}
```

Taruh `VestingMath` di berkas sendiri, `src/VestingMath.sol`.

## 5. `KirealLocks.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {VestingMath} from "./VestingMath.sol";

/// @title KirealLocks
/// @notice Holds tokens and releases them on a schedule that nobody can change, including whoever made the lock.
///         There is no owner, no fee and no emergency withdrawal.
contract KirealLocks is ReentrancyGuard {
    using SafeERC20 for IERC20;

    struct Lock {
        address token;
        uint64 start;
        address beneficiary;
        uint64 cliff;
        address creator;
        uint64 duration;
        bool transferable;
        uint256 total;
        uint256 released;
    }

    struct Schedule {
        address beneficiary;
        uint256 amount;
        uint64 start;
        uint64 cliff;
        uint64 duration;
        bool transferable;
    }

    uint256 public constant VERSION = 1;
    uint256 public constant MAX_BATCH = 100;
    uint64 public constant MIN_DURATION = 1 hours;
    uint64 public constant MAX_DURATION = 3650 days;
    uint64 public constant MAX_PAST_START = 365 days;

    uint256 public lockCount;
    /// @notice Tokens that this contract still owes to beneficiaries.
    mapping(address token => uint256) public lockedOf;
    mapping(uint256 lockId => address) public pendingBeneficiary;
    mapping(uint256 lockId => Lock) private _locks;

    event LockCreated(uint256 indexed lockId, address indexed token, address indexed beneficiary, address creator,
        uint256 total, uint64 start, uint64 cliff, uint64 duration, bool transferable);
    event LockReleased(uint256 indexed lockId, address indexed beneficiary, uint256 amount);
    event BeneficiaryTransferStarted(uint256 indexed lockId, address indexed from, address indexed to);
    event BeneficiaryTransferred(uint256 indexed lockId, address indexed from, address indexed to);

    error InvalidSchedule(uint256 index);
    error InvalidBatch();
    error UnsupportedToken();
    error UnknownLock();
    error NothingToRelease();
    error NotTransferable();
    error NotBeneficiary();

    /// @notice Locks `token` under one or more schedules. The caller must approve the sum first.
    function create(address token, Schedule[] calldata schedules)
        external
        nonReentrant
        returns (uint256 firstLockId)
    {
        uint256 n = schedules.length;
        if (n == 0 || n > MAX_BATCH) revert InvalidBatch();
        if (token.code.length == 0) revert UnsupportedToken();

        firstLockId = lockCount + 1;
        uint256 sum;
        for (uint256 i; i < n; ++i) {
            Schedule calldata s = schedules[i];
            _checkSchedule(s, i);
            sum += s.amount;
            uint256 id = firstLockId + i;
            _locks[id] = Lock({
                token: token,
                start: s.start,
                beneficiary: s.beneficiary,
                cliff: s.cliff,
                creator: msg.sender,
                duration: s.duration,
                transferable: s.transferable,
                total: s.amount,
                released: 0
            });
            emit LockCreated(
                id, token, s.beneficiary, msg.sender, s.amount, s.start, s.cliff, s.duration, s.transferable
            );
        }
        lockCount = firstLockId + n - 1;
        lockedOf[token] += sum;

        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransferFrom(msg.sender, address(this), sum);
        if (IERC20(token).balanceOf(address(this)) != before + sum) revert UnsupportedToken();
    }

    /// @notice Sends everything that has vested to the beneficiary. Anyone may call this.
    function release(uint256 lockId) external nonReentrant returns (uint256 amount) {
        amount = _release(lockId);
        if (amount == 0) revert NothingToRelease();
    }

    /// @notice Releases several locks and skips those with nothing to release.
    function releaseMany(uint256[] calldata lockIds) external nonReentrant returns (uint256 releasedCount) {
        if (lockIds.length == 0 || lockIds.length > MAX_BATCH) revert InvalidBatch();
        for (uint256 i; i < lockIds.length; ++i) {
            if (_release(lockIds[i]) != 0) ++releasedCount;
        }
        if (releasedCount == 0) revert NothingToRelease();
    }

    function transferBeneficiary(uint256 lockId, address to) external {
        Lock storage l = _existing(lockId);
        if (msg.sender != l.beneficiary) revert NotBeneficiary();
        if (!l.transferable) revert NotTransferable();
        pendingBeneficiary[lockId] = to;
        emit BeneficiaryTransferStarted(lockId, msg.sender, to);
    }

    function acceptBeneficiary(uint256 lockId) external {
        if (msg.sender != pendingBeneficiary[lockId]) revert NotBeneficiary();
        Lock storage l = _existing(lockId);
        address from = l.beneficiary;
        l.beneficiary = msg.sender;
        delete pendingBeneficiary[lockId];
        emit BeneficiaryTransferred(lockId, from, msg.sender);
    }

    function getLock(uint256 lockId) external view returns (Lock memory) {
        return _existing(lockId);
    }

    function vestedAt(uint256 lockId, uint64 timestamp) public view returns (uint256) {
        Lock storage l = _existing(lockId);
        return VestingMath.vested(l.total, l.start, l.cliff, l.duration, timestamp);
    }

    function releasable(uint256 lockId) external view returns (uint256) {
        return vestedAt(lockId, uint64(block.timestamp)) - _locks[lockId].released;
    }

    function _release(uint256 lockId) private returns (uint256 amount) {
        Lock storage l = _existing(lockId);
        amount = vestedAt(lockId, uint64(block.timestamp)) - l.released;
        if (amount == 0) return 0;
        l.released += amount;
        lockedOf[l.token] -= amount;
        emit LockReleased(lockId, l.beneficiary, amount);
        IERC20(l.token).safeTransfer(l.beneficiary, amount);
    }

    function _existing(uint256 lockId) private view returns (Lock storage l) {
        l = _locks[lockId];
        if (l.token == address(0)) revert UnknownLock();
    }

    function _checkSchedule(Schedule calldata s, uint256 index) private view {
        if (
            s.beneficiary == address(0) || s.beneficiary == address(this) || s.amount == 0
                || s.duration < MIN_DURATION || s.duration > MAX_DURATION
                || uint256(s.start) + MAX_PAST_START < block.timestamp
                || s.start > block.timestamp + MAX_DURATION || s.cliff < s.start
                || s.cliff > uint256(s.start) + s.duration
        ) revert InvalidSchedule(index);
    }
}
```

**Berubah (D-100):** dua pemeriksaan ditambahkan sebelum kontraknya dipasang, karena sesudahnya tidak bisa lagi. ABI-nya tetap.

- `create` menolak dengan `UnsupportedToken` bila saldo kontrak atas token itu sudah lebih kecil daripada `lockedOf` sebelum kunci baru dibuat. Kalau tidak, token milik orang baru akan membayar kunci yang lebih lama.
- `_release` membaca saldo kontrak sebelum dan sesudah transfer, dan gagal dengan `SafeERC20FailedOperation` bila saldonya tidak berkurang. Beberapa token menjawab "berhasil" tanpa memindahkan apa pun, dan `released` tidak pernah bisa dikoreksi. Jumlahnya sendiri tidak dibandingkan: token yang menghitung dalam saham bisa memindahkan satu satuan lebih sedikit, dan perbandingan yang ketat akan menahannya selamanya.

## 6. `KirealReports.sol`

```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @title KirealReports
/// @notice Records when a report hash first appeared on chain. It proves that a report existed, not that it's right.
///         Anyone can check that by recomputing the report.
contract KirealReports {
    struct Anchor {
        address by;
        uint64 at;
    }

    uint256 public constant VERSION = 1;

    mapping(bytes32 reportHash => Anchor) public firstAnchor;
    mapping(bytes32 reportHash => mapping(address by => bool)) public hasAnchored;

    event ReportAnchored(bytes32 indexed reportHash, address indexed token, address indexed by, uint64 l2Block, bool first);

    error InvalidReport();
    error AlreadyAnchored();

    function anchor(bytes32 reportHash, address token, uint64 l2Block) external {
        if (reportHash == bytes32(0) || token == address(0)) revert InvalidReport();
        if (hasAnchored[reportHash][msg.sender]) revert AlreadyAnchored();
        hasAnchored[reportHash][msg.sender] = true;
        bool first = firstAnchor[reportHash].at == 0;
        if (first) firstAnchor[reportHash] = Anchor(msg.sender, uint64(block.timestamp));
        emit ReportAnchored(reportHash, token, msg.sender, l2Block, first);
    }
}
```

`token` dan `l2Block` hanya petunjuk dari pemanggil. Indexer memakainya untuk tampilan **setelah** mencocokkan hash dengan laporan yang tersimpan.

**Berubah (D-101):** komentar kontrak ini dan teks situs mengatakan apa yang benar-benar terbukti: siapa yang lebih dulu mengirim hash itu, dan kapan. Itu tidak membuktikan siapa yang membuat laporannya, dan juga tidak membuktikan bahwa laporannya benar. Untuk token yang sepi, hash laporan di blok mendatang bahkan bisa dihitung lebih dulu.

## 7. `foundry.toml`

**Berubah:** `libs` hanya berisi `lib`, `allow_paths` kosong, dan sumber dari npm dibaca dari `contracts/deps/`, tempat `collect-artifacts.mjs` menyalin berkas yang versinya sudah diperiksa (D-29).

**Berubah (D-101):** `bytecode_hash = "ipfs"`, jadi kode setiap kontrak berakhir dengan hash sumbernya sendiri. `contracts/code.json` menyimpan hash dari kode yang diuji, dan `check-build.mjs` membandingkannya dengan hasil build. `check-compiler.mjs` memastikan bahwa sumber yang diterbitkan memang menghasilkan kode itu, dan bahwa bug compiler yang sudah diketahui tidak mengenainya.

```toml
[profile.default]
src = "src"
out = "out"
libs = ["lib", "node_modules"]
solc = "0.8.30"
evm_version = "cancun"
optimizer = true
optimizer_runs = 10000
via_ir = false
bytecode_hash = "none"
auto_detect_solc = false
allow_paths = ["../node_modules"]
fs_permissions = [
  { access = "read", path = "../engine/vectors" },
  { access = "read", path = "./test/artifacts" },
]

[profile.default.fuzz]
runs = 10000

[profile.default.invariant]
runs = 256
depth = 100
fail_on_revert = false
```

## 8. Uji wajib (dijalankan di `workbench`)

**Invariant `KirealLocks`**

| ID | Pernyataan |
|---|---|
| I1 | Saldo token ≥ `lockedOf[token]` |
| I2 | `lockedOf[token]` = Σ (`total` − `released`) semua kunci token itu |
| I3 | `released` ≤ `vestedAt(sekarang)` ≤ `total` |
| I4 | `vestedAt` tidak pernah turun seiring waktu |
| I5 | Setelah jadwal selesai dan dicairkan, `released` = `total` |
| I6 | Token hanya keluar lewat `release` ke beneficiary saat itu |

Handler melibatkan beberapa token, token ERC-777 yang memanggil balik, token berbiaya, pencairan oleh orang lain, dan lompatan waktu.

**Uji unit minimum**
- Setiap galat di setiap fungsi.
- Batas tepat: `start`, `cliff`, `start + duration`, masing-masing ±1 detik. `duration` minimum dan maksimum.
- Batch 1 dan 100 kunci berhasil, 0 dan 101 ditolak. Satu jadwal salah membatalkan seluruh batch dan menyebut indeksnya.
- Token berbiaya ditolak. Token tanpa nilai kembali (gaya lama) diterima.
- **Berubah (D-100):** transfer yang tidak memindahkan apa pun tidak dihitung sebagai pencairan, token yang membulatkan saham tetap bisa keluar, dan kunci baru ditolak selama saldo token itu kurang dari yang terutang.
- Pemindahan beneficiary: dua langkah, ditolak bila tidak `transferable`, pencairan sebelum diterima tetap ke alamat lama.
- Masuk kembali saat `create` dan `release` tidak menggandakan dana.
- `KirealReports`: pencatat pertama tidak bisa ditimpa, orang lain tetap bisa mencatat.

**Kesamaan rumus** (`MathParity.t.sol`): semua vektor fungsi tunggal `04` §11 dan 10.000 masukan acak dari `engine/vectors` memberi hasil dan kondisi gagal yang sama dengan mesin.

**Kesamaan pool utuh** (`PoolParity.t.sol`): pasang Uniswap v3 dan v4 asli di lingkungan uji dari **bytecode resmi** (lihat di bawah), buat 200 pool acak dengan posisi acak, jual jumlah acak lewat pool, lalu bandingkan `amountOut` dan harga akhir dengan mesin. Target: 0 selisih.

**Jangan mengompilasi source Uniswap untuk uji.** `PoolManager.sol` dikunci ke compiler 0.8.26 dan v3 ke 0.7.6, sedangkan kontrak Kireal memakai 0.8.30, jadi kompilasi bersama pasti gagal. Paket npm resmi sudah membawa hasil kompilasinya. Skrip `contracts/script/collect-artifacts.mjs`, dijalankan di `workbench` dan saat build image `ops`, menyalin berkas berikut ke `contracts/test/artifacts/`, lalu uji memasangnya dengan `deployCode`:

| Artefak | Sumber | Argumen |
|---|---|---|
| `UniswapV3Factory` | `@uniswap/v3-core` 1.0.1, `artifacts/contracts/UniswapV3Factory.sol/` | Tidak ada |
| `UniswapV3Pool` | `@uniswap/v3-core` 1.0.1, `artifacts/contracts/UniswapV3Pool.sol/` | Dibuat oleh factory. Hanya ABI-nya yang dipakai |
| `UniswapInterfaceMulticall` | `@uniswap/v3-periphery` 1.4.4, `artifacts/contracts/lens/UniswapInterfaceMulticall.sol/` | Tidak ada |
| `QuoterV2` | `@uniswap/v3-periphery` 1.4.4, `artifacts/contracts/lens/QuoterV2.sol/` | factory, WETH |
| `PoolManager` | `@uniswap/v4-core` 1.0.2, `out/PoolManager.sol/` | pemilik awal |
| `PoolModifyLiquidityTest`, `PoolSwapTest` | `@uniswap/v4-core` 1.0.2, `out/` | PoolManager |
| `StateView`, `V4Quoter` | `@uniswap/v4-periphery` 1.0.3, `foundry-out/` | PoolManager |

Likuiditas v3 dan swap v3 memakai kontrak bantu kecil buatan sendiri yang memanggil `pool.mint` dan `pool.swap` serta membayar lewat *callback*. Tidak perlu `NonfungiblePositionManager` atau `PositionManager`.

## 9. Verifikasi sumber

Ketiga kontrak diverifikasi autopilot di Blockscout (`11` §8). **Berubah:** juga di Sourcify, dan hanya kecocokan penuh yang dihitung, yaitu sumber yang hash-nya ada di dalam kodenya (D-101).

## 10. Daftar periksa peninjau (S11)

1. Adakah jalan keluar token selain `_release`?
2. Bisakah pembuat kunci mengambil kembali, mempercepat, atau mengganti penerima?
3. Apakah `lockedOf` tetap benar setelah setiap urutan panggilan, termasuk dengan token yang memanggil balik?
4. Bisakah kunci satu token mengambil dana kunci token lain, atau kunci lain dari token yang sama?
5. Apakah setiap `uint64` aman untuk tanggal terjauh yang diizinkan?
6. Apakah `KirealMath` gagal pada kondisi yang sama persis dengan mesin?
7. Apakah event cukup untuk membangun ulang database dari nol?
8. Adakah berkas BUSL yang ikut ke bytecode production?
