import "server-only";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import type { Report } from "@/lib/api";
import { amountText, countText, momentText } from "@/lib/format";
import { answerOf, answerText, exitShare, quoteUnit, warningsOf } from "@/lib/report";
import { isProduction, networkName } from "@/lib/site";
import { FIELD, streakFor } from "@/lib/streak";
import { MARK, NAME } from "./brand";
import { drawableNote, drawableSymbol, linesOf, PLACE } from "./text";

export const PICTURE = { size: { width: 1200, height: 630 }, contentType: "image/png" } as const;

const [BG, SURFACE, INK, MUTED, STREAK] = ["#f1f3f6", "#ffffff", "#171a21", "#545c6b", "#8e1b52"];
const TONES = { warn: "#7f4f00", danger: "#b0271b" } as const;
const HATCH = "#7d8696";
const EDGE = 64;
const WIDTH = PICTURE.size.width - 2 * EDGE;
const row: CSSProperties = { display: "flex" };
const column: CSSProperties = { display: "flex", flexDirection: "column" };

/** People also see a picture without the site around it, so one from the test network says that it is. */
const BLOCK = isProduction ? "Block" : `${networkName}, block`;

/** The size of the letters at which an answer with this many of them takes two lines. */
const ANSWER_SIZES = [
  [60, 56],
  [86, 52],
  [92, 48],
  [98, 44],
  [104, 40],
] as const;

/** What stands above an answer that needs a warning. A line has room for at least this many letters of a sentence. */
const NOTE = { size: 24, line: 32, letters: 84, gap: 16, after: 26 } as const;
/** From the first warning to the lower edge. */
const ROOM = 436;
/** The face value above its box. */
const CAPTION = 57;

/**
 * The picture of a report: the answer, the token and its block, and Face and Content with the report's own streak. What
 * to know before using its numbers stands above them.
 */
export function reportImage(report: Report, seconds: number): Promise<ImageResponse> {
  const { kind, face, exit, ratio, sold } = answerOf(report);
  const quote = quoteUnit(report.quote.asset);
  const text = answerText({ ...report, token: { ...report.token, symbol: PLACE } });
  const [answer, more] = linesOf(text, report.token.symbol);
  const symbol = drawableSymbol(report.token.symbol);
  const notes = warningsOf(report).map(({ tone, title, text: about }) => {
    const text = `${title}. ${drawableNote(about)}`;
    return { color: TONES[tone], title: `${title}.`, text, lines: Math.ceil(text.length / NOTE.letters) };
  });
  // What was wrong with the numbers of a report matters more than another sentence about them.
  const rest = report.correction ? "" : more;
  const size = Math.min(
    ANSWER_SIZES.find(([length]) => answer.length <= length)?.[1] ?? 36,
    report.correction ? 44 : Number.POSITIVE_INFINITY,
  );
  // If the pools run dry, that takes a second line.
  const [restSize, restHeight, height] = !rest ? [0, 0, 220] : sold === null ? [30, 55, 168] : [26, 84, 140];
  const above =
    NOTE.line * notes.reduce((sum, { lines }) => sum + lines, 0) + NOTE.gap * (notes.length - 1) + NOTE.after;
  return respond(
    <Sheet
      isFull={notes.length > 0}
      about={
        <div style={{ ...column, alignItems: "flex-end", fontSize: 24, color: MUTED }}>
          <div style={{ ...row, alignItems: "center" }}>
            {symbol && <span style={{ marginRight: 14, fontWeight: 500, color: INK }}>{symbol}</span>}
            <span style={{ fontFamily: "JetBrains Mono", fontSize: 21 }}>{report.token.address}</span>
          </div>
          <span>{`${BLOCK} ${countText(Number(report.blockNumber))}, ${momentText(report.blockTime)}`}</span>
        </div>
      }
    >
      {notes.map(({ color, title, text, lines }, i) => (
        <div
          key={title}
          style={{
            ...row,
            marginBottom: i === notes.length - 1 ? NOTE.after : NOTE.gap,
            borderLeft: `4px solid ${color}`,
            paddingLeft: 20,
          }}
        >
          <Words
            text={text}
            part={title}
            color={color}
            style={{
              fontSize: NOTE.size,
              lineHeight: NOTE.line / NOTE.size,
              // Long words can take a line more.
              maxHeight: NOTE.line * (lines + 1),
              overflow: "hidden",
            }}
          />
        </div>
      ))}
      <Words
        text={answer}
        part={kind === "none" ? null : amountText(exit, quote)}
        color={STREAK}
        style={{ fontSize: size, fontWeight: 500, lineHeight: 1.14, letterSpacing: "-0.015em" }}
      />
      {rest && (
        <Words
          text={rest}
          part={ratio}
          color={INK}
          style={{ marginTop: 14, fontSize: restSize, lineHeight: 1.35, color: MUTED }}
        />
      )}
      <FaceAndContent
        hash={report.hash}
        share={kind === "full" ? exitShare({ exit, face }) : null}
        face={amountText(face, quote)}
        exit={amountText(exit, quote)}
        height={notes.length === 0 ? height : Math.min(height, ROOM - above - 2.28 * size - restHeight - CAPTION)}
      />
    </Sheet>,
    seconds,
  );
}

