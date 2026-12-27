import { describe, expect, test } from "vitest";
import { UNREACHABLE, unreachableAddress } from "./address.ts";
import { TLDS, TLDS_COUNT } from "./tlds.ts";

const LOCAL = `${UNREACHABLE} addresses on this device or a local network`;

describe("unreachableAddress", () => {
  test.each([
    "http://127.0.0.1/",
    "http://127.255.255.254:8080/",
    "http://2130706433/",
    "http://0x7f000001/",
    "http://0x7f.1/",
    "http://0177.0.0.1/",
    "http://0177.1/",
    "http://127.1/",
    "http://127.0.1/",
    "http://%31%32%37.0.0.1/",
    "http://１２７.０.０.１/",
    "http://0/",
    "http://0.0.0.0/",
    "http://10.1.2.3/",
    "http://100.64.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://172.16.0.1/",
    "http://172.31.255.255/",
    "http://192.0.0.8/",
    "http://192.168.1.1/",
    "http://198.18.0.1/",
    "http://224.0.0.251/",
    "http://255.255.255.255/",
    "http://[::1]/",
    "http://[0:0:0:0:0:0:0:1]/",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:10.0.0.1]/",
    "http://[::127.0.0.1]/",
    "http://[64:ff9b::127.0.0.1]/",
    "http://[64:ff9b:1::1]/",
    "http://[2002:7f00:1::]/",
    "http://[2001:0:4136:e378:8000:63bf:80ff:fffe]/",
    "http://[fd00::1]/",
    "http://[fc00::1]/",
    "http://[fe80::1]/",
    "http://[fec0::1]/",
    "http://[ff02::1]/",
    "http://[100::1]/",
    "http://localhost/",
    "http://LOCALHOST./",
    "http://a.b.localhost:3000/",
    "http://printer.local/",
    "http://router.home.arpa/",
    "http://metadata.google.internal/",
    "http://intranet/",
    "https://nas./",
    "http://localhost.localdomain/",
    "http://localhost.localdomain./",
    "http://a.localhost.localdomain/",
    "http://LocalHost.LocalDomain/",
    "http://localhost../",
    "http://localhost6/",
    "http://localhost6.localdomain6/",
    "http://ip6-localhost/",
    "http://nas.lan/",
    "http://router.home/",
    "http://wiki.corp/",
    "http://portal.intranet/",
    "http://files.private/",
    "http://app.test/",
    "http://www.example/",
    "http://x.invalid/",
    "http://abc.onion/",
    "http://1.0.0.127.in-addr.arpa/",
    "http://x.alt/",
  ])("refuses %s", (address) => {
    expect(unreachableAddress(address)).toMatch(new RegExp(`^${LOCAL}: `));
  });

  test.each([
    "http://jenkins.svc/",
    "http://kubernetes.default.svc/",
    "http://kubernetes.default.svc./",
    "http://api.cluster/",
    "http://db.k8s/",
    "http://nas.fritz/",
    "http://router.dlink/",
    "http://gitlab.intra/",
    "http://WIKI.HOMELAB/",
    "http://例え.テスト/",
    "http://a.xn--zckzah/",
    "http://192.0.2.1/",
    "http://198.51.100.7/",
    "http://203.0.113.9/",
    "http://[::ffff:0:7f00:1]/",
    "http://[::ffff:0:a00:1]/",
  ])("refuses %s", (address) => {
    expect(unreachableAddress(address)).toMatch(new RegExp(`^${LOCAL}: `));
  });

  test.each(["https://wiki.build/", "https://kubernetes.io/", "https://a.b.c.example.co.uk./", "https://SHOP.EXAMPLE.COM/", "https://пример.рф/", "https://例え.中国/", "https://x.xn--p1ai/", "https://ci.dev/", "https://pay.int/"])(
    "allows %s, under a public top-level domain",
    (address) => {
      expect(unreachableAddress(address)).toBeUndefined();
    },
  );

  test("the top-level domain list holds IANA's labels whole", () => {
    expect(TLDS.length).toBe(TLDS_COUNT);
    for (const label of TLDS) expect(label).toMatch(/^(xn--)?[a-z0-9-]+$/);
  });

  test.each(["https://example.新加坡/", ...["xn--2scrj9c", "xn--54b7fta0cc", "xn--8y0a063a", "xn--cg4bki", "xn--h2breg3eve", "xn--kcrx77d1x4a", "xn--mgbab2bd", "xn--mgbgu82a", "xn--nqv7f", "xn--vermgensberatung-pwb", "xn--yfro4i67o"].map((tld) => `https://shop.${tld}/`)])("allows %s, under an internationalized top-level domain", (address) => {
    expect(unreachableAddress(address)).toBeUndefined();
  });

  test.each<[string, boolean]>([
    ["http://0/", true],
    ["http://[::]/", true],
    ["http://2130706433/", true],
    ["http://017700000001/", true],
    ["http://127.0.0.1./", true],
    ["http://127.1/", true],
    ["http://0x7f.1/", true],
    ["http://[64:ff9b::7f00:1]/", true],
    ["http://[2002:7f00:1::]/", true],
    ["http://[::ffff:0:7f00:1]/", true],
    ["http://[::ffff:127.0.0.1]/", true],
    ["http://[::127.0.0.1]/", true],
    ["http://169.254.169.254/", true],
    ["http://metadata.google.internal/", true],
    ["http://100.100.100.200/", true],
    ["http://[fd00:ec2::254]/", true],
    ["http://localhost./", true],
    ["http://LOCALHOST../", true],
    ["http://xn--localhost/", true],
    ["http://ｌｏｃａｌｈｏｓｔ/", true],
    ["http://foo.localhost/", true],
    ["http://user:pw@127.0.0.1/", true],
    // The host is example.com; the rest is credentials, which the request doesn't send.
    ["http://127.0.0.1@example.com/", false],
    ["http://[fe80::1%25eth0]/", true],
    ["http://router.home.arpa/", true],
    ["http://printer.lan./", true],
    ["http://a.b.c.d.local./", true],
    // A public name that resolves to a private address passes: bkmrk checks the address as written.
    ["http://192.168.1.1.nip.io/", false],
    ["http://[::1]:80/", true],
    ["http://[0:0:0:0:0:0:0:1]/", true],
    ["http://%31%32%37.0.0.1/", true],
    ["http://127.0.0.1%2e/", true],
    ["http://①②⑦.0.0.1/", true],
    ["http://example.com./", false],
    ["http://wpad.example.org/", false],
    // Teredo carrying 192.0.2.45, a documentation address.
    ["http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/", true],
    ["http://[::ffff:a00:1]/", true],
    ["http://255.255.255.255/", true],
    ["http://224.0.0.1/", true],
    ["http://[ff02::1]/", true],
    ["http://192.0.2.1/", true],
    ["http://kubernetes.default.svc/", true],
    ["http://host.docker.internal/", true],
    ["http://my.corp/", true],
    ["http://foo.home/", true],
    ["http://foo.localdomain/", true],
    ["http://instance-data/", true],
    ["http://[::ffff:7f00:1]/", true],
    ["https://①②⑦。0。0。1/", true],
  ])("%s is refused: %s", (address, refused) => {
    expect(unreachableAddress(address) !== undefined).toBe(refused);
  });

  test.each(["file:///etc/passwd", "data:text/plain,x", "ftp://example.com/", "ws://example.com/", "javascript:alert(1)", "blob:https://example.com/x", "chrome-extension://abc/manifest.json"])(
    "refuses %s for its scheme",
    (address) => {
      expect(unreachableAddress(address)).toBe(`${UNREACHABLE} ${new URL(address).protocol} addresses`);
    },
  );

  test("refuses an address that doesn't parse", () => {
    expect(unreachableAddress("http://[::1/")).toBe(`${UNREACHABLE} an address that doesn't parse`);
  });

  test.each([
    "https://example.com/",
    "http://93.184.215.14/",
    "http://8.8.8.8/",
    "http://172.32.0.1/",
    "http://100.128.0.1/",
    "http://[2606:4700:4700::1111]/",
    "http://[::ffff:8.8.8.8]/",
    "http://[2002:808:808::]/",
    "https://localhost.example.com/",
    "https://example.local.com/",
    "https://test.com/",
    "https://home.example.com/",
    "https://localdomain.net/",
    "https://lan.party/",
  ])("allows %s", (address) => {
    expect(unreachableAddress(address)).toBeUndefined();
  });
});
