# 04 · Mesin keuangan

Dokumen ini adalah **satu-satunya acuan** untuk perhitungan. Mesin TypeScript, Rattle/Rust, dan browser harus menghasilkan byte yang sama. Rumus Uniswap harus sama dengan kontrak aslinya sampai satuan terkecil.

## 1. Apa yang dihitung

Untuk satu token dan satu aset lawan (**ETH** atau **USDG**) pada satu blok:

1. **Pasokan yang bisa dijual** (*sellable supply*): `totalSupply` dikurangi yang ada di alamat burn, di pool, dan di `KirealLocks` yang belum matang.
2. **Nilai menurut harga sekarang** (*face value*): pasokan itu dikali harga pool acuan. Inilah angka yang biasanya disebut kapitalisasi pasar.
3. **Hasil jual sebenarnya** (*exit value*): berapa ETH atau USDG yang keluar bila 0,1%, 0,5%, 1%, 5%, 10%, 25%, 50%, dan 100% pasokan itu dijual sekaligus ke pool yang ada.

**Yang tidak dihitung** dan wajib dijelaskan di UI: pembeli baru yang datang, pajak atau larangan transfer di kontrak token, pool di luar Uniswap v3 dan v4, serta gas.

ETH dan WETH diperlakukan sebagai satu aset (`quote` = alamat nol, 18 desimal). Pool ETH dan pool USDG menghasilkan dua laporan terpisah. Kireal tidak mengubah satu aset ke aset lain.

## 2. Mengumpulkan data (snapshot)

Semua pembacaan dilakukan pada **satu blok L2 yang sama**, yaitu blok terbaru saat permintaan dimulai. Hash blok itu dari kedua RPC harus sama sebelum data lain dibaca. **Berubah:** hash dari sumber kedua dicocokkan selagi sumber pertama sudah dibaca. Bila berbeda, tidak ada yang terbit (D-90).

| Data | Sumber |
|---|---|
| `totalSupply`, `decimals` | Token |
| Baris `x` | Saldo token di: alamat burn umum (`0x0`, `0x…dead`), setiap pool v3 token itu yang ditemukan, dan `PoolManager` v4. Untuk `KirealLocks`: Σ (`total` − `vestedAt(timestamp blok)`) dari semua kunci token itu, jadi bagian yang sudah cair tetap dihitung bisa dijual. **Berubah:** paling banyak sebesar yang benar-benar ada di sana (D-96) |
| Pool v3 | `UniswapV3Factory.getPool(token, WETH atau USDG, fee)` untuk setiap tingkat fee yang aktif |
| Pool v4 | Event `Initialize` di `PoolManager` yang sudah diindeks, dengan lawan ETH, WETH, atau USDG |
| Harga, tick, likuiditas | `slot0` dan `liquidity` (v3), `StateView.getSlot0` dan `getLiquidity` (v4) |
| Tick aktif | `tickBitmap` dan `ticks` (v3), `StateView.getTickBitmap` dan `getTickLiquidity` (v4), **hanya di arah penjualan** |

**Berubah:** keadaan pool v4 dibaca langsung dari `PoolManager` (D-45), dan pool dari blok terbaru dicari reporter sendiri (D-48). Keputusan ada di `16` §4.

**Pemilihan pool:** buang pool dengan `sqrtPrice = 0` atau tanpa likuiditas di arah penjualan. Bila tersisa lebih dari 8 pool persis, ambil 8 dengan `sell(pool, sellable).out` terbesar. Sama untuk pool ber-hook, dengan kuotasi terbesar. **Berubah:** aturan lengkapnya, termasuk untuk token dengan ribuan pool, ada di D-27, D-42, dan D-43.

**Fee v4:** fee yang dipakai adalah fee swap total untuk arah itu: `protocolFee + lpFee − floor(protocolFee · lpFee / 1.000.000)`, dengan `protocolFee` dari 12 bit yang sesuai arahnya. Fee v3 adalah fee pool itu sendiri.

**Pool v4 ber-hook.** Alamat hook menyimpan izinnya di 14 bit terakhir. Bila salah satu bit berikut menyala, hook bisa mengubah hasil swap:

| Bit | Izin |
|---|---|
| `1 << 7` | `beforeSwap`, termasuk mengganti fee |
| `1 << 3` | `beforeSwap` mengubah jumlah |
| `1 << 2` | `afterSwap` mengubah jumlah |

Pool seperti ini masuk sebagai baris `h`, dan hasilnya diambil dari `V4Quoter` di blok yang sama. Ukuran yang ditolak quoter tidak ditulis. Pool dengan fee dinamis (`0x800000`) tanpa bit itu tetap dihitung mesin, dengan fee dari `slot0`.

**Berubah:** izin `1 << 6` (`afterSwap`) ikut dihitung karena bisa menolak swap, dan kuotasi hanya dipakai bila penjualan percobaan benar-benar dibayar (D-40).

## 3. Angka

- Semua nilai adalah bilangan bulat. Tidak ada pecahan, `number`, atau pembulatan tersirat.
- `mulDiv(a, b, d)` = lantai dari `a · b / d` dengan hasil kali 512 bit. `mulDivUp` = atapnya. Gagal bila `d = 0` atau hasil > 2²⁵⁶ − 1.
- Harga adalah akar harga dalam format Q64.96 (`sqrtPriceX96`), sama dengan Uniswap.
- Setiap nilai antara harus muat di tipe yang dipakai Solidity. Bila tidak, mesin gagal dengan `OVERFLOW`, tidak pernah memotong.

## 4. Satu swap di satu pool

Ulangi sampai jumlah habis atau harga mencapai batas (`MIN_SQRT_PRICE + 1` atau `MAX_SQRT_PRICE − 1`):

1. Cari **batas langkah** berikutnya. Uniswap berhenti di tick aktif terdekat *atau* di tepi kata 256 tick, meskipun tidak ada tick aktif di sana. Setiap perhentian membulatkan, jadi **aturan ini harus ditiru** agar hasilnya sama persis.
2. Hitung langkah dengan rumus `computeSwapStep` untuk masukan pasti.
3. Bila harga tepat di batas dan batas itu tick aktif, ubah likuiditas sebesar `liquidityNet`, dengan tanda dibalik saat harga turun.
4. Tick baru: `batas − 1` saat harga turun, `batas` saat naik. Bila berhenti di tengah, hitung ulang dari harga.

Sisa yang tidak terserap dilaporkan apa adanya. Itu berarti pool sudah kosong di arah itu.

**Dua bentuk pembulatan.** `nextSqrtPriceFromInput` untuk token0 punya dua rumus yang dipilih berdasarkan apakah `amount · price` meluap di 256 bit. Keduanya membulatkan berbeda, jadi keduanya harus ada.

