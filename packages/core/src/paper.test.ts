import { describe, expect, test } from "vitest";
import { addressLike, arxivAbsId, familyName, givenFirst, paperTitleKey, parseArxivId, parseDoi, parsePaperDate, titleTies } from "./paper.ts";

describe("parsePaperDate", () => {
  test("reads a year, a year and month, and a full date, to the precision the page wrote", () => {
    expect(parsePaperDate("2017")).toBe("2017");
    expect(parsePaperDate("2017/06/12")).toBe("2017-06-12");
    expect(parsePaperDate("2017-06-12")).toBe("2017-06-12");
    expect(parsePaperDate("2019/6")).toBe("2019-06");
    expect(parsePaperDate("2021/08")).toBe("2021-08");
    expect(parsePaperDate(" 2021-07-15T00:00:00Z ")).toBe("2021-07-15");
    expect(parsePaperDate("2021-07-15T23:30:00-05:00")).toBe("2021-07-15");
  });

  test("reads English month names in the orders publishers write them", () => {
    expect(parsePaperDate("June 2017")).toBe("2017-06");
    expect(parsePaperDate("Aug 30, 2005")).toBe("2005-08-30");
    expect(parsePaperDate("2005 Aug 30")).toBe("2005-08-30");
    expect(parsePaperDate("2005 Aug")).toBe("2005-08");
    expect(parsePaperDate("30 August 2005")).toBe("2005-08-30");
    expect(parsePaperDate("Sept. 3, 1999")).toBe("1999-09-03");
    expect(parsePaperDate("december  1, 1905")).toBe("1905-12-01");
  });

  test("reads nothing for a year out of range, a day its month lacks, or other text", () => {
    for (const value of ["9999", "2200", "1499", "0000", "2017/13/01", "2017-02-30", "2019-02-29", "2017-06-12junk", "Juny 2017", "Spring 2017", "2017 Summer", "06/12/2017", "12.06.2017", "17", "", "   ", "2017-06-12T25:99", 2017, null, {}, "2".repeat(41)]) {
      expect(parsePaperDate(value), JSON.stringify(value)).toBeUndefined();
    }
    expect(parsePaperDate("2020-02-29")).toBe("2020-02-29");
    expect(parsePaperDate("1665")).toBe("1665");
  });

  test("gives its own result back unchanged", () => {
    for (const value of ["2017", "2017-06", "2017-06-12"]) expect(parsePaperDate(value)).toBe(value);
  });
});

describe("parseDoi", () => {
  test("reads a DOI bare, after doi:, and from a doi.org address, decoded", () => {
    expect(parseDoi("10.1371/journal.pmed.0020124")).toBe("10.1371/journal.pmed.0020124");
    expect(parseDoi(" doi:10.1038/s41586-021-03819-2")).toBe("10.1038/s41586-021-03819-2");
    expect(parseDoi("https://doi.org/10.18653/v1/N19-1423")).toBe("10.18653/v1/N19-1423");
    expect(parseDoi("http://dx.doi.org/10.1002/(SICI)1097-4571(199806)49:8%3C693::AID-ASI4%3E3.0.CO;2-0")).toBeUndefined();
    expect(parseDoi("https://doi.org/10.1000/a%2Fb")).toBe("10.1000/a/b");
    expect(parseDoi("10.1002/(SICI)1097-4571(199806)49:8;2-0")).toBe("10.1002/(SICI)1097-4571(199806)49:8;2-0");
  });

  test("reads nothing for a malformed DOI, markup, spaces, or another address", () => {
    for (const value of ["10.12/abc", "10.1234567890/abc", "11.1234/abc", "10.1234/", "10.1234/a b", "10.1234/<script>", '10.1234/a"b', "10.1234/a`b", "10.1234/a‮b", "doi.org/10.1234/abc", "https://example.org/10.1234/abc", "javascript:10.1234/abc", `10.1234/${"a".repeat(200)}`, 101234, undefined]) {
      expect(parseDoi(value), JSON.stringify(value)).toBeUndefined();
    }
    expect(parseDoi("https://doi.org/10.1234/%E0%A4%A")).toBeUndefined();
  });
});

