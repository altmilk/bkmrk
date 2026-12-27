import { describe, expect, test } from "vitest";
import { decodePunycode, unicodeHost } from "./punycode.ts";

describe("decodePunycode", () => {
  // RFC 3492, section 7.1.
  test.each([
    ["Arabic (Egyptian)", "egbpdaj6bu4bxfgehfvwxn", "ليهمابتكلموشعربي؟"],
    ["Chinese (simplified)", "ihqwcrb4cv8a8dqg056pqjye", "他们为什么不说中文"],
    ["Czech", "Proprostnemluvesky-uyb24dma41a", "Pročprostěnemluvíčesky"],
    ["Hebrew", "4dbcagdahymbxekheh6e0a7fei0b", "למההםפשוטלאמדבריםעברית"],
    ["Japanese", "n8jok5ay5dzabd5bym9f0cm5685rrjetr6pdxa", "なぜみんな日本語を話してくれないのか"],
    ["Russian", "b1abfaaepdrnnbgefbaDotcwatmq2g4l", "почемужеонинеговорятпорусски"],
    ["Spanish", "PorqunopuedensimplementehablarenEspaol-fmd56a", "PorquénopuedensimplementehablarenEspañol"],
    ["mixed with digits", "3B-ww4c5e180e575a65lsy2b", "3年B組金八先生"],
    ["no basic code points before the delimiter", "-> $1.00 <--", "-> $1.00 <-"],
  ])("decodes the RFC's %s sample", (_name, encoded, decoded) => {
    expect(decodePunycode(encoded)).toBe(decoded);
  });

  test("decodes the labels `URL` encodes", () => {
    for (const label of ["bücher", "münchen", "例え", "テスト", "пример", "δοκιμή", "مثال", "☃", "faß", "a😀b"]) {
      const ascii = new URL(`https://${label}.example/`).hostname.split(".")[0] ?? "";
      expect(ascii.startsWith("xn--"), label).toBe(true);
      expect(decodePunycode(ascii.slice(4)), label).toBe(label);
    }
  });

  test("is undefined for invalid Punycode", () => {
    for (const invalid of ["bcher-kv", "bcher-kva!", "bü-kva", "99999999999", "a-rc4g"]) expect(decodePunycode(invalid), invalid).toBeUndefined();
  });

  test("is undefined past 59 characters, the most a DNS label holds after xn--", () => {
    expect(decodePunycode(`${"a".repeat(58)}-`)).toBe("a".repeat(58));
    expect(decodePunycode(`${"a".repeat(59)}-`)).toBeUndefined();
    expect(decodePunycode(`${"a".repeat(200_000)}-`)).toBeUndefined();
    expect(unicodeHost(`xn--${"a".repeat(200_000)}-.example`)).toBeUndefined();
  });
});

describe("unicodeHost", () => {
  test("decodes each xn-- label and keeps the others", () => {
    expect(unicodeHost("www.xn--bcher-kva.xn--zckzah")).toBe("www.bücher.テスト");
    expect(unicodeHost("XN--BCHER-KVA.example")).toBe("BüCHER.example");
  });

  test("is undefined for a host without labels that decode", () => {
    expect(unicodeHost("example.com")).toBeUndefined();
    expect(unicodeHost("xn--bcher-kv.example")).toBeUndefined();
    expect(unicodeHost("127.0.0.1")).toBeUndefined();
  });
});
