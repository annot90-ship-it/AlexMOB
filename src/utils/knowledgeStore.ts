import { STARTER_KNOWLEDGE } from '../data/starterKnowledge';
import type {
  KnowledgeBundle,
  KnowledgeEntry,
  KnowledgeImportMode,
  KnowledgeImportReport,
  KnowledgeScope,
  KnowledgeStats,
} from '../types';
import { ALEX_APP_VERSION } from './wifiProtocol';

/**
 * Хранилище раздельных баз знаний («Общая библиотека» и «Личная память»).
 * Использует IndexedDB (вместо ограниченного 5 МБ localStorage),
 * чтобы безопасно вмещать десятки и сотни тысяч записей вплоть до бюджета 1 ГБ.
 */

export const KNOWLEDGE_BUDGET_BYTES = 1024 * 1024 * 1024; // 1 ГБ бюджет для базы знаний
const DB_NAME = 'alexmob_knowledge_db_v1';
const DB_VERSION = 2;
const STORE_ENTRIES = 'entries';
const STORE_META = 'meta';
const META_BACKUP_KEY = 'last_public_backup';

interface NativeLibraryBridge {
  isAvailable?: () => boolean;
  shareLibraryJson: (fileName: string, jsonContent: string) => boolean;
  getStorageStats?: () => string;
}

function getNativeLibraryBridge(): NativeLibraryBridge | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { AlexNativeLibrary?: NativeLibraryBridge };
  const bridge = win.AlexNativeLibrary;
  if (!bridge || typeof bridge.shareLibraryJson !== 'function') return null;
  return bridge;
}

export function isNativeLibraryShareReady(): boolean {
  return getNativeLibraryBridge() !== null;
}

function getNativeStorageStats(): { availableBytes: number | null; totalBytes: number | null } {
  const bridge = getNativeLibraryBridge();
  if (!bridge || typeof bridge.getStorageStats !== 'function') {
    return { availableBytes: null, totalBytes: null };
  }
  try {
    const parsed = JSON.parse(bridge.getStorageStats()) as {
      availableBytes?: number;
      totalBytes?: number;
    };
    return {
      availableBytes:
        typeof parsed.availableBytes === 'number' ? parsed.availableBytes : null,
      totalBytes:
        typeof parsed.totalBytes === 'number' ? parsed.totalBytes : null,
    };
  } catch {
    return { availableBytes: null, totalBytes: null };
  }
}

let cachedDbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      cachedDbPromise = null;
      reject(new Error('IndexedDB недоступен'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ENTRIES)) {
        const store = db.createObjectStore(STORE_ENTRIES, { keyPath: 'id' });
        store.createIndex('scope', 'scope', { unique: false });
      }
      if (db.objectStoreNames.contains(STORE_ENTRIES)) {
        const store = req.transaction?.objectStore(STORE_ENTRIES);
        if (store && !store.indexNames.contains('searchTokens')) {
          store.createIndex('searchTokens', 'searchTokens', { unique: false, multiEntry: true });
        }
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        cachedDbPromise = null;
      };
      db.onversionchange = () => {
        db.close();
        cachedDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      cachedDbPromise = null;
      reject(req.error ?? new Error('Не удалось открыть базу знаний'));
    };
    req.onblocked = () => {
      cachedDbPromise = null;
      reject(new Error('База знаний заблокирована другой вкладкой'));
    };
  });
  return cachedDbPromise;
}