**v3 dan v4.** Harga akhir, jumlah keluar, dan total masuk termasuk fee sama. Hanya pembagian antara "masuk" dan "fee" di dalam satu langkah yang bisa berbeda beberapa satuan. Hasil Kireal tidak bergantung pada pembagian itu.

## 5. Menjual ke beberapa pool

1. Bagi jumlah menjadi 64 irisan sama besar (dibulatkan ke atas, irisan terakhir mengambil sisa).
2. Setiap irisan masuk ke pool yang memberi hasil terbanyak untuk irisan itu, dengan keadaan setelah irisan sebelumnya. Seri dimenangkan indeks terkecil. Berhenti bila tidak ada pool yang memberi hasil.
3. Jumlahkan bagian tiap pool, lalu hitung ulang **sebagai satu swap per pool** dari keadaan awal. Angka inilah yang dilaporkan, jadi bisa dicocokkan langsung dengan quoter Uniswap.
4. Bandingkan dengan menjual semuanya ke satu pool. Ambil yang terbaik. Seri: pembagian menang, lalu indeks terkecil.

Pool ber-hook tidak ikut pembagian. Hasilnya dibandingkan utuh, dan yang tertinggi menjadi **best**. Akibatnya angka *best* adalah **hasil terbaik yang ditemukan**, bukan batas atas mutlak. UI menulis "best route we found".

## 6. Harga acuan

Pool acuan adalah pool dengan hasil terbanyak bila seluruh pasokan dijual ke sana. Pool ber-hook memakai kuotasi ukuran terbesarnya. Seri dimenangkan yang lebih dulu di berkas. Pool kecil dengan harga aneh karena itu tidak bisa menjadi acuan.

`face = spotValue(acuan, sellable)`, dibulatkan ke bawah, sebelum fee.

Bila pool lain punya harga lebih baik, hasil ukuran kecil bisa sedikit **di atas** face value. Itu benar, dan UI menampilkannya apa adanya.

## 7. Curve peluncuran (Curve lab)

Keadaan: `x` cadangan ETH virtual, `y` cadangan token virtual, `k = x0 · y0` yang tetap, `f` fee dalam basis poin.

```
buy(ethIn):   fee = ceil(ethIn·f / 10000)   x' = x + ethIn − fee   y' = ceil(k / x')   out = y − y'
sell(tokens): y' = y + tokens   x' = ceil(k / y')   gross = x − x'   fee = ceil(gross·f / 10000)   out = gross − fee
```

`sell` ditolak bila `y' > k / x0`, yaitu menjual lebih banyak dari yang beredar.

**Angka turunan di Curve lab**, untuk `T` token yang dijual di curve (`T < y0`):

```
harga awal          = x0 / y0
y_akhir             = y0 − T
x_akhir             = ceil(k / y_akhir)
harga akhir         = x_akhir / y_akhir
ETH bersih terkumpul = x_akhir − x0
ETH yang dibayar pembeli = ETH bersih / (1 − f/10000), ditampilkan sebagai perkiraan karena dibulatkan per transaksi
```

| ID | Sifat |
|---|---|
| C1 | `x · y ≥ k` selalu |
| C2 | ETH yang tersimpan, `x − x0`, sama dengan seluruh ETH bersih yang masuk dikurangi seluruh bruto yang keluar |
| C3 | Menjual semua token beredar mengembalikan `x` tepat ke `x0`, jadi cadangan selalu cukup |

## 8. Vesting

```
vested(t) = 0                                    bila t < cliff atau t < start
          = total                                bila t ≥ start + duration
          = floor(total · (t − start) / duration) selain itu
```

| ID | Sifat |
|---|---|
| V1 | Tidak pernah turun seiring waktu |
| V2 | Tidak pernah melebihi `total`, dan sama dengan `total` sejak `start + duration` |

**Tekanan pencairan.** Untuk setiap kunci yang cair dalam 90 hari, Kireal menghitung `sell` atas jumlah yang cair pada keadaan pool **hari ini**. UI menyebutnya `If sold into today's pools` (`08` §4).

## 9. Berkas

### 9.1 `kireal-snapshot,1`

Teks ASCII, baris diakhiri `\n` termasuk yang terakhir, tanpa spasi.

```
kireal-snapshot,1
chain,<chainId>
block,<nomor blok L2>,<timestamp>
token,<address>,<decimals>
quote,<address nol | USDG>,<decimals>
supply,<totalSupply>
x,<address>,<burn|pool|lock>,<jumlah>                                   # urut naik, unik
p,<v3|v4>,<id>,<arah>,<sqrtPriceX96>,<tick>,<liquidity>,<feePips>,<tickSpacing>,<n>
i,<tick>,<liquidityNet>                                                # n baris, tick naik
h,<poolId>,<arah>,<sqrtPriceX96>,<n>
q,<bps>,<amountOut>                                                    # n baris, bps naik
end,<jumlah baris x+p+i+h+q>
```

- `arah`: `1` bila token yang dijual adalah token0, selain itu `0`.
- `id`: alamat pool untuk v3, `poolId` 32 byte untuk v4.
- Baris `p` diurutkan menurut `kind` lalu `id`, baris `h` menurut `poolId`. Maksimal 8 masing-masing.
- Baris `i` hanya di arah penjualan: `tick ≤ tick sekarang` bila arah `1`, `tick > tick sekarang` bila `0`.
- `bps` pada `q` hanya boleh salah satu dari delapan ukuran.
- **Berubah:** `sqrtPriceX96` pada baris `h` adalah harga terbaik dari penjualan percobaan pool itu, bukan `slot0` (D-41).

### 9.2 `kireal-result,1`

```
kireal-result,1
snapshot,<keccak256 berkas snapshot>
sellable,<jumlah>
reference,<p atau h><indeks>
face,<nilai>
s,<bps>,<jumlah>,<terjual>,<hasil mesin>,<nilai menurut harga acuan>
l,<bps>,<indeks pool>,<terjual>,<hasil>              # hanya bila terjual > 0
q,<bps>,<indeks hook>,<kuotasi>
b,<bps>,<engine|h<indeks>|none>,<hasil terbaik>
end,<jumlah baris s+l+q+b>
```

`reportHash = keccak256(byte hasil)`. Hash ini menjadi identitas laporan, URL-nya, dan yang dicatat di `KirealReports`. Karena hasil memuat hash snapshot, satu hash mengikat masukan sekaligus keluaran.

### 9.3 Galat

Mesin berhenti pada galat pertama, menulis kode ke stderr, tanpa stdout.

