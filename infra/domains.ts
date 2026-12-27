// The four domains and the records that carry their mail.

export type MailRecord =
  | { id: string; name: string; type: "MX"; content: string; priority: number }
  | { id: string; name: string; type: "TXT" | "CNAME"; content: string };

const APP = "bkmrk.app";

export const DOMAINS: Record<string, MailRecord[]> = {
  "bkmrk.pro": [],
  "bkmrk.email": [],
  "bkmrk.dev": [],
  [APP]: [
    // Fastmail
    { id: "mx-1", name: APP, type: "MX", content: "in1-smtp.messagingengine.com", priority: 10 },
    { id: "mx-2", name: APP, type: "MX", content: "in2-smtp.messagingengine.com", priority: 20 },
    { id: "spf", name: APP, type: "TXT", content: "v=spf1 include:spf.messagingengine.com ?all" },
    { id: "fm1", name: `fm1._domainkey.${APP}`, type: "CNAME", content: `fm1.${APP}.dkim.fmhosted.com` },
    { id: "fm2", name: `fm2._domainkey.${APP}`, type: "CNAME", content: `fm2.${APP}.dkim.fmhosted.com` },
    { id: "fm3", name: `fm3._domainkey.${APP}`, type: "CNAME", content: `fm3.${APP}.dkim.fmhosted.com` },
    // Resend
    { id: "send-mx", name: `send.${APP}`, type: "MX", content: "feedback-smtp.us-east-1.amazonses.com", priority: 10 },
    { id: "send-spf", name: `send.${APP}`, type: "TXT", content: "v=spf1 include:amazonses.com ~all" },
    {
      id: "resend-dkim",
      name: `resend._domainkey.${APP}`,
      type: "TXT",
      content:
        "p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDDkiBAy2/Xpk3tgNScM+8d1dqaJ1z3QwwSB72omEquKC0ZAnS249FgitTokXRZeeY7EaFVvViewbNfVi0+QLvoCaGV2F6Vtg/AIubeQEYgyhAgZyk8keZxOOTpvHXVec9tHZuPE5odtB2Fg/SRaQPjdUzbFRds1Z0XFkFSWLTzKQIDAQAB",
    },
  ],
};

export const domainNamed = (name: string): MailRecord[] => {
  const records = Object.hasOwn(DOMAINS, name) ? DOMAINS[name] : undefined;
  if (records === undefined) throw new Error(`Name one of ${Object.keys(DOMAINS).join(", ")}, not "${name}"`);
  return records;
};