async function idbGetAllEntries(): Promise<KnowledgeEntry[]> {
  try {
    const db = await openDb();
    return await new Promise<KnowledgeEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const store = tx.objectStore(STORE_ENTRIES);
      const req = store.getAll();
      req.onsuccess = () => resolve((req.result as KnowledgeEntry[]) ?? []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return memoryFallback.slice();
  }
}

async function idbPutEntries(entries: KnowledgeEntry[]): Promise<void> {
  if (entries.length === 0) return;
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      const store = tx.objectStore(STORE_ENTRIES);
      for (const entry of entries) {
        const searchTokens = Array.from(new Set([
          ...extractStems(entry.query),
          ...entry.triggers.flatMap((trigger) => Array.from(extractStems(trigger))),
        ]));
        store.put({ ...entry, searchTokens });
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    for (const entry of entries) {
      const idx = memoryFallback.findIndex((x) => x.id === entry.id);
      if (idx >= 0) memoryFallback[idx] = entry;
      else memoryFallback.push(entry);
    }
  }
}

async function idbDeleteEntry(id: string): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      tx.objectStore(STORE_ENTRIES).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    memoryFallback = memoryFallback.filter((x) => x.id !== id);
  }
}

async function idbReplacePublicEntries(entries: KnowledgeEntry[]): Promise<void> {
  const publicEntries = entries.filter((e) => e.scope === 'public');
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      const store = tx.objectStore(STORE_ENTRIES);
      // Удаляем СТРОГО только записи общей библиотеки, не затрагивая личную память владельца.
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value as KnowledgeEntry;
          if (val.scope !== 'private') {
            cursor.delete();
          }
          cursor.continue();
          return;
        }
        for (const e of publicEntries) {
          const searchTokens = Array.from(new Set([
            ...extractStems(e.query),
            ...e.triggers.flatMap((trigger) => Array.from(extractStems(trigger))),
          ]));
          store.put({ ...e, scope: 'public', searchTokens });
        }
      };
      cursorReq.onerror = () => reject(cursorReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    const privateOnly = memoryFallback.filter((e) => e.scope === 'private');
    memoryFallback = [...privateOnly, ...publicEntries];
  }
}

interface BackupMetaRecord {
  key: string;
  savedAt: number;
  entries: KnowledgeEntry[];
}

async function idbSaveBackup(entries: KnowledgeEntry[]): Promise<void> {
  const record: BackupMetaRecord = {
    key: META_BACKUP_KEY,
    savedAt: Date.now(),
    entries: entries.filter((e) => e.scope === 'public'),
  };
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    backupFallback = record;
  }
}

async function idbLoadBackup(): Promise<BackupMetaRecord | null> {
  try {
    const db = await openDb();
    return await new Promise<BackupMetaRecord | null>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const req = tx.objectStore(STORE_META).get(META_BACKUP_KEY);
      req.onsuccess = () => resolve((req.result as BackupMetaRecord) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return backupFallback;
  }
}

let memoryFallback: KnowledgeEntry[] = [];
let backupFallback: BackupMetaRecord | null = null;
let initialized = false;

export async function ensureKnowledgeInitialized(): Promise<KnowledgeEntry[]> {
  let all = await idbGetAllEntries();
  if (!initialized || all.length === 0) {
    const existingIds = new Set(all.map((e) => e.id));
    const missingStarter = STARTER_KNOWLEDGE.filter((s) => !existingIds.has(s.id));
    if (missingStarter.length > 0) {
      await idbPutEntries(missingStarter);
      all = [...all, ...missingStarter];
    }
    initialized = true;
  }
  return all;
}

async function backfillSearchTokens(): Promise<void> {
  try {
    const db = await openDb();
    const alreadyIndexed = await new Promise<boolean>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readonly');
      const request = tx.objectStore(STORE_META).get('search_tokens_v1');
      request.onsuccess = () => resolve(Boolean(request.result));
      request.onerror = () => reject(request.error);
    });
    if (alreadyIndexed) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readwrite');
      const store = tx.objectStore(STORE_ENTRIES);
      const request = store.openCursor();
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) { resolve(); return; }
        const entry = cursor.value as KnowledgeEntry & { searchTokens?: string[] };
        if (!Array.isArray(entry.searchTokens)) {
          const searchTokens = Array.from(new Set([
            ...extractStems(entry.query),
            ...entry.triggers.flatMap((trigger) => Array.from(extractStems(trigger))),
          ]));
          cursor.update({ ...entry, searchTokens });
        }
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
      tx.onerror = () => reject(tx.error);
    });
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_META, 'readwrite');
      tx.objectStore(STORE_META).put({ key: 'search_tokens_v1', ready: true });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Без IndexedDB работаем через резервный список в памяти
  }
}

