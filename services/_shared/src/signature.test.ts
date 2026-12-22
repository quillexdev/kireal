import { describe, expect, it } from "vitest";
import { isPreviewToken, isSigned, previewToken, SIGNATURE_HEADER, sign } from "./signature.ts";

const SECRET = "a secret that nobody knows";
const PATH = "/v1/internal/launch";
const NOW = 1_800_000_000_000;

describe("a signature between Kireal's services", () => {
  it("is the HMAC of the method, the path and the time", () => {
    expect(SIGNATURE_HEADER).toBe("X-Kireal-Signature");
    // printf 'GET /v1/internal/launch 1800000000' | openssl dgst -sha256 -hmac 'a secret that nobody knows'
    const wanted = "1800000000.5319741fca132011340e0284b251ffe84ca3a81eda2e7daf1f0ef94a952bda78";
    expect(sign(SECRET, "GET", PATH, NOW)).toBe(wanted);
    expect(sign(SECRET, "get", PATH, NOW + 999)).toBe(wanted);
    expect(isSigned(SECRET, "get", PATH, wanted, NOW)).toBe(true);
  });

  it("is only good for one request, with one secret", () => {
    const signature = sign(SECRET, "GET", PATH, NOW);
    expect(isSigned(SECRET, "GET", PATH, signature, NOW)).toBe(true);
    expect(isSigned(SECRET, "POST", PATH, signature, NOW)).toBe(false);
    for (const path of ["/v1/launch", `${PATH}/`, `${PATH}?a=1`, PATH.toUpperCase(), ""]) {
      expect(isSigned(SECRET, "GET", path, signature, NOW), path).toBe(false);
    }
    for (const secret of ["", `${SECRET} `, SECRET.toUpperCase()]) {
      expect(isSigned(secret, "GET", PATH, signature, NOW), secret).toBe(false);
    }
  });

  it("is good for a minute, also when one of the two clocks is ahead", () => {
    const signature = sign(SECRET, "GET", PATH, NOW);
    const after = (ms: number) => isSigned(SECRET, "GET", PATH, signature, NOW + ms);
    expect([after(-60_000), after(-1), after(0), after(59_999), after(60_000)]).toEqual(Array(5).fill(true));
    expect([after(-60_001), after(60_001), after(3_600_000), after(-3_600_000)]).toEqual(Array(4).fill(false));
    // Nobody can make it younger.
    const [, mac] = signature.split(".");
    expect(isSigned(SECRET, "GET", PATH, `1800000100.${mac}`, NOW + 100_000)).toBe(false);
  });

  it("is refused if a single character of it is wrong", () => {
    const signature = sign(SECRET, "GET", PATH, NOW);
    const start = signature.indexOf(".") + 1;
    for (let i = start; i < signature.length; i++) {
      const wrong = `${signature.slice(0, i)}${signature[i] === "0" ? "1" : "0"}${signature.slice(i + 1)}`;
      expect(isSigned(SECRET, "GET", PATH, wrong, NOW), wrong).toBe(false);
    }
  });

  it("is refused if it isn't one", () => {
    const signature = sign(SECRET, "GET", PATH, NOW);
    const [at = "", mac = ""] = signature.split(".");
    for (const wrong of [
      undefined,
      "",
      ".",
      at,
      mac,
      `${at}.`,
      `.${mac}`,
      `${at}.${mac.slice(1)}`,
      `${at}.${mac}0`,
      `${at}.${mac.toUpperCase()}`,
      ` ${signature}`,
      `${signature}\n`,
      `+${signature}`,
      `0${signature}`,
      `-${signature}`,
      `${at}.0.${mac}`,
      `NaN.${mac}`,
      `${"9".repeat(400)}.${mac}`,
      `${at}.${"\u00e9".repeat(64)}`,
    ]) {
      expect(isSigned(SECRET, "GET", PATH, wrong, NOW), JSON.stringify(wrong)).toBe(false);
    }
  });
});

describe("the token that opens the locks before everybody may use them", () => {
  const UNTIL = NOW / 1000 + 3_600;

  it("is the HMAC of its own end", () => {
    // printf 'PREVIEW /locks 1800003600' | openssl dgst -sha256 -hmac 'a secret that nobody knows'
    const wanted = "1800003600.656908286016390274959e65ad1d9104f9e3b6f123c73419c59bb620c4fd3d8c";
    expect(previewToken(SECRET, UNTIL)).toBe(wanted);
    expect(isPreviewToken(SECRET, previewToken(SECRET, UNTIL), NOW)).toBe(true);
  });

  it("ends when it says so, and nobody can make it last longer", () => {
    const token = previewToken(SECRET, UNTIL);
    expect(isPreviewToken(SECRET, token, UNTIL * 1000)).toBe(true);
    expect(isPreviewToken(SECRET, token, UNTIL * 1000 + 1)).toBe(false);
    const [, mac] = token.split(".");
    expect(isPreviewToken(SECRET, `${UNTIL + 1}.${mac}`, NOW)).toBe(false);
  });

  it("is refused if anything in it is wrong, and isn't a signature for a request", () => {
    const token = previewToken(SECRET, UNTIL);
    for (const wrong of [undefined, "", ".", token.slice(0, -1), `${token}0`, token.toUpperCase(), ` ${token}`]) {
      expect(isPreviewToken(SECRET, wrong, NOW), JSON.stringify(wrong)).toBe(false);
    }
    expect(isPreviewToken("another secret", token, NOW)).toBe(false);
    expect(isPreviewToken(SECRET, sign(SECRET, "GET", "/locks", UNTIL * 1000), NOW)).toBe(false);
    for (const method of ["GET", "POST"]) expect(isSigned(SECRET, method, "/locks", token, UNTIL * 1000)).toBe(false);
  });
});