| Kode | Keluar | Penyebab |
|---|:-:|---|
| `BAD_ENCODING`, `BAD_HEADER`, `BAD_VERSION`, `BAD_LINE`, `BAD_NUMBER`, `BAD_ADDRESS`, `BAD_ORDER`, `BAD_END` | 2 | Bentuk berkas salah |
| `BAD_PRICE`, `BAD_TICK`, `BAD_POOLS` | 2 | Nilai di luar batas, atau tidak ada pool |
| `BAD_LIQUIDITY` | 3 | Likuiditas menjadi negatif atau > 2¹²⁸ − 1 |
| `OVERFLOW`, `DIV_ZERO` | 3 | Aritmetika |
| `SUPPLY_MISMATCH` | 3 | Baris `x` melebihi `supply` |
| `NOTHING_SELLABLE` | 4 | Tidak ada pasokan yang bisa dijual |
| `BAD_CURVE`, `EXCEEDS_CIRCULATING` | 3 | Hanya fungsi curve |

## 10. Mesin acuan dan bukti kecocokan

Kode ini **sudah dijalankan** saat spesifikasi ditulis:

| Pemeriksaan | Hasil |
|---|---|
| Rumus dibanding `@uniswap/v3-sdk` 3.31.12 | 128.000 pemeriksaan, 0 selisih |
| Penjualan satu pool dibanding SDK yang sama: jumlah keluar, harga, likuiditas, tick | 3.000 penjualan awal (1.644 mengosongkan pool), 1.356 lanjutan dari keadaan terakhir, dan 1.356 yang mulai tepat di batas tick. 0 selisih |
| Menjual ulang tepat sebanyak yang terserap | 2.327 kasus, hasil sama. Jadi pool yang habis pun bisa dicocokkan dengan quoter memakai jumlah **terjual**, bukan yang diminta |
| Laporan terberat: 8 pool, sekitar 131.000 baris tick, 5 MB | 1,2 detik, 167 MB, di Node dengan 2 core |
| Laporan acak: hasil tidak turun saat jumlah naik, tidak kalah dari satu pool, tidak menjual lebih dari diminta | 400 laporan, 0 pelanggaran |
| Sifat curve C1–C3 | 20.000 urutan acak, 0 pelanggaran |
| Sifat vesting V1–V2 | 20.000 jadwal acak, 0 pelanggaran |

Belum dibandingkan dengan kontrak yang berjalan. Itu tugas `PoolParity` (`03` §8) dan pemeriksaan quoter (`06` §4).

Kode ini sudah cukup cepat untuk produksi. Yang harus ditambahkan saat memindahkannya: tipe yang ketat, pemeriksaan luapan 256 bit pada setiap penjumlahan dan perkalian (JavaScript tidak meluap, Solidity dan mesin kedua gagal), dan laporan progres untuk browser. Dua penghematan di `route` dan `sqrtPriceAtTick` tidak mengubah hasil. Mesin kedua butuh penghematan yang sama agar memenuhi `05` §8.

**Berubah:** `swapStep` sebagai fungsi tunggal menolak fee 100% (`feePips` 1.000.000) di kedua mesin, seperti `KirealMath` (`03` §4). Kode di bawah masih menjawabnya. Laporan tidak pernah memuat pool seperti itu (D-27).