export async function initializeKnowledgeStore(): Promise<void> {
  try {
    const db = await openDb();
    const existing = await new Promise<Set<string>>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const store = tx.objectStore(STORE_ENTRIES);
      const ids = new Set<string>();
      let pending = STARTER_KNOWLEDGE.length;
      if (pending === 0) { resolve(ids); return; }
      for (const starter of STARTER_KNOWLEDGE) {
        const request = store.getKey(starter.id);
        request.onsuccess = () => {
          if (request.result) ids.add(starter.id);
          pending--;
          if (pending === 0) resolve(ids);
        };
        request.onerror = () => reject(request.error);
      }
      tx.onerror = () => reject(tx.error);
    });
    const missing = STARTER_KNOWLEDGE.filter((entry) => !existing.has(entry.id));
    if (missing.length) await idbPutEntries(missing);
    await backfillSearchTokens();
    initialized = true;
  } catch {
    await ensureKnowledgeInitialized();
  }
}

export async function getAllKnowledgeEntries(): Promise<KnowledgeEntry[]> {
  return ensureKnowledgeInitialized();
}

export async function getKnowledgeStats(preloadedEntries?: KnowledgeEntry[]): Promise<KnowledgeStats> {
  const all = preloadedEntries ?? await ensureKnowledgeInitialized();
  let publicCount = 0;
  let privateCount = 0;
  let bytes = 0;
  const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  for (const e of all) {
    if (e.scope === 'private') privateCount++;
    else publicCount++;
    const raw = JSON.stringify(e);
    bytes += encoder ? encoder.encode(raw).length : raw.length * 2;
  }
  const backup = await idbLoadBackup();
  const phone = getNativeStorageStats();
  return {
    publicCount,
    privateCount,
    estimatedBytes: bytes,
    budgetBytes: KNOWLEDGE_BUDGET_BYTES,
    hasBackup: Boolean(backup && backup.entries.length > 0),
    lastBackupAt: backup?.savedAt ?? null,
    phoneAvailableBytes: phone.availableBytes,
    phoneTotalBytes: phone.totalBytes,
  };
}

// Простая нормализация и лёгкий стемминг русских слов для нечёткого поиска
const STOP_WORDS = new Set([
  'алекс', 'слушай', 'скажи', 'подскажи', 'пожалуйста', 'ну', 'эй', 'вот',
  'мне', 'я', 'ты', 'мы', 'вы', 'и', 'в', 'на', 'с', 'по', 'к', 'о', 'об',
  'за', 'из', 'у', 'а', 'но', 'же', 'ли', 'бы', 'то', 'это', 'тут', 'там',
]);

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^a-zа-я0-9\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stemRussianWord(word: string): string {
  if (word.length <= 4) return word;
  return word.replace(
    /(ами|ями|ого|его|ому|ему|ыми|ими|ить|ать|ять|ешь|ете|ите|ают|яют|ость|ение|ание|ой|ей|ий|ый|ая|яя|ое|ее|ые|ие|ом|ем|ам|ям|ах|ях|ов|ев|ей|ия|ию|ии|ла|ло|ли|ся|сь|а|я|о|е|у|ю|ы|и|ь)$/,
    ''
  );
}

function extractStems(text: string): Set<string> {
  const words = normalizeText(text).split(' ');
  const stems = new Set<string>();
  for (const w of words) {
    if (!w || STOP_WORDS.has(w)) continue;
    stems.add(stemRussianWord(w));
  }
  return stems;
}

export interface KnowledgeMatch {
  entry: KnowledgeEntry;
  score: number;
  rawScore: number;
}

export interface MatchKnowledgeOptions {
  limit?: number;
  minScore?: number;
}

export type DictionaryTab = 'all' | 'public' | 'private' | 'starter';