/** The picture of the site, also for a token that has no report yet. */
export const siteImage = (seconds: number): Promise<ImageResponse> =>
  respond(
    <Sheet>
      <div style={{ width: 820, fontSize: 76, fontWeight: 500, lineHeight: 1.04, letterSpacing: "-0.025em" }}>
        See what a token can actually be sold for.
      </div>
      <div style={{ ...column, marginTop: 16, fontSize: 28, lineHeight: 1.35, color: MUTED }}>
        <span>Market cap assumes everyone sells at the last price.</span>
        <span>Kireal works out what the pools would really pay.</span>
      </div>
      <FaceAndContent hash="0x4b697265616c" share={0.36} height={124} />
    </Sheet>,
    seconds,
  );

async function respond(picture: ReactElement, seconds: number): Promise<ImageResponse> {
  // Written out, because the build looks for these paths to find out which files the server needs.
  const [regular, medium, mono] = await Promise.all([
    readFile(join(process.cwd(), "assets/share/instrument-sans-400.woff")),
    readFile(join(process.cwd(), "assets/share/instrument-sans-500.woff")),
    readFile(join(process.cwd(), "assets/share/jetbrains-mono-400.woff")),
  ]);
  return new ImageResponse(picture, {
    ...PICTURE.size,
    fonts: [
      { name: "Instrument Sans", data: regular, weight: 400 },
      { name: "Instrument Sans", data: medium, weight: 500 },
      { name: "JetBrains Mono", data: mono, weight: 400 },
    ],
    headers: { "Cache-Control": `public, max-age=${seconds}, s-maxage=${seconds}` },
  });
}

interface SheetProps {
  readonly about?: ReactNode;
  /**
   * Everything hangs from the top instead of standing on the lower edge. So if wide letters take a line more than
   * expected, that goes into the margin, and not over what stands above.
   */
  readonly isFull?: boolean;
  readonly children: ReactNode;
}

function Sheet({ about, isFull = false, children }: SheetProps) {
  return (
    <div
      style={{
        ...column,
        width: "100%",
        height: "100%",
        padding: `50px ${EDGE}px 56px`,
        background: BG,
        color: INK,
        fontFamily: "Instrument Sans",
      }}
    >
      <div style={{ ...row, justifyContent: "space-between", alignItems: "center" }}>
        <svg aria-hidden="true" width="189" height="56" viewBox="0 0 108 32">
          <path fill={INK} d={MARK.upright} />
          <path fill={STREAK} d={MARK.streak} />
          <path fill={INK} transform={NAME.transform} d={NAME.path} />
        </svg>
        {about}
      </div>
      <div style={{ ...column, flexGrow: 1, ...(isFull ? { paddingTop: 30 } : { justifyContent: "flex-end" }) }}>
        {children}
      </div>
    </div>
  );
}

interface WordsProps {
  readonly text: string;
  /** Has a color of its own, and stays on one line. */
  readonly part: string | null;
  readonly color: string;
  readonly style: CSSProperties & { readonly fontSize: number };
}