```js
import { keccak256, toBytes } from 'viem';

const MAX256 = (1n << 256n) - 1n, MAX160 = (1n << 160n) - 1n, MAX128 = (1n << 128n) - 1n;
const Q96 = 1n << 96n, PIPS = 1_000_000n, BPS = 10_000n;
export const MIN_TICK = -887272, MAX_TICK = 887272;
export const MIN_SQRT = 4295128739n, MAX_SQRT = 1461446703485210103287273052203988822378723970342n;
export const SIZES = [10, 50, 100, 500, 1000, 2500, 5000, 10000]; // bps of the sellable supply
export const SLICES = 64n;

export class EngineError extends Error { constructor(code) { super(code); this.code = code; } }
const fail = (code) => { throw new EngineError(code); };

// ---------------------------------------------------------------- integers
export function mulDiv(a, b, d) { if (d === 0n) fail('DIV_ZERO'); const r = (a * b) / d; return r <= MAX256 ? r : fail('OVERFLOW'); }
export function mulDivUp(a, b, d) { if (d === 0n) fail('DIV_ZERO'); const r = (a * b + d - 1n) / d; return r <= MAX256 ? r : fail('OVERFLOW'); }
const divUp = (a, b) => (a + b - 1n) / b;

// ---------------------------------------------------------------- ticks and prices
const FACTORS = [
  0xfffcb933bd6fad37aa2d162d1a594001n, 0xfff97272373d413259a46990580e213an, 0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n, 0xffcb9843d60f6159c9db58835c926644n, 0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n, 0xfe5dee046a99a2a811c461f1969c3053n, 0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n, 0xf3392b0822b70005940c7a398e4b70f3n, 0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n, 0xa9f746462d870fdf8a65dc1f90e061e5n, 0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n, 0x9aa508b5b7a84e1c677de54f3e99bc9n, 0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n, 0x48a170391f7dc42444e8fa2n,
];
const priceCache = new Map(); // a full sale visits the same boundaries many times
export function sqrtPriceAtTick(tick) {
  const known = priceCache.get(tick);
  if (known !== undefined) return known;
  const abs = Math.abs(tick);
  if (!Number.isInteger(tick) || abs > MAX_TICK) fail('BAD_TICK');
  let p = 1n << 128n;
  for (let i = 0; i < 20; i++) if (abs & (1 << i)) p = (p * FACTORS[i]) >> 128n;
  if (tick > 0) p = MAX256 / p;
  p = (p + 0xffffffffn) >> 32n;
  if (priceCache.size < 100_000) priceCache.set(tick, p);
  return p;
}
/** The greatest tick whose price is at most `sqrtPrice`. Same result as Uniswap's logarithm. */
export function tickAtSqrtPrice(sqrtPrice) {
  if (sqrtPrice < MIN_SQRT || sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
  let lo = MIN_TICK, hi = MAX_TICK - 1;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (sqrtPriceAtTick(mid) <= sqrtPrice) lo = mid; else hi = mid - 1; }
  return lo;
}

// ---------------------------------------------------------------- amounts
export function amount0Delta(a, b, liquidity, up) {
  if (a > b) [a, b] = [b, a];
  if (a === 0n) fail('BAD_PRICE');
  const n = liquidity << 96n, d = b - a;
  return up ? divUp(mulDivUp(n, d, b), a) : mulDiv(n, d, b) / a;
}
export function amount1Delta(a, b, liquidity, up) {
  const d = a > b ? a - b : b - a;
  return up ? mulDivUp(liquidity, d, Q96) : mulDiv(liquidity, d, Q96);
}
export function nextSqrtPriceFromInput(p, liquidity, amountIn, zeroForOne) {
  if (p === 0n || liquidity === 0n) fail('BAD_PRICE');
  if (zeroForOne) {
    if (amountIn === 0n) return p;
    const n = liquidity << 96n, product = amountIn * p;
    // The two forms round differently, and Uniswap picks one by overflow. Keep both.
    if (product <= MAX256 && n + product <= MAX256) return mulDivUp(n, p, n + product);
    return divUp(n, n / p + amountIn);
  }
  const next = p + mulDiv(amountIn, Q96, liquidity);
  return next <= MAX160 ? next : fail('OVERFLOW');
}
/** One exact-input step. Amounts are positive. */
export function swapStep(price, target, liquidity, remaining, feePips) {
  const zeroForOne = price >= target;
  const lessFee = mulDiv(remaining, PIPS - feePips, PIPS);
  let amountIn = zeroForOne ? amount0Delta(target, price, liquidity, true) : amount1Delta(price, target, liquidity, true);
  let next, fee;
  if (lessFee >= amountIn) {
    next = target;
    fee = feePips === PIPS ? amountIn : mulDivUp(amountIn, feePips, PIPS - feePips);
  } else {
    amountIn = lessFee;
    next = nextSqrtPriceFromInput(price, liquidity, lessFee, zeroForOne);
    fee = remaining - amountIn;
  }
  const amountOut = zeroForOne ? amount1Delta(next, price, liquidity, false) : amount0Delta(price, next, liquidity, false);
  return { next, amountIn, amountOut, fee };
}

// ---------------------------------------------------------------- pools
/** The next step boundary. Uniswap stops at the edge of each 256-tick word even when no tick there is initialized. */
export function nextBoundary(ticks, tick, spacing, zeroForOne) {
  const c = Math.floor(tick / spacing) + (zeroForOne ? 0 : 1); // floor, also for negative ticks
  const word = Math.floor(c / 256), edge = (zeroForOne ? word * 256 : word * 256 + 255) * spacing;
  // `ticks` ascends, so a binary search finds the nearest initialized tick on the right side of `c`.
  let lo = 0, hi = ticks.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (zeroForOne ? ticks[m].tick <= c * spacing : ticks[m].tick < c * spacing) lo = m + 1; else hi = m; }
  const near = ticks[zeroForOne ? lo - 1 : lo];
  const best = near && Math.floor(near.tick / spacing / 256) === word ? near : null;
  return best ? { tick: best.tick, net: best.net, initialized: true } : { tick: edge, net: 0n, initialized: false };
}
/** Sells `amountIn`, or as much as the pool can absorb. */
export function sell(pool, amountIn) {
  let { sqrtPrice, tick, liquidity } = pool, left = amountIn, out = 0n;
  const limit = pool.zeroForOne ? MIN_SQRT + 1n : MAX_SQRT - 1n;
  while (left > 0n && sqrtPrice !== limit) {
    const b = nextBoundary(pool.ticks, tick, pool.spacing, pool.zeroForOne);
    const bt = Math.max(MIN_TICK, Math.min(MAX_TICK, b.tick));
    const edge = sqrtPriceAtTick(bt);
    const target = pool.zeroForOne ? (edge > limit ? edge : limit) : (edge < limit ? edge : limit);
    const start = sqrtPrice;
    const s = swapStep(sqrtPrice, target, liquidity, left, pool.fee);
    sqrtPrice = s.next; left -= s.amountIn + s.fee; out += s.amountOut;
    if (sqrtPrice === edge) {
      if (b.initialized) {
        liquidity += pool.zeroForOne ? -b.net : b.net;
        if (liquidity < 0n || liquidity > MAX128) fail('BAD_LIQUIDITY');
      }
      tick = pool.zeroForOne ? bt - 1 : bt;
    } else if (sqrtPrice !== start) tick = tickAtSqrtPrice(sqrtPrice);
  }
  return { used: amountIn - left, out, state: { ...pool, sqrtPrice, tick, liquidity } };
}
/** Splits a sale across pools in 64 slices, then prices each pool's share as one swap. */
export function route(pools, amount) {
  const share = pools.map(() => 0n);
  if (pools.length === 1) share[0] = amount;
  else {
    const states = pools.slice(), quotes = pools.map(() => null);
    const slice = divUp(amount, SLICES);
    let left = amount, size = 0n;
    while (left > 0n) {
      const next = slice < left ? slice : left;
      if (next !== size) { size = next; quotes.fill(null); }
      let best = -1;
      // Only the pool that took the last slice has changed, so every other quote still holds.
      states.forEach((p, i) => { const q = (quotes[i] ??= sell(p, size)); if (q.out > 0n && (best < 0 || q.out > quotes[best].out)) best = i; });
      if (best < 0) break;
      const pick = quotes[best];
      states[best] = pick.state; share[best] += pick.used; left -= pick.used; quotes[best] = null;
    }
  }
  const total = (legs) => ({ legs, used: legs.reduce((s, l) => s + l.used, 0n), out: legs.reduce((s, l) => s + l.out, 0n) });
  const price = (shares) => total(pools.map((p, i) => { const q = sell(p, shares[i]); return { used: q.used, out: q.out }; }));
  let best = price(share);
  // Never do worse than sending everything to one pool. The lowest index wins a tie.
  if (pools.length > 1) pools.forEach((_, i) => { const r = price(pools.map((__, j) => (i === j ? amount : 0n))); if (r.out > best.out) best = r; });
  return best;
}
/** Value of `amount` at the pool's current price, rounded down, before fees. */
export function spotValue(pool, amount) {
  const p = pool.sqrtPrice;
  return pool.zeroForOne ? mulDiv(mulDiv(amount, p, Q96), p, Q96) : mulDiv(mulDiv(amount, Q96, p), Q96, p);
}

// ---------------------------------------------------------------- launch curve and vesting
export function curveBuy({ x, y, k, feeBps }, ethIn) {
  const fee = divUp(ethIn * feeBps, BPS), net = ethIn - fee, x2 = x + net, y2 = divUp(k, x2);
  if (y2 > y) fail('BAD_CURVE');
  return { x: x2, y: y2, fee, out: y - y2 };
}
export function curveSell({ x, y, k, feeBps, x0 }, tokensIn) {
  const y2 = y + tokensIn;
  if (y2 > k / x0) fail('EXCEEDS_CIRCULATING'); // k = x0 * y0, so this is y2 > y0
  const x2 = divUp(k, y2);
  if (x2 > x) fail('BAD_CURVE');
  const gross = x - x2, fee = divUp(gross * feeBps, BPS);
  return { x: x2, y: y2, fee, out: gross - fee };
}
export function vested(total, start, cliff, duration, t) {
  if (t < cliff || t < start) return 0n;
  if (t >= start + duration) return total;
  return mulDiv(total, t - start, duration);
}

// ---------------------------------------------------------------- snapshot file
const dec = (s) => (/^(0|[1-9][0-9]{0,77})$/.test(s) && BigInt(s) <= MAX256 ? BigInt(s) : fail('BAD_NUMBER'));
const int = (s) => (/^(0|-?[1-9][0-9]{0,38})$/.test(s) ? BigInt(s) : fail('BAD_NUMBER'));
const addr = (s) => (/^0x[0-9a-f]{40}$/.test(s) ? s : fail('BAD_ADDRESS'));
const small = (s, max) => { const n = dec(s); return n <= BigInt(max) ? Number(n) : fail('BAD_NUMBER'); };

export function run(text) {
  if (!text.endsWith('\n') || /[^\x20-\x7e\n]/.test(text)) fail('BAD_ENCODING');
  const lines = text.slice(0, -1).split('\n').map((l) => l.split(','));
  let at = 0;
  const take = (key, n) => { const l = lines[at++]; return l && l[0] === key && l.length === n + 1 ? l.slice(1) : fail('BAD_HEADER'); };
  if (take('kireal-snapshot', 1)[0] !== '1') fail('BAD_VERSION');
  dec(take('chain', 1)[0]); take('block', 2).forEach(dec);
  const [token, tokenDec] = take('token', 2); addr(token); small(tokenDec, 255);
  const [quote, quoteDec] = take('quote', 2); addr(quote); small(quoteDec, 255);
  const supply = dec(take('supply', 1)[0]);
  let held = 0n, last = '', body = 0;
  for (; lines[at]?.[0] === 'x'; at++, body++) {
    const l = lines[at]; if (l.length !== 4) fail('BAD_LINE');
    const a = addr(l[1]); if (a <= last) fail('BAD_ORDER'); last = a;
    if (!['burn', 'pool', 'lock'].includes(l[2])) fail('BAD_LINE');
    held += dec(l[3]);
  }
  if (held > supply) fail('SUPPLY_MISMATCH');
  const pools = []; last = '';
  for (; lines[at]?.[0] === 'p'; ) {
    const l = lines[at++]; body++; if (l.length !== 10) fail('BAD_LINE');
    const [, kind, id, dir, price, tick, liq, fee, spacing, count] = l;
    if (kind !== 'v3' && kind !== 'v4') fail('BAD_LINE');
    if (!(kind === 'v3' ? /^0x[0-9a-f]{40}$/ : /^0x[0-9a-f]{64}$/).test(id)) fail('BAD_ADDRESS');
    if (kind + id <= last) fail('BAD_ORDER'); last = kind + id;
    if (dir !== '0' && dir !== '1') fail('BAD_LINE');
    const p = { kind, id, zeroForOne: dir === '1', sqrtPrice: dec(price), tick: Number(int(tick)), liquidity: dec(liq), fee: dec(fee), spacing: small(spacing, 32767), ticks: [] };
    if (p.sqrtPrice <= MIN_SQRT || p.sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
    if (Math.abs(p.tick) > MAX_TICK || p.spacing < 1 || p.fee >= PIPS || p.liquidity > MAX128) fail('BAD_LINE');
    let prev = -Infinity;
    for (let n = small(count, 20000); n > 0; n--) {
      const t = lines[at++]; body++; if (!t || t[0] !== 'i' || t.length !== 3) fail('BAD_LINE');
      const k = Number(int(t[1])), net = int(t[2]);
      if (Math.abs(k) > MAX_TICK || k % p.spacing !== 0 || k <= prev) fail('BAD_ORDER'); prev = k;
      if (p.zeroForOne ? k > p.tick : k <= p.tick) fail('BAD_ORDER');
      p.ticks.push({ tick: k, net });
    }
    pools.push(p);
  }
  // Pools whose hook can change a swap. The engine can't model them, so it carries the chain's own quotes.
  const hooked = []; last = '';
  for (; lines[at]?.[0] === 'h'; ) {
    const l = lines[at++]; body++; if (l.length !== 5) fail('BAD_LINE');
    const [, id, dir, price, count] = l;
    if (!/^0x[0-9a-f]{64}$/.test(id)) fail('BAD_ADDRESS');
    if (id <= last) fail('BAD_ORDER'); last = id;
    if (dir !== '0' && dir !== '1') fail('BAD_LINE');
    const h = { id, zeroForOne: dir === '1', sqrtPrice: dec(price), quotes: new Map() };
    if (h.sqrtPrice <= MIN_SQRT || h.sqrtPrice >= MAX_SQRT) fail('BAD_PRICE');
    let prev = -1;
    for (let n = small(count, SIZES.length); n > 0; n--) {
      const q = lines[at++]; body++; if (!q || q[0] !== 'q' || q.length !== 3) fail('BAD_LINE');
      const k = SIZES.indexOf(small(q[1], 10000)); if (k <= prev) fail('BAD_ORDER'); prev = k;
      h.quotes.set(SIZES[k], dec(q[2]));
    }
    hooked.push(h);
  }
  if (dec(take('end', 1)[0]) !== BigInt(body) || at !== lines.length) fail('BAD_END');
  if (pools.length + hooked.length === 0 || pools.length > 8 || hooked.length > 8) fail('BAD_POOLS');
  const sellable = supply - held; if (sellable === 0n) fail('NOTHING_SELLABLE');

  // The reference price comes from the pool with the most to give for the whole supply.
  // A hooked pool counts with its largest quoted size. Earlier pools win a tie.
  let ref = null, name = '', most = -1n;
  pools.forEach((p, i) => { const o = sell(p, sellable).out; if (o > most) { most = o; ref = p; name = `p${i}`; } });
  hooked.forEach((h, i) => { const o = [...h.quotes.values()].at(-1) ?? 0n; if (o > most) { most = o; ref = h; name = `h${i}`; } });
  const face = spotValue(ref, sellable), rows = [];
  for (const bps of SIZES) {
    const amount = mulDiv(sellable, BigInt(bps), BPS);
    const r = pools.length ? route(pools, amount) : { legs: [], used: 0n, out: 0n };
    rows.push(`s,${bps},${amount},${r.used},${r.out},${spotValue(ref, amount)}`);
    r.legs.forEach((l, i) => { if (l.used > 0n) rows.push(`l,${bps},${i},${l.used},${l.out}`); });
    let best = pools.length ? 'engine' : 'none', top = r.out;
    hooked.forEach((h, i) => { const q = h.quotes.get(bps); if (q === undefined) return; rows.push(`q,${bps},${i},${q}`); if (q > top || best === 'none') { best = `h${i}`; top = q; } });
    rows.push(`b,${bps},${best},${top}`);
  }
  const result = ['kireal-result,1', `snapshot,${keccak256(toBytes(text))}`, `sellable,${sellable}`, `reference,${name}`, `face,${face}`, ...rows, `end,${rows.length}`].join('\n') + '\n';
  return { result, hash: keccak256(toBytes(result)), pools, hooked, sellable };
}
```

