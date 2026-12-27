// The index's files in an OPFS directory, held in one data file behind a
// synchronous access handle, so the WebAssembly directory reads byte ranges
// without waiting. Runs only in a dedicated worker.
//
// tantivy writes each file once and deletes it whole. A new file lives in
// memory until `persist`, which:
// 1. picks a free extent of `data` for each new file and names the extents
//    in the spare state slot (`Pending`),
// 2. writes the files and flushes `data`,
// 3. writes the next state into that slot, which is the commit point,
// 4. zeros the extents the new state freed, so removed files leave no bytes
//    behind, and cuts free space off the end of `data`.
// A write cut short leaves the previous state whole in the other slot.
//
// Opening takes the valid state with the higher generation, checks every
// file's checksum, and zeros what a stopped worker left: freed extents,
// pending ones, and, when a slot doesn't parse, every extent the state
// doesn't name.

interface State {
  layout: typeof LAYOUT;
  generation: number;
  files: Record<string, [start: number, size: number, sum: number]>;
  atomic: Record<string, string>;
  /** Extents this state freed, which hold the bytes of removed files until they are zeroed. */
  freed: [start: number, end: number][];
}

/** The extents a persist from state `pending` writes new files into before it writes the next state. */
interface Pending {
  layout: typeof LAYOUT;
  pending: number;
  extents: [start: number, end: number][];
}

type File = { start: number; size: number; sum: number } | { bytes: Uint8Array; size: number };

const LAYOUT = 3;
const DATA = "data";
const DAMAGED = "damaged";
const LOCK_WAIT_MS = 5_000;
const ZEROS = new Uint8Array(1 << 20);
const CHUNK = new Uint8Array(1 << 20);
const decoder = new TextDecoder();
const encoder = new TextEncoder();
const FNV_START = 0x811c9dc5;

/**
 * FNV-1a over 32-bit words, then over the bytes after the last whole word.
 * To checksum in pieces, every piece but the last must have a length
 * divisible by 4.
 */
function checksum(bytes: Uint8Array, sum = FNV_START): number {
  const aligned = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const words = new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.length >>> 2);
  let hash = sum;
  for (let i = 0; i < words.length; i++) hash = Math.imul(hash ^ (words[i] as number), 0x01000193);
  for (let i = words.length * 4; i < aligned.length; i++) hash = Math.imul(hash ^ (aligned[i] as number), 0x01000193);
  return hash >>> 0;
}

