/** docs/12 section 7, and what Kireal never claims (AGENTS.md section 6). */
const NEVER =
  /\b(?:lorem|dummy|todo|audited|unaudited|beta|guaranteed|risk-free|scam|rug|trustless|experimental|undervalued)\b/i;
/** Words that can be right. A person has read every sentence in REVIEWED, and anything else fails. */
const SOMETIMES = /\b(?:demo|sample|safe|secure)\b|(?<![\d.,])100%/i;
/** Common words of the language that Kireal's own notes are in. None of them is an English word. */
const NOT_ENGLISH =
  /\b(?:yang|tidak|untuk|dengan|adalah|dari|atau|bukan|belum|sudah|bisa|akan|pada|kunci|laporan|jumlah|alamat|halaman|tautan|berkas|galat|coba|kembali|simpan|pilih|masukkan|silakan|gagal|berhasil|memuat|cari|harga|nilai|pengguna|dompet|jaringan)\b/i;
/** Everything but the letters of English. Signs and numbers of any kind are fine. */
const OTHER_LETTERS = /[^\P{L}A-Za-z]/u;

export interface Reviewed {
  readonly text: RegExp;
  /** Why the word is right there. */
  readonly reason: string;
}

const sentencesOf = (text: string) => text.split(/(?<=[.!?])\s+/);
const find = (texts: Iterable<string>, isWrong: (sentence: string) => boolean) => [
  ...new Set([...texts].flatMap(sentencesOf).filter(isWrong)),
];

/** Sentences with a word that may stand nowhere. */
export const forbiddenIn = (texts: Iterable<string>) => find(texts, (sentence) => NEVER.test(sentence));

/** Sentences with a word that needs a look, and that nobody has looked at yet. */
export const unreviewedIn = (texts: Iterable<string>, reviewed: readonly Reviewed[]) =>
  find(texts, (sentence) => SOMETIMES.test(sentence) && !reviewed.some(({ text }) => text.test(sentence)));

export const notEnglishIn = (texts: Iterable<string>) =>
  find(texts, (sentence) => OTHER_LETTERS.test(sentence) || NOT_ENGLISH.test(sentence));

/** Takes the names that other people gave their tokens out of a text. They may be anything. */
export function withoutNames(text: string, names: readonly string[]): string {
  if (names.length === 0) return text;
  const longest = names.toSorted((a, b) => b.length - a.length);
  const parts = longest.map((name) => name.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"));
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`, "gu"), "…");
}

type Environments = Readonly<Record<"rehearsal" | "staging" | "production", unknown>>;
const addressesOf = (place: unknown) => JSON.stringify(place).match(/0x[0-9a-f]{40}/g) ?? [];
/** What a text has that only exists on the networks for tests: their name, their number, or one of their addresses. */
export function fromTestNetworksIn(text: string, { production, ...tests }: Environments): string[] {
  const real = new Set(addressesOf(production));
  const lower = text.toLowerCase();
  const words = /testnet/.test(lower) ? ["the word testnet"] : [];
  const numbers = /(?<![0-9a-f])46630(?![0-9a-f])/.test(lower) ? ["the number 46630"] : [];
  const addresses = addressesOf(tests).filter((address) => !real.has(address) && lower.includes(address));
  return [...words, ...numbers, ...new Set(addresses)];
}