## 11. Vektor uji kanonik

Simpan persis di `engine/vectors/`.

### S1 · Satu pool v3, satu rentang

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,1000000000000000000000000
p,v3,0x1111111111111111111111111111111111111111,1,250478961935618224900932327,-115140,1000000000000000000000,10000,200,1
i,-887200,1000000000000000000000
end,2
```

Hasil:

```
kireal-result,1
snapshot,0xfaade8b4a1fa3fc4d58e5dfc7d8e9c5d174204d6ffe4c7216bbd98d152bba7a5
sellable,1000000000000000000000000
reference,p0
face,9995012510097544967
s,10,1000000000000000000000,1000000000000000000000,9864188716405785,9995012510097544
l,10,0,1000000000000000000000,9864188716405785
b,10,engine,9864188716405785
s,50,5000000000000000000000,5000000000000000000000,48712984388818081,49975062550487724
l,50,0,5000000000000000000000,48712984388818081
b,50,engine,48712984388818081
s,100,10000000000000000000000,10000000000000000000000,95947585248207805,99950125100975449
l,100,0,10000000000000000000000,95947585248207805
b,100,engine,95947585248207805
s,500,50000000000000000000000,50000000000000000000000,427804420831056321,499750625504877248
l,500,0,50000000000000000000000,427804420831056321
b,500,engine,427804420831056321
s,1000,100000000000000000000000,100000000000000000000000,753629648248379386,999501251009754496
l,1000,0,100000000000000000000000,753629648248379386
b,1000,engine,753629648248379386
s,2500,250000000000000000000000,250000000000000000000000,1387831295893087668,2498753127524386241
l,2500,0,250000000000000000000000,1387831295893087668
b,2500,engine,1387831295893087668
s,5000,500000000000000000000000,500000000000000000000000,1928909409724295915,4997506255048772483
l,5000,0,500000000000000000000000,1928909409724295915
b,5000,engine,1928909409724295915
s,10000,1000000000000000000000000,1000000000000000000000000,2395971933187293172,9995012510097544967
l,10000,0,1000000000000000000000000,2395971933187293172
b,10000,engine,2395971933187293172
end,24
```

`reportHash`: `0xf1cc2d6fd58cc10152cb5cc75049f52a61e471eac41e90e75fa9f49a324581b4`

### S2 · Pool v3 dan v4 dengan arah berbeda, tick dilewati, burn, pool, dan lock

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,1000000000000000000000000000
x,0x000000000000000000000000000000000000dead,burn,100000000000000000000000000
x,0x1111111111111111111111111111111111111111,pool,50000000000000000000000000
x,0x8888888888888888888888888888888888888888,lock,200000000000000000000000000
p,v3,0x1111111111111111111111111111111111111111,1,7921238906622174351166847,-184220,80000000000000000000000,3000,60,2
i,-887220,20000000000000000000000
i,-190200,60000000000000000000000
p,v4,0x2222222222222222222222222222222222222222222222222222222222222222,0,787699226404252989995952247070296,184100,45000000000000000000000,10000,200,2
i,190000,-15000000000000000000000
i,887200,-30000000000000000000000
end,9
```