export function filterDictionaryEntries(
  entries: KnowledgeEntry[],
  options: { tab: DictionaryTab; query: string }
): KnowledgeEntry[] {
  const normQuery = normalizeText(options.query);
  const filtered = entries.filter((entry) => {
    if (options.tab === 'private' && entry.scope !== 'private') return false;
    if (options.tab === 'public' && entry.scope !== 'public') return false;
    if (options.tab === 'starter' && entry.source !== 'starter') return false;
    if (!normQuery) return true;
    const haystack = normalizeText(
      `${entry.query} ${entry.triggers.join(' ')} ${entry.answer} ${entry.category}`
    );
    return haystack.includes(normQuery);
  });

  // Личные и изменённые владельцем записи показываем выше стартовых
  return filtered.sort((a, b) => {
    const rank = (e: KnowledgeEntry) =>
      e.scope === 'private' ? 0 : e.source === 'owner' ? 1 : e.source === 'imported' ? 2 : 3;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.query.localeCompare(b.query, 'ru');
  });
}

export function matchKnowledgeEntries(
  input: string,
  entries: KnowledgeEntry[],
  options?: MatchKnowledgeOptions
): KnowledgeMatch[] {
  const limit = Math.max(1, options?.limit ?? 3);
  const minScore = options?.minScore ?? 0.55;
  const normInput = normalizeText(input);
  if (!normInput || normInput.length < 2) return [];

  const inputStems = extractStems(normInput);
  if (inputStems.size === 0) {
    // Например, короткое слово «да», «нет», «ок»
    const exactMatches: KnowledgeMatch[] = [];
    for (const entry of entries) {
      const matched =
        normalizeText(entry.query) === normInput ||
        entry.triggers.some((t) => normalizeText(t) === normInput);
      if (matched) {
        exactMatches.push({
          entry,
          rawScore: 1,
          score: entry.scope === 'private' ? 1.08 : 1,
        });
      }
    }
    return exactMatches
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  }

  const matches: KnowledgeMatch[] = [];

  for (const entry of entries) {
    const candidates = [entry.query, ...entry.triggers];
    let entryBest = 0;

    for (const phrase of candidates) {
      const normPhrase = normalizeText(phrase);
      if (!normPhrase) continue;

      if (normPhrase === normInput) {
        entryBest = Math.max(entryBest, 1.0);
        continue;
      }
      if (
        normPhrase.length >= 4 &&
        (normInput.includes(normPhrase) || normPhrase.includes(normInput))
      ) {
        const lenRatio =
          Math.min(normPhrase.length, normInput.length) /
          Math.max(normPhrase.length, normInput.length);
        if (lenRatio >= 0.45) {
          entryBest = Math.max(entryBest, 0.72 + lenRatio * 0.2);
        }
      }

      const phraseStems = extractStems(normPhrase);
      if (phraseStems.size === 0) continue;

      let overlap = 0;
      for (const s of phraseStems) {
        if (inputStems.has(s)) overlap++;
      }
      if (overlap === 0) continue;

      const precision = overlap / phraseStems.size;
      const recall = overlap / inputStems.size;
      const f1 = (2 * precision * recall) / (precision + recall);
      if (f1 > entryBest) entryBest = f1;
    }

    if (entryBest >= minScore) {
      // Личная память владельца всегда имеет приоритет над общей библиотекой
      const weightedScore = entry.scope === 'private' ? entryBest + 0.08 : entryBest;
      matches.push({ entry, rawScore: entryBest, score: weightedScore });
    }
  }

  return matches
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

export function matchKnowledgeReply(
  input: string,
  entries: KnowledgeEntry[]
): KnowledgeEntry | null {
  return matchKnowledgeEntries(input, entries, { limit: 1, minScore: 0.55 })[0]?.entry ?? null;
}

export async function findKnowledgeMatches(
  input: string,
  options?: MatchKnowledgeOptions
): Promise<KnowledgeMatch[]> {
  const normInput = normalizeText(input);
  if (!normInput || normInput.length < 2) return [];
  const limit = Math.max(1, options?.limit ?? 3);
  const minScore = options?.minScore ?? 0.36;
  const tokens = Array.from(extractStems(normInput)).slice(0, 6);
  try {
    const db = await openDb();
    const candidates = new Map<string, KnowledgeEntry>();

    // Сначала подбираем все личные записи (их обычно немного, и они всегда важнее общей библиотеки)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ENTRIES, 'readonly');
      const scopeIdx = tx.objectStore(STORE_ENTRIES).index('scope');
      const request = scopeIdx.openCursor(IDBKeyRange.only('private'));
      let count = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || count >= 500) { resolve(); return; }
        const entry = cursor.value as KnowledgeEntry;
        candidates.set(entry.id, entry);
        count++;
        cursor.continue();
      };
      request.onerror = () => reject(request.error);
    });

    if (tokens.length === 0) {
      // Короткий запрос / стоп-слова: просматриваем ограниченную выборку для точного совпадения
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_ENTRIES, 'readonly');
        const request = tx.objectStore(STORE_ENTRIES).openCursor();
        let count = 0;
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || count >= 600) { resolve(); return; }
          const entry = cursor.value as KnowledgeEntry;
          candidates.set(entry.id, entry);
          count++;
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
      });
    } else {
      await Promise.all(tokens.map((token) => new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_ENTRIES, 'readonly');
        const index = tx.objectStore(STORE_ENTRIES).index('searchTokens');
        const request = index.openCursor(IDBKeyRange.only(token));
        let count = 0;
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor || count >= 1200) { resolve(); return; }
          const entry = cursor.value as KnowledgeEntry;
          candidates.set(entry.id, entry);
          count++;
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
      })));
    }
    return matchKnowledgeEntries(input, Array.from(candidates.values()), { limit, minScore });
  } catch {
    const fallbackEntries = await ensureKnowledgeInitialized();
    return matchKnowledgeEntries(input, fallbackEntries, { limit, minScore });
  }
}

