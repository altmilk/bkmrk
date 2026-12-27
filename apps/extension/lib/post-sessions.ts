// The tabs where bkmrk collects posts or the picker runs. The `meta` row
// `postSessions` holds them, since the browser stops the background while a
// collection runs; the posts themselves stay in the page. A session ends when
// the page's script says so, when the popup finds its script gone, when its
// tab closes, and when the browser starts.
import type { IndexedDbStore } from "@bkmrk/storage";
import type { PostSession } from "./protocol.ts";

const KEY = "postSessions";

export interface SessionBadges {
  show(tab: number, text: string, title: string): Promise<void>;
  end(tab: number): Promise<void>;
}

type Row = [tab: number, session: PostSession & { started: number }][];

export class PostSessions {
  readonly #store: () => Promise<IndexedDbStore>;
  readonly #badges: SessionBadges;
  readonly #follow: (any: boolean) => void;
  readonly #counts = new Map<number, number>();
  #queue: Promise<unknown> = Promise.resolve();

  constructor(store: () => Promise<IndexedDbStore>, badges: SessionBadges, follow: (any: boolean) => void = () => {}) {
    this.#store = store;
    this.#badges = badges;
    this.#follow = follow;
  }

  #change<T>(body: (sessions: Map<number, PostSession & { started: number }>) => T): Promise<T> {
    const run = this.#queue.then(async () => {
      const meta = (await this.#store()).db.meta;
      const sessions = new Map(((await meta.get(KEY))?.value as Row | undefined) ?? []);
      const result = body(sessions);
      await meta.put({ key: KEY, value: [...sessions] satisfies Row });
      this.#follow(sessions.size > 0);
      return result;
    });
    this.#queue = run.catch(() => {});
    return run;
  }

  async #read(): Promise<Map<number, PostSession & { started: number }>> {
    await this.#queue;
    const sessions = new Map(((await (await this.#store()).db.meta.get(KEY))?.value as Row | undefined) ?? []);
    this.#follow(sessions.size > 0);
    return sessions;
  }

  #badge(tab: number, session: PostSession): Promise<void> {
    if (session.kind === "pick") return this.#badges.show(tab, "…", "bkmrk: pick a post");
    const count = this.#counts.get(tab) ?? 0;
    return this.#badges.show(tab, count === 0 ? "…" : count > 999 ? `${Math.floor(count / 1000)}k` : String(count), "bkmrk is collecting posts");
  }

  async start(tab: number, session: PostSession, now: number): Promise<void> {
    await this.#change((sessions) => sessions.set(tab, { ...session, started: now }));
    await this.#badge(tab, session);
  }

  async get(tab: number): Promise<PostSession | undefined> {
    const found = (await this.#read()).get(tab);
    if (found === undefined) return undefined;
    const { started, ...session } = found;
    void started;
    return session;
  }

  /** The collector can report a count before `start` stored its session. */
  async count(tab: number, count: number): Promise<void> {
    this.#counts.set(tab, count);
    const session = (await this.#read()).get(tab);
    if (session !== undefined) await this.#badge(tab, session);
  }

  /** Shows `tab`'s session on its button again, after a navigation cleared it. */
  async again(tab: number): Promise<void> {
    const session = (await this.#read()).get(tab);
    if (session !== undefined) await this.#badge(tab, session);
  }

  async end(tab: number): Promise<void> {
    this.#counts.delete(tab);
    const had = await this.#change((sessions) => sessions.delete(tab));
    if (had) await this.#badges.end(tab);
  }

  async restore(): Promise<void> {
    for (const [tab, session] of await this.#read()) await this.#badge(tab, session);
  }

  /** For when the browser starts, since its tabs are new. */
  async clear(): Promise<void> {
    this.#counts.clear();
    await this.#change((sessions) => sessions.clear());
  }

  async any(): Promise<boolean> {
    return (await this.#read()).size > 0;
  }
}