Hasil:

```
kireal-result,1
snapshot,0xe14023ad3703982bf8e7eb257196bb91aee43a41d7db52b533e61dbba3df7b62
sellable,650000000000000000000000000
reference,p0
face,6497412101884267907
s,10,650000000000000000000000,650000000000000000000000,6500738189565080,6497412101884267
l,10,1,650000000000000000000000,6500738189565080
b,10,engine,6500738189565080
s,50,3250000000000000000000000,3250000000000000000000000,32381366625087427,32487060509421339
l,50,0,1371093750000000000000000,13641058032104575
l,50,1,1878906250000000000000000,18740308592982852
b,50,engine,32381366625087427
s,100,6500000000000000000000000,6500000000000000000000000,64578188247788117,64974121018842679
l,100,0,3453125000000000000000000,34266514173071843
l,100,1,3046875000000000000000000,30311674074716274
b,100,engine,64578188247788117
s,500,32500000000000000000000000,32500000000000000000000000,316296717771673972,324870605094213395
l,500,0,19804687500000000000000000,192620877539806014
l,500,1,12695312500000000000000000,123675840231867958
b,500,engine,316296717771673972
s,1000,65000000000000000000000000,65000000000000000000000000,616997994484104318,649741210188426790
l,1000,0,40625000000000000000000000,385363350959768236
l,1000,1,24375000000000000000000000,231634643524336082
b,1000,engine,616997994484104318
s,2500,162500000000000000000000000,162500000000000000000000000,1436316544119095425,1624353025471066976
l,2500,0,104101562500000000000000000,918358402590208385
l,2500,1,58398437500000000000000000,517958141528887040
b,2500,engine,1436316544119095425
s,5000,325000000000000000000000000,325000000000000000000000000,2577092097193563547,3248706050942133953
l,5000,0,208203125000000000000000000,1647549076701147768
l,5000,1,116796875000000000000000000,929543020492415779
b,5000,engine,2577092097193563547
s,10000,650000000000000000000000000,650000000000000000000000000,4124827598968845995,6497412101884267907
l,10000,0,365625000000000000000000000,2424481087209453421
l,10000,1,284375000000000000000000000,1700346511759392574
b,10000,engine,4124827598968845995
end,31
```

`reportHash`: `0x2c2454b24a1924e6f8f9135067e72e37cde893f0d5f3d4846a719c8fedc84288`

### S3 · Pool habis sebelum semua terjual

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,1000000000000000000000
p,v3,0x3333333333333333333333333333333333333333,1,79228162514264337593543950336,0,100000000000000000000,3000,60,1
i,-600,100000000000000000000
end,2
```

Hasil:

```
kireal-result,1
snapshot,0xac2b479e55c92b4623f76116fc2557dc8f98c71ac340753101c348c031f83393
sellable,1000000000000000000000
reference,p0
face,1000000000000000000000
s,10,1000000000000000000,1000000000000000000,987158034397061298,1000000000000000000
l,10,0,1000000000000000000,987158034397061298
b,10,engine,987158034397061298
s,50,5000000000000000000,3054462224264067921,2955301087913716968,5000000000000000000
l,50,0,3054462224264067921,2955301087913716968
b,50,engine,2955301087913716968
s,100,10000000000000000000,3054462224264067921,2955301087913716968,10000000000000000000
l,100,0,3054462224264067921,2955301087913716968
b,100,engine,2955301087913716968
s,500,50000000000000000000,3054462224264067921,2955301087913716968,50000000000000000000
l,500,0,3054462224264067921,2955301087913716968
b,500,engine,2955301087913716968
s,1000,100000000000000000000,3054462224264067921,2955301087913716968,100000000000000000000
l,1000,0,3054462224264067921,2955301087913716968
b,1000,engine,2955301087913716968
s,2500,250000000000000000000,3054462224264067921,2955301087913716968,250000000000000000000
l,2500,0,3054462224264067921,2955301087913716968
b,2500,engine,2955301087913716968
s,5000,500000000000000000000,3054462224264067921,2955301087913716968,500000000000000000000
l,5000,0,3054462224264067921,2955301087913716968
b,5000,engine,2955301087913716968
s,10000,1000000000000000000000,3054462224264067921,2955301087913716968,1000000000000000000000
l,10000,0,3054462224264067921,2955301087913716968
b,10000,engine,2955301087913716968
end,24
```

`reportHash`: `0xc5f35abab39d7926a38aa0c0eb18cf25a9735be408c161cf8c442be631bd98b4`

### S4 · Hanya pool ber-hook, sebagian ukuran ditolak quoter

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,1000000000000000000000000
h,0x4444444444444444444444444444444444444444444444444444444444444444,1,250478961935618224900932327,3
q,10,9700000000000000
q,50,48000000000000000
q,100,94000000000000000
end,4
```