export async function findKnowledgeReply(input: string): Promise<KnowledgeEntry | null> {
  const matches = await findKnowledgeMatches(input, { limit: 1, minScore: 0.55 });
  return matches[0]?.entry ?? null;
}

export async function saveOwnerKnowledgePair(params: {
  query: string;
  answer: string;
  scope: KnowledgeScope;
  category?: string;
  triggers?: string[];
}): Promise<KnowledgeEntry> {
  const cleanQuery = params.query.trim();
  const cleanAnswer = params.answer.trim();
  const cleanTriggers = Array.from(
    new Set(
      (params.triggers ?? [])
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  );
  const normQuery = normalizeText(cleanQuery);
  const all = await ensureKnowledgeInitialized();

  // Если точно такая же фраза уже сохранена владельцем в выбранной базе — обновляем ответ
  const existing = all.find(
    (e) =>
      e.scope === params.scope &&
      e.source === 'owner' &&
      normalizeText(e.query) === normQuery
  );

  const entry: KnowledgeEntry = existing
    ? {
        ...existing,
        answer: cleanAnswer,
        triggers: cleanTriggers.length > 0 ? cleanTriggers : existing.triggers,
        category: params.category?.trim() || existing.category,
        updatedAt: Date.now(),
      }
    : {
        id: `${params.scope === 'private' ? 'priv' : 'pub'}-${Date.now()}-${Math.random()
          .toString(36)
          .slice(2, 7)}`,
        scope: params.scope,
        category:
          params.category?.trim() ||
          (params.scope === 'private' ? 'Личное' : 'Своё обучение'),
        query: cleanQuery,
        triggers: cleanTriggers,
        answer: cleanAnswer,
        source: 'owner',
        updatedAt: Date.now(),
      };

  await idbPutEntries([entry]);
  return entry;
}

export async function updateKnowledgeEntry(
  id: string,
  updates: {
    query: string;
    answer: string;
    scope: KnowledgeScope;
    category?: string;
    triggers?: string[];
  }
): Promise<KnowledgeEntry> {
  const all = await ensureKnowledgeInitialized();
  const existing = all.find((e) => e.id === id);
  if (!existing) {
    throw new Error('Запись не найдена в библиотеке.');
  }
  const cleanTriggers = Array.from(
    new Set(
      (updates.triggers ?? [])
        .map((t) => t.trim())
        .filter((t) => t.length > 0)
    )
  );
  const updated: KnowledgeEntry = {
    ...existing,
    query: updates.query.trim(),
    answer: updates.answer.trim(),
    scope: updates.scope,
    category: updates.category?.trim() || existing.category || 'Своё обучение',
    triggers: cleanTriggers,
    // Любую правленную владельцем запись помечаем как owner, чтобы не терялась при обновлении
    source: 'owner',
    updatedAt: Date.now(),
  };
  await idbPutEntries([updated]);
  return updated;
}

export async function deleteKnowledgeEntry(id: string): Promise<void> {
  await idbDeleteEntry(id);
}

// SHA-256 для проверки целостности файла библиотеки (защита от битых файлов при обмене)
async function sha256Hex(text: string): Promise<string> {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
      const buf = new TextEncoder().encode(text);
      const hash = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(hash))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // fallback ниже
  }
  // Запасной детерминированный хеш для старых небезопасных сред
  let h1 = 0xdeadbeef ^ text.length;
  let h2 = 0x41c6ce57 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export async function buildPublicLibraryBundle(): Promise<{
  bundle: KnowledgeBundle;
  json: string;
  fileName: string;
}> {
  const all = await ensureKnowledgeInitialized();
  // СТРОГО обезличенная общая библиотека — ни одной записи из личной памяти!
  const publicOnly = all
    .filter((e) => e.scope === 'public')
    .map(({ scope: _omit, ...rest }) => {
      void _omit;
      return rest;
    });

  const payloadForHash = JSON.stringify(publicOnly);
  const sha256 = await sha256Hex(payloadForHash);

  const bundle: KnowledgeBundle = {
    format: 'alexmob-knowledge-library',
    formatVersion: 1,
    appVersion: ALEX_APP_VERSION,
    scope: 'public',
    exportedAt: Date.now(),
    entryCount: publicOnly.length,
    sha256,
    entries: publicOnly,
  };

  const dateTag = new Date().toISOString().slice(0, 10);
  return {
    bundle,
    json: JSON.stringify(bundle, null, 2),
    fileName: `alex-public-library-${dateTag}.alexlib.json`,
  };
}

