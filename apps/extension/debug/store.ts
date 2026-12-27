import { DEBUG_MARKER, type DebugStatus } from "./protocol.ts";

const STORE = "values";

interface Values {
  collector: string;
  status: DebugStatus;
  document: string;
}

let opening: Promise<IDBDatabase> | undefined;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DEBUG_MARKER, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("opening the debug database failed"));
  }).catch((error: unknown) => {
    opening = undefined;
    throw error;
  });
  return opening;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("a debug database request failed"));
  });
}

export async function readValue<K extends keyof Values>(key: K): Promise<Values[K] | undefined> {
  const db = await open();
  return (await done(db.transaction(STORE).objectStore(STORE).get(key))) as Values[K] | undefined;
}

export async function writeValue<K extends keyof Values>(key: K, value: Values[K]): Promise<void> {
  const db = await open();
  await done(db.transaction(STORE, "readwrite").objectStore(STORE).put(value, key));
}

export async function removeValue(key: keyof Values): Promise<void> {
  const db = await open();
  await done(db.transaction(STORE, "readwrite").objectStore(STORE).delete(key));
}

export async function collectorAddress(): Promise<string> {
  return (await readValue("collector")) ?? __BKMRK_DEBUG_COLLECTOR__;
}