describe("parseArxivId", () => {
  test("reads new and old ids with or without arXiv: and a version, without the version", () => {
    expect(parseArxivId("1706.03762")).toBe("1706.03762");
    expect(parseArxivId("arXiv:1706.03762v7")).toBe("1706.03762");
    expect(parseArxivId("0704.0001")).toBe("0704.0001");
    expect(parseArxivId("2612.06321")).toBe("2612.06321");
    expect(parseArxivId("hep-th/9901001v2")).toBe("hep-th/9901001");
    expect(parseArxivId("math.GT/0309136")).toBe("math.GT/0309136");
  });

  test("reads nothing for an id of the wrong length for its month, a month that doesn't exist, or other text", () => {
    for (const value of ["1706.0376", "1412.12345", "1501.1234", "0703.0001", "1713.03762", "1706.03762v", "17060.3762", "hep-th/990100", "HEP-TH/9901001", "1706.03762 junk", "<b>1706.03762</b>", "", 1706.03762]) {
      expect(parseArxivId(value), JSON.stringify(value)).toBeUndefined();
    }
  });

  test("arxivAbsId reads an abstract page's id on arXiv's hosts only", () => {
    expect(arxivAbsId("https://arxiv.org/abs/1706.03762v7")).toBe("1706.03762");
    expect(arxivAbsId("http://export.arxiv.org/abs/hep-th/9901001")).toBe("hep-th/9901001");
    for (const address of ["https://arxiv.org/pdf/1706.03762", "https://arxiv.org/list/cs.CL/recent", "https://arxiv.example/abs/1706.03762", "https://arxiv.org/abs/junk", "not an address"]) expect(arxivAbsId(address), address).toBeUndefined();
  });
});

describe("names", () => {
  test("addressLike finds ://, @, www., and lowercase hosts in common top-level domains, and passes people's names", () => {
    for (const name of ["mailto:ana@example.org", "ana@example.org", "Ana <ana@example.org>", "https://orcid.org/0000-0001", "www.example.org", "WWW.Example.org", "example.org", "lab.example.co.uk/people"]) expect(addressLike(name), name).toBe(true);
    for (const name of ["Ana Ferro", "Ferro, Ana", "J.K.L. Halloran", "Aalto, Sigrid A. B.", "Dvořák, Zuzana", "O'Brien, Seán", "Wei Wang", "K.S.Rao", "A.B.Smith", "St.John", "Smith, J.A.", "k.s.rao", "Example.org"]) expect(addressLike(name), name).toBe(false);
  });

  test("givenFirst turns a family-name-first name around, and familyName finds the family name either way", () => {
    expect(givenFirst("Ferro, Ana")).toBe("Ana Ferro");
    expect(givenFirst("Ana Ferro")).toBeUndefined();
    expect(givenFirst("King, Jr.")).toBeUndefined();
    expect(givenFirst("Smith, John, Jr.")).toBeUndefined();
    expect(familyName("Ferro, Ana")).toBe("Ferro");
    expect(familyName("de la Cruz, María")).toBe("de la Cruz");
    expect(familyName("Kofi A. B. Mensah")).toBe("Mensah");
    expect(familyName("Tomas Reyes Jr.")).toBe("Reyes");
    expect(familyName("Zuzana")).toBe("Zuzana");
  });
});

describe("titleTies", () => {
  test("compares titles without case, whitespace, punctuation, markup, or TeX math", () => {
    expect(paperTitleKey("Lantern  Fish: <i>Rise</i> by the Moon!")).toBe("lanternfishrisebythemoon");
    expect(paperTitleKey("Sorting in $O(n \\log n)$ Time")).toBe("sortingintime");
    expect(paperTitleKey("Café Ñandú")).toBe("cafenandu");
  });

  test("ties a title equal to or contained in the page's title or a main heading", () => {
    expect(titleTies("Lantern Fish Rise by the Moon", ["Lantern Fish Rise by the Moon | Journal of Night Fish"])).toBe(true);
    expect(titleTies("Lantern Fish Rise by the Moon", ["Home", "[4912.01234] Lantern fish rise by the moon - arXiv"])).toBe(true);
    expect(titleTies("Sorting in $O(n \\log n)$ Time", ["Sorting in Time"])).toBe(true);
    expect(titleTies("Lantern Fish Rise by the Moon", ["University study finds fish rise by the moon"])).toBe(false);
    expect(titleTies("Lantern", ["Lantern Festival Guide"])).toBe(true);
    expect(titleTies("", ["Anything"])).toBe(false);
    expect(titleTies("!!!", ["!!!"])).toBe(false);
    expect(titleTies("Lantern Fish", [])).toBe(false);
  });
});