Hasil:

```
kireal-result,1
snapshot,0x82d57eb402f350e509f6bf25c7ea0d8c7aeb71a460ca0cceec6e9ca91d7391ba
sellable,1000000000000000000000000
reference,h0
face,9995012510097544967
s,10,1000000000000000000000,0,0,9995012510097544
q,10,0,9700000000000000
b,10,h0,9700000000000000
s,50,5000000000000000000000,0,0,49975062550487724
q,50,0,48000000000000000
b,50,h0,48000000000000000
s,100,10000000000000000000000,0,0,99950125100975449
q,100,0,94000000000000000
b,100,h0,94000000000000000
s,500,50000000000000000000000,0,0,499750625504877248
b,500,none,0
s,1000,100000000000000000000000,0,0,999501251009754496
b,1000,none,0
s,2500,250000000000000000000000,0,0,2498753127524386241
b,2500,none,0
s,5000,500000000000000000000000,0,0,4997506255048772483
b,5000,none,0
s,10000,1000000000000000000000000,0,0,9995012510097544967
b,10000,none,0
end,19
```

`reportHash`: `0xd8d0826376d0d4be1912983ad5d3de88abe27df55c71f816aa611fee859025f3`

### S5 · Pool persis dan pool ber-hook bersamaan

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,1000000000000000000000000
p,v3,0x1111111111111111111111111111111111111111,1,250478961935618224900932327,-115140,10000000000000000000,10000,200,1
i,-887200,10000000000000000000
h,0x4444444444444444444444444444444444444444444444444444444444444444,1,250478961935618224900932327,2
q,10,9700000000000000
q,10000,1500000000000000000
end,5
```

Hasil:

```
kireal-result,1
snapshot,0x051230b6c3a1a43440d1a3629933a4d3f644883ceb95bff30f9c61f1f6ce4233
sellable,1000000000000000000000000
reference,h0
face,9995012510097544967
s,10,1000000000000000000000,1000000000000000000000,7536296482483793,9995012510097544
l,10,0,1000000000000000000000,7536296482483793
q,10,0,9700000000000000
b,10,h0,9700000000000000
s,50,5000000000000000000000,5000000000000000000000,19289094097242959,49975062550487724
l,50,0,5000000000000000000000,19289094097242959
b,50,engine,19289094097242959
s,100,10000000000000000000000,10000000000000000000000,23959719331872931,99950125100975449
l,100,0,10000000000000000000000,23959719331872931
b,100,engine,23959719331872931
s,500,50000000000000000000000,50000000000000000000000,29716025726908973,499750625504877248
l,500,0,50000000000000000000000,29716025726908973
b,500,engine,29716025726908973
s,1000,100000000000000000000000,100000000000000000000000,30636062390391179,999501251009754496
l,1000,0,100000000000000000000000,30636062390391179
b,1000,engine,30636062390391179
s,2500,250000000000000000000000,250000000000000000000000,31215947804327704,2498753127524386241
l,2500,0,250000000000000000000000,31215947804327704
b,2500,engine,31215947804327704
s,5000,500000000000000000000000,500000000000000000000000,31414152221421215,4997506255048772483
l,5000,0,500000000000000000000000,31414152221421215
b,5000,engine,31414152221421215
s,10000,1000000000000000000000000,1000000000000000000000000,31514201304326615,9995012510097544967
l,10000,0,1000000000000000000000000,31514201304326615
q,10000,0,1500000000000000000
b,10000,h0,1500000000000000000
end,26
```

`reportHash`: `0x1e2a594cdc9194557fb6ab58dac7a343d4f9a83935428479c51a30ae71c6f921`

### S6 · Tick spacing 1, melewati kata tick kosong, dan pool yang terakhir berhenti tepat di batas tick (`tick` = tick harga − 1)

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,100000000000000000000000
p,v4,0x6666666666666666666666666666666666666666666666666666666666666666,1,78754240422856966435523493930,-121,50000000000000000000,3997,1,2
i,-2000,-25000000000000000000
i,-1500,5000000000000000000
end,3
```

Hasil:

```
kireal-result,1
snapshot,0xe2ee46dec3f92fcae1dc3fe030b36eab45db1106e99d81f8b8408d82902237a3
sellable,100000000000000000000000
reference,p0
face,98807230566561618195575
s,10,100000000000000000000,100000000000000000000,39218176386282319256,98807230566561618195
l,10,0,100000000000000000000,39218176386282319256
b,10,engine,39218176386282319256
s,50,500000000000000000000,500000000000000000000,59094903869830270558,494036152832808090977
l,50,0,500000000000000000000,59094903869830270558
b,50,engine,59094903869830270558
s,100,1000000000000000000000,1000000000000000000000,63097546003427800274,988072305665616181955
l,100,0,1000000000000000000000,63097546003427800274
b,100,engine,63097546003427800274
s,500,5000000000000000000000,5000000000000000000000,66713420588486995982,4940361528328080909778
l,500,0,5000000000000000000000,66713420588486995982
b,500,engine,66713420588486995982
s,1000,10000000000000000000000,10000000000000000000000,67194817613749241049,9880723056656161819556
l,1000,0,10000000000000000000000,67194817613749241049
b,1000,engine,67194817613749241049
s,2500,25000000000000000000000,25000000000000000000000,67487011905628249864,24701807641640404548893
l,2500,0,25000000000000000000000,67487011905628249864
b,2500,engine,67487011905628249864
s,5000,50000000000000000000000,50000000000000000000000,67584976671241909101,49403615283280809097787
l,5000,0,50000000000000000000000,67584976671241909101
b,5000,engine,67584976671241909101
s,10000,100000000000000000000000,100000000000000000000000,67634066000307435636,98807230566561618195575
l,10000,0,100000000000000000000000,67634066000307435636
b,10000,engine,67634066000307435636
end,24
```