export async function shareOrDownloadPublicLibrary(): Promise<{
  method: 'android_share' | 'browser_download';
  entryCount: number;
  fileName: string;
}> {
  const { bundle, json, fileName } = await buildPublicLibraryBundle();

  // В Android APK открываем настоящее системное меню «Поделиться» (Telegram, Google Диск, Файлы и т.д.)
  const native = getNativeLibraryBridge();
  if (native) {
    const ok = native.shareLibraryJson(fileName, json);
    if (ok) {
      return {
        method: 'android_share',
        entryCount: bundle.entryCount,
        fileName,
      };
    }
  }

  // В браузерном предпросмотре скачиваем файл локально
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);

  return {
    method: 'browser_download',
    entryCount: bundle.entryCount,
    fileName,
  };
}

export async function importPublicLibraryJson(
  rawJson: string,
  mode: KnowledgeImportMode
): Promise<KnowledgeImportReport> {
  const parsed = JSON.parse(rawJson) as Partial<KnowledgeBundle>;
  if (
    !parsed ||
    parsed.format !== 'alexmob-knowledge-library' ||
    !Array.isArray(parsed.entries)
  ) {
    throw new Error('Файл не похож на библиотеку знаний «Алекс» (.alexlib.json).');
  }

  // Проверка целостности контрольной суммы SHA-256
  const payloadHash = await sha256Hex(JSON.stringify(parsed.entries));
  const checksumValid =
    typeof parsed.sha256 === 'string' && parsed.sha256 === payloadHash;
  if (!checksumValid) {
    throw new Error(
      'Контрольная сумма файла не совпала — файл повреждён или был изменён вручную. Импорт отменён для защиты вашей базы.'
    );
  }

  const all = await ensureKnowledgeInitialized();
  const currentPublic = all.filter((e) => e.scope === 'public');

  // Автоматическая резервная копия ПЕРЕД любым объединением/обновлением
  await idbSaveBackup(currentPublic);

  const byId = new Map<string, KnowledgeEntry>(currentPublic.map((e) => [e.id, e]));
  const byQueryNorm = new Map<string, KnowledgeEntry>(
    currentPublic.map((e) => [normalizeText(e.query), e])
  );

  let added = 0;
  let updated = 0;
  let skipped = 0;
  const toPut: KnowledgeEntry[] = [];

  for (const item of parsed.entries) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      typeof item.query !== 'string' ||
      typeof item.answer !== 'string'
    ) {
      skipped++;
      continue;
    }

    const cleanQuery = item.query.trim();
    const cleanAnswer = item.answer.trim();
    if (!cleanQuery || !cleanAnswer) {
      skipped++;
      continue;
    }

    const normQ = normalizeText(cleanQuery);
    const existingById = byId.get(item.id);
    const existingByQuery = byQueryNorm.get(normQ);
    const existing = existingById ?? existingByQuery;
    const incomingUpdated =
      typeof item.updatedAt === 'number' ? item.updatedAt : Date.now();

    if (!existing) {
      const next: KnowledgeEntry = {
        id: item.id,
        scope: 'public',
        category: typeof item.category === 'string' ? item.category : 'Общее',
        triggers: Array.isArray(item.triggers)
          ? item.triggers.filter((t): t is string => typeof t === 'string')
          : [],
        query: cleanQuery,
        answer: cleanAnswer,
        source: 'imported',
        updatedAt: incomingUpdated,
      };
      toPut.push(next);
      byId.set(next.id, next);
      byQueryNorm.set(normQ, next);
      added++;
      continue;
    }

    if (mode === 'delta') {
      // В режиме «Только новое» обновляем запись лишь если входящая версия действительно новее
      if (incomingUpdated > existing.updatedAt && cleanAnswer !== existing.answer) {
        const merged: KnowledgeEntry = {
          ...existing,
          answer: cleanAnswer,
          triggers: Array.from(
            new Set([
              ...existing.triggers,
              ...(Array.isArray(item.triggers)
                ? item.triggers.filter((t): t is string => typeof t === 'string')
                : []),
            ])
          ),
          updatedAt: incomingUpdated,
        };
        toPut.push(merged);
        updated++;
      } else {
        skipped++;
      }
      continue;
    }

    // Режим «Объединение»: сохраняем уникальные формулировки-триггеры обоих помощников
    const nextTriggers = Array.from(
      new Set([
        ...existing.triggers,
        ...(Array.isArray(item.triggers)
          ? item.triggers.filter((t): t is string => typeof t === 'string')
          : []),
      ])
    );
    const triggersChanged = nextTriggers.length !== existing.triggers.length;
    const answerNewer =
      incomingUpdated > existing.updatedAt && cleanAnswer !== existing.answer;

    if (triggersChanged || answerNewer) {
      const merged: KnowledgeEntry = {
        ...existing,
        triggers: nextTriggers,
        answer: answerNewer ? cleanAnswer : existing.answer,
        updatedAt: Math.max(existing.updatedAt, incomingUpdated),
      };
      toPut.push(merged);
      updated++;
    } else {
      skipped++;
    }
  }

  await idbPutEntries(toPut);

  return {
    totalInFile: parsed.entries.length,
    added,
    updated,
    skipped,
    checksumValid,
    mode,
    backupCreated: true,
  };
}

export async function rollbackLastPublicImport(): Promise<number> {
  const backup = await idbLoadBackup();
  if (!backup || backup.entries.length === 0) {
    throw new Error('Резервная копия не найдена.');
  }
  await idbReplacePublicEntries(backup.entries);
  return backup.entries.length;
}