/** Retries while another worker holds a handle on the file: a worker that just ended holds its handles for a moment. */
async function unlocked<T>(operation: () => Promise<T>): Promise<T> {
  const started = performance.now();
  for (;;) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NoModificationAllowedError") || performance.now() - started > LOCK_WAIT_MS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

/** Adds `[start, end)` to the sorted extents `list`, joining neighbors. */
function addExtent(list: [number, number][], start: number, end: number): void {
  if (end <= start) return;
  list.push([start, end]);
  list.sort((a, b) => a[0] - b[0]);
  const joined: [number, number][] = [];
  for (const [from, to] of list) {
    const last = joined.at(-1);
    if (last !== undefined && from <= last[1]) last[1] = Math.max(last[1], to);
    else joined.push([from, to]);
  }
  list.splice(0, list.length, ...joined);
}

/** Writes before truncating, so a write cut short leaves a slot that doesn't parse rather than an empty one. */
function writeSlot(slot: FileSystemSyncAccessHandle, value: State | Pending): void {
  const bytes = encoder.encode(JSON.stringify(value));
  slot.write(bytes, { at: 0 });
  slot.truncate(bytes.length);
}

export class OpfsStorage {
  readonly #dir: FileSystemDirectoryHandle;
  #data: FileSystemSyncAccessHandle | undefined;
  readonly #states: FileSystemSyncAccessHandle[] = [];
  readonly #files = new Map<number, File>();
  readonly #byName = new Map<string, number>();
  readonly #atomic = new Map<string, Uint8Array>();
  #free: [number, number][] = [];
  #released: [number, number][] = [];
  #size = 0;
  #generation = 0;
  #nextId = 1;
  damaged: string | undefined;
  opened = { generation: 0, files: 0, ms: 0, checked: 0, swept: 0 };

  private constructor(dir: FileSystemDirectoryHandle) {
    this.#dir = dir;
  }

  static async open(name: string, options: { verify?: boolean } = {}): Promise<OpfsStorage> {
    const started = performance.now();
    const root = await navigator.storage.getDirectory();
    const storage = new OpfsStorage(await root.getDirectoryHandle(name, { create: true }));
    await storage.#load(options.verify ?? true);
    storage.opened.ms = performance.now() - started;
    return storage;
  }

  async clear(): Promise<void> {
    this.close();
    this.#byName.clear();
    this.#atomic.clear();
    this.#free = [];
    this.#released = [];
    this.#size = 0;
    this.#generation = 0;
    this.damaged = undefined;
    const entries: string[] = [];
    for await (const [entry] of this.#dir.entries()) entries.push(entry);
    for (const entry of entries) await unlocked(() => this.#dir.removeEntry(entry, { recursive: true }));
    await this.#openHandles();
  }

  async #openHandles(): Promise<void> {
    const open = async (name: string) => {
      const file = await this.#dir.getFileHandle(name, { create: true });
      return unlocked(() => file.createSyncAccessHandle());
    };
    [this.#data, this.#states[0], this.#states[1]] = await Promise.all([open(DATA), open("state-0.json"), open("state-1.json")]);
  }

  get #handle(): FileSystemSyncAccessHandle {
    if (this.#data === undefined) throw new Error("the index's files are closed");
    return this.#data;
  }

  async #load(verify: boolean): Promise<void> {
    const marked = await this.#dir.getFileHandle(DAMAGED).then(
      () => true,
      () => false,
    );
    if (marked) {
      this.damaged = "the engine stopped while it used the files";
      return;
    }
    await this.#openHandles();
    let state: State | undefined;
    let pending: Pending | undefined;
    let other = false;
    let torn = false;
    let slot = 0;
    for (const [index, handle] of this.#states.entries()) {
      if (handle.getSize() === 0) continue;
      try {
        const bytes = new Uint8Array(handle.getSize());
        handle.read(bytes, { at: 0 });
        const parsed = JSON.parse(decoder.decode(bytes)) as State | Pending;
        if (parsed.layout !== LAYOUT) other = true;
        else if ("pending" in parsed) pending = parsed;
        else if (Number.isSafeInteger(parsed.generation) && parsed.generation > (state?.generation ?? 0)) [state, slot] = [parsed, index];
      } catch {
        // A torn or unreadable slot: the other holds the previous state, and what the torn one named is unknown.
        torn = true;
      }
    }
    if (state === undefined) {
      if (other) this.damaged = "the files have another layout";
      else this.#handle.truncate(0);
      return;
    }
    this.#generation = state.generation;
    this.#size = this.#handle.getSize();
    const live: [number, number][] = [];
    let checked = 0;
    for (const [name, [start, size, sum]] of Object.entries(state.files)) {
      if (start + size > this.#size) {
        this.damaged = `${name} ends at byte ${start + size} of ${this.#size}`;
        return;
      }
      if (verify && this.#sum(start, start + size) !== sum) {
        this.damaged = `${name} fails its checksum`;
        return;
      }
      checked += size;
      const id = this.#nextId++;
      this.#files.set(id, { start, size, sum });
      this.#byName.set(name, id);
      addExtent(live, start, start + size);
    }
    for (const [name, text] of Object.entries(state.atomic)) this.#atomic.set(name, encoder.encode(text));
    let at = 0;
    for (const [start, end] of live) {
      addExtent(this.#free, at, start);
      at = end;
    }
    addExtent(this.#free, at, this.#size);
    this.#trimEnd();
    // A worker that ended between a state and its zeros left the freed extents as they were, and one that ended
    // during a persist left new files in extents no state names.
    const left: [number, number][] = [];
    if (torn) for (const [start, end] of this.#free) addExtent(left, start, end);
    else for (const [start, end] of [...state.freed, ...(pending?.pending === state.generation ? pending.extents : [])]) addExtent(left, start, end);
    let swept = 0;
    for (const [start, end] of left) {
      for (const [from, to] of this.#free) {
        const [low, high] = [Math.max(start, from), Math.min(end, to, this.#size)];
        if (low >= high) continue;
        this.#zeroWritten(low, high);
        swept += high - low;
      }
    }
    if (swept > 0) this.#handle.flush();
    // Empties the other slot, which holds nothing the next open needs.
    if (torn || pending !== undefined) {
      const spare = this.#states[1 - slot] as FileSystemSyncAccessHandle;
      spare.truncate(0);
      spare.flush();
    }
    this.opened = { generation: this.#generation, files: this.#byName.size, ms: 0, checked: verify ? checked : 0, swept };
  }

  #sum(start: number, end: number): number {
    let sum = FNV_START;
    for (let at = start; at < end; at += CHUNK.length) {
      const piece = CHUNK.subarray(0, Math.min(CHUNK.length, end - at));
      this.#handle.read(piece, { at });
      sum = checksum(piece, sum);
    }
    return sum;
  }

  /** Overwrites with zeros the parts of `data` from `start` to `end` that hold other bytes. */
  #zeroWritten(start: number, end: number): void {
    const words = new Uint32Array(CHUNK.buffer);
    for (let at = start; at < end; at += CHUNK.length) {
      const length = Math.min(CHUNK.length, end - at);
      const piece = CHUNK.subarray(0, length);
      this.#handle.read(piece, { at });
      let written = false;
      for (let i = 0; i < length >>> 2 && !written; i++) written = words[i] !== 0;
      for (let i = length & ~3; i < length && !written; i++) written = piece[i] !== 0;
      if (written) this.#handle.write(ZEROS.subarray(0, length), { at });
    }
  }

  #file(id: number): File {
    const file = this.#files.get(id);
    if (file === undefined) throw new Error(`no file ${id}`);
    return file;
  }

  #zero(start: number, end: number): void {
    for (let at = start; at < end; at += ZEROS.length) this.#handle.write(ZEROS.subarray(0, Math.min(ZEROS.length, end - at)), { at });
  }

  #trimEnd(): void {
    const last = this.#free.at(-1);
    if (last === undefined || last[1] < this.#size) return;
    this.#free.pop();
    this.#size = last[0];
    this.#handle.truncate(this.#size);
  }

  #allocate(size: number): number {
    const extent = this.#free.find(([start, end]) => end - start >= size);
    if (extent === undefined) {
      this.#size += size;
      return this.#size - size;
    }
    const start = extent[0];
    extent[0] += size;
    this.#free = this.#free.filter(([from, to]) => to > from);
    return start;
  }

  find(name: string): number {
    return this.#byName.get(name) ?? -1;
  }

  size(id: number): number {
    return this.#file(id).size;
  }

  read(id: number, at: number, into: Uint8Array): number {
    const file = this.#file(id);
    const end = Math.min(file.size, at + into.length);
    if (end <= at) return 0;
    if ("bytes" in file) {
      into.set(file.bytes.subarray(at, end));
      return end - at;
    }
    return this.#handle.read(into.subarray(0, end - at), { at: file.start + at });
  }

  create(name: string): number {
    this.remove(name);
    const id = this.#nextId++;
    this.#files.set(id, { bytes: new Uint8Array(1 << 16), size: 0 });
    this.#byName.set(name, id);
    return id;
  }

  write(id: number, at: number, data: Uint8Array): number {
    const file = this.#file(id);
    if (!("bytes" in file)) throw new Error(`file ${id} is already written out`);
    const end = at + data.length;
    if (end > file.bytes.length) {
      const grown = new Uint8Array(Math.max(end, file.bytes.length * 2));
      grown.set(file.bytes.subarray(0, file.size));
      file.bytes = grown;
    }
    file.bytes.set(data, at);
    file.size = Math.max(file.size, end);
    return data.length;
  }

  remove(name: string): boolean {
    const id = this.#byName.get(name);
    if (id === undefined) return false;
    this.#byName.delete(name);
    const file = this.#files.get(id);
    this.#files.delete(id);
    if (file !== undefined && "start" in file) addExtent(this.#released, file.start, file.start + file.size);
    return true;
  }

  names(): string[] {
    return [...this.#byName.keys()];
  }

  atomicRead(name: string): Uint8Array | undefined {
    return this.#atomic.get(name);
  }

  atomicWrite(name: string, data: Uint8Array): void {
    this.#atomic.set(name, data.slice());
  }

  /** `stopBeforeState` is for tests: it throws once the files are written and before the state. */
  async persist(options: { stopBeforeState?: boolean } = {}): Promise<void> {
    const handle = this.#handle;
    const slot = this.#states[(this.#generation + 1) % 2] as FileSystemSyncAccessHandle;
    const written: { id: number; start: number; bytes: Uint8Array }[] = [];
    for (const id of this.#byName.values()) {
      const file = this.#file(id);
      if ("bytes" in file) written.push({ id, start: this.#allocate(file.size), bytes: file.bytes.subarray(0, file.size) });
    }
    const extents = written.filter(({ bytes }) => bytes.length > 0).map(({ start, bytes }): [number, number] => [start, start + bytes.length]);
    if (extents.length > 0) writeSlot(slot, { layout: LAYOUT, pending: this.#generation, extents } satisfies Pending);
    for (const { id, start, bytes } of written) {
      if (bytes.length > 0) handle.write(bytes, { at: start });
      this.#files.set(id, { start, size: bytes.length, sum: checksum(bytes) });
    }
    if (written.length > 0) handle.flush();
    if (options.stopBeforeState === true) throw new Error("the persist stopped before its state");
    const freed = this.#released;
    const files: State["files"] = {};
    for (const [name, id] of this.#byName) {
      const file = this.#file(id) as { start: number; size: number; sum: number };
      files[name] = [file.start, file.size, file.sum];
    }
    const state: State = {
      layout: LAYOUT,
      generation: this.#generation + 1,
      files,
      atomic: Object.fromEntries([...this.#atomic].map(([name, data]) => [name, decoder.decode(data)])),
      freed,
    };
    writeSlot(slot, state);
    slot.flush();
    this.#generation = state.generation;
    this.#released = [];
    if (freed.length === 0) return;
    for (const [start, end] of freed) addExtent(this.#free, start, end);
    this.#trimEnd();
    for (const [start, end] of freed) if (start < this.#size) this.#zero(start, Math.min(end, this.#size));
    handle.flush();
  }

  async markDamaged(): Promise<void> {
    await this.#dir.getFileHandle(DAMAGED, { create: true });
  }

  bytes(): { mapped: number; all: number } {
    let mapped = 0;
    for (const id of this.#byName.values()) mapped += this.size(id);
    return { mapped, all: this.#size };
  }

  close(): void {
    this.#data?.close();
    this.#data = undefined;
    for (const handle of this.#states.splice(0)) handle.close();
    this.#files.clear();
  }
}