`reportHash`: `0xb54cd3c567e1f6f464cfc1da0b25cc715bb6f1be9d418dadbca699fad5e8f6e7`

### S7 · Arah `0`, celah tanpa likuiditas, lalu pool habis

Snapshot:

```
kireal-snapshot,1
chain,46630
block,123456,1767225600
token,0x7777777777777777777777777777777777777777,18
quote,0x0000000000000000000000000000000000000000,18
supply,100000000000000000000000
p,v3,0x5555555555555555555555555555555555555555,0,79462218954572724174121879631,59,7000000000000000000,500,10,3
i,60,-7000000000000000000
i,100,90000000000000000000
i,2660,-90000000000000000000
end,4
```

Hasil:

```
kireal-result,1
snapshot,0x185a5740c06f563f921c3553a5c39e633cf08c1be9ac004f0237e12ce935887e
sellable,100000000000000000000000
reference,p0
face,99411766406571428643480
s,10,100000000000000000000,12357241640944736421,10759112234074442263,99411766406571428643
l,10,0,12357241640944736421,10759112234074442263
b,10,engine,10759112234074442263
s,50,500000000000000000000,12357241640944736421,10759112234074442263,497058832032857143217
l,50,0,12357241640944736421,10759112234074442263
b,50,engine,10759112234074442263
s,100,1000000000000000000000,12357241640944736421,10759112234074442263,994117664065714286434
l,100,0,12357241640944736421,10759112234074442263
b,100,engine,10759112234074442263
s,500,5000000000000000000000,12357241640944736421,10759112234074442263,4970588320328571432174
l,500,0,12357241640944736421,10759112234074442263
b,500,engine,10759112234074442263
s,1000,10000000000000000000000,12357241640944736421,10759112234074442263,9941176640657142864348
l,1000,0,12357241640944736421,10759112234074442263
b,1000,engine,10759112234074442263
s,2500,25000000000000000000000,12357241640944736421,10759112234074442263,24852941601642857160870
l,2500,0,12357241640944736421,10759112234074442263
b,2500,engine,10759112234074442263
s,5000,50000000000000000000000,12357241640944736421,10759112234074442263,49705883203285714321740
l,5000,0,12357241640944736421,10759112234074442263
b,5000,engine,10759112234074442263
s,10000,100000000000000000000000,12357241640944736421,10759112234074442263,99411766406571428643480
l,10000,0,12357241640944736421,10759112234074442263
b,10000,engine,10759112234074442263
end,24
```

`reportHash`: `0x2fda79b407dee7a063746b37f6d93754013c7d5fc8f152d1d14fc46be6fe48eb`

### Fungsi tunggal

`M = 2²⁵⁶ − 1`.

| Pemanggilan | Hasil |
|---|---|
| `sqrtPriceAtTick(-887272)` | `4295128739` |
| `sqrtPriceAtTick(-1)` | `79224201403219477170569942574` |
| `sqrtPriceAtTick(0)` | `79228162514264337593543950336` |
| `sqrtPriceAtTick(1)` | `79232123823359799118286999568` |
| `sqrtPriceAtTick(887271)` | `1461373636630004318706518188784493106690254656249` |
| `sqrtPriceAtTick(887272)` | `1461446703485210103287273052203988822378723970342` |
| `tickAtSqrtPrice(4295128739)` | `-887272` |
| `tickAtSqrtPrice(79228162514264337593543950336)` | `0` |
| `tickAtSqrtPrice(79228162514264337593543950335)` | `-1` |
| `tickAtSqrtPrice(1461446703485210103287273052203988822378723970341)` | `887271` |
| `tickAtSqrtPrice(1461446703485210103287273052203988822378723970342)` | `BAD_PRICE` |
| `mulDiv(M,M-1,M)` | `115792089237316195423570985008687907853269984665640564039457584007913129639934` |
| `mulDivUp(1,1,3)` | `1` |
| `mulDiv(M,2,1)` | `OVERFLOW` |
| `mulDiv(1,1,0)` | `DIV_ZERO` |
| `amount0Delta(tick -60,0,1e18,up)` | `3004354062741926` |
| `amount0Delta(tick -60,0,1e18,down)` | `3004354062741925` |
| `amount1Delta(tick -60,0,1e18,up)` | `2995354955910781` |
| `swapStep(tick 0 -> -60, L 1e18, in 1e15, fee 3000)` | `next:79149250711305166342700278159 amountIn:997000000000000 amountOut:996006981039903 fee:3000000000000` |
| `swapStep(tick 0 -> -60, L 1e18, in 1e18, fee 3000)` | `next:78990846045029531151608375686 amountIn:3004354062741926 amountOut:2995354955910780 fee:9040182736436` |
| `curveBuy(1 ETH)` | `x:1990000000000000000 y:539196075879396984924623116 fee:10000000000000000 out:533804115120603015075376884` |
| `curveSell(all)` | `x:1000000000000000000 y:1073000191000000000000000000 fee:9900000000000000 out:980100000000000000` |
| `curveSell(all+1)` | `EXCEEDS_CIRCULATING` |
| `vested(1000,start 100,cliff 200,duration 1000,t 99)` | `0` |
| `vested(1000,start 100,cliff 200,duration 1000,t 199)` | `0` |
| `vested(1000,start 100,cliff 200,duration 1000,t 200)` | `100` |
| `vested(1000,start 100,cliff 200,duration 1000,t 650)` | `550` |
| `vested(1000,start 100,cliff 200,duration 1000,t 1099)` | `999` |
| `vested(1000,start 100,cliff 200,duration 1000,t 1100)` | `1000` |

Keadaan awal contoh curve: `x0 = 1e18`, `y0 = 1073000191e18`, fee 100 bps, membeli dengan 1 ETH lalu menjual semuanya.

### Galat

| Masukan | Kode |
|---|---|
| Tanpa `\n` penutup | `BAD_ENCODING` |
| `supply` dengan nol di depan | `BAD_NUMBER` |
| Jumlah pada `end` salah | `BAD_END` |
| Baris `x` lebih besar dari `supply` | `SUPPLY_MISMATCH` |
| Baris `x` sama dengan `supply` | `NOTHING_SELLABLE` |
| Tidak ada pool | `BAD_POOLS` |
| `liquidityNet` lebih besar dari likuiditas saat tick dilewati | `BAD_LIQUIDITY` |
| Tick di atas harga sekarang untuk arah `1` | `BAD_ORDER` |
| Baris `q` tidak urut | `BAD_ORDER` |

### Vektor acak

`workbench` membuat 10.000 snapshot acak (benih dicatat di laporan), lalu menuntut hasil identik byte demi byte dari kedua mesin. Rumusnya juga dicocokkan ulang dengan `@uniswap/v3-sdk` dan `KirealMath`.