/** A paragraph. next/og can't give a part of a text its own color, so every word is a box. */
function Words({ text, part, color, style }: WordsProps) {
  const joined = part?.replaceAll(" ", "\u00a0");
  // A token can call itself ETH too. The amount that counts is the last one.
  const at = part ? text.lastIndexOf(part) : -1;
  const words = (part && at >= 0 ? text.slice(0, at) + joined + text.slice(at + part.length) : text).split(" ");
  return (
    <div style={{ ...row, flexWrap: "wrap", columnGap: style.fontSize * 0.2, ...style }}>
      {words.map((word, i) =>
        joined && word.startsWith(joined) ? (
          // biome-ignore lint/suspicious/noArrayIndexKey: the words of a picture never change places
          <div key={i} style={row}>
            <span style={{ fontWeight: 500, color }}>{joined}</span>
            {word.slice(joined.length)}
          </div>
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: the words of a picture never change places
          <span key={i}>{word}</span>
        ),
      )}
    </div>
  );
}

interface FaceAndContentProps {
  readonly hash: string;
  /** Exit value divided by face value, from 0 to 1. Null if nobody quoted the whole amount. */
  readonly share: number | null;
  /** The two values with their units. Without them the picture only explains itself. */
  readonly face?: string;
  readonly exit?: string;
  readonly height: number;
}

const GAP = 24;
const VALUE_SIZES = [46, 36, 28] as const;

/** The picture of components/report/face-and-content.tsx in one size, drawn without a browser. */
function FaceAndContent({ hash, share, face = "", exit = "", height }: FaceAndContentProps) {
  const { path, solid, end } = streakFor(hash, share ?? 0);
  const [from, to] = [(solid / FIELD) * WIDTH, (end / FIELD) * WIDTH];
  const needed = (size: number) => Math.max(120, exit.length * size * 0.56) + 2 * GAP;
  const isInside = (size: number) => from >= needed(size);
  const isOutside = (size: number) => WIDTH - to >= needed(size) + 40;
  const isLow = (size: number) => 48 + 1.12 * size <= height;
  const size = VALUE_SIZES.find((value) => isLow(value) && (isInside(value) || isOutside(value))) ?? 28;
  return (
    <div style={{ ...column, marginTop: 22 }}>
      <div style={{ ...row, justifyContent: "flex-end", marginBottom: 6, fontSize: 24, fontWeight: 500 }}>
        {`Face value ${face}`.trim()}
      </div>
      <div style={{ ...row, position: "relative", width: WIDTH, height, background: SURFACE }}>
        <svg
          aria-hidden="true"
          width={WIDTH}
          height={height}
          viewBox={`0 0 ${WIDTH} ${height}`}
          style={{ position: "absolute", top: 0, left: 0 }}
        >
          {share === null && (
            <>
              <pattern id="unknown" width="14" height="14" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <path d="M0 0V14" stroke={HATCH} strokeWidth="2" />
              </pattern>
              <rect width={WIDTH} height={height} fill="url(#unknown)" />
            </>
          )}
          <path d={path} transform={`scale(${WIDTH / FIELD} ${height / FIELD})`} fill={STREAK} />
          <rect x="1" y="1" width={WIDTH - 2} height={height - 2} fill="none" stroke={INK} strokeWidth="2" />
        </svg>
        {share === null ? (
          <div style={{ ...row, width: "100%", alignItems: "center", justifyContent: "center" }}>
            <span style={{ fontSize: 34, fontWeight: 500, WebkitTextStrokeWidth: 20, WebkitTextStrokeColor: SURFACE }}>
              Not quoted
            </span>
          </div>
        ) : isInside(size) ? (
          <div style={{ ...row, position: "absolute", bottom: 16, left: GAP, color: SURFACE }}>
            <ExitValue exit={exit} size={size} />
          </div>
        ) : (
          <div style={{ ...row, position: "absolute", top: 0, bottom: 0, left: to + 8, alignItems: "center" }}>
            <div style={{ width: 32, height: 2, marginRight: 12, background: STREAK }} />
            <div style={{ ...row, color: STREAK }}>
              <ExitValue exit={exit} size={size} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function ExitValue({ exit, size }: { readonly exit: string; readonly size: number }) {
  return (
    <div style={{ ...column, fontWeight: 500 }}>
      <span style={{ fontSize: 24, lineHeight: 1.3 }}>Exit value</span>
      {exit && <span style={{ fontSize: size, lineHeight: 1.12, letterSpacing: "-0.01em" }}>{exit}</span>}
    </div>
  );
}
