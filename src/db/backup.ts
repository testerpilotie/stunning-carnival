import { db, getSettings, updateSettings } from './db';
import { DEFAULT_SETTINGS, type Session, type Settings, type Transaction, type Venue } from './schema';
import { addOnTotal, hoursPlayed, invested, rebuyTotal, resultEur, resultLocal, returned, stakeLabel } from '../lib/calc';
import { date, time } from '../lib/format';

export interface Backup {
  app: 'felt';
  version: 1;
  exportedAt: number;
  sessions: Session[];
  venues: Venue[];
  transactions: Transaction[];
  settings: Settings;
}

export async function buildBackup(): Promise<Backup> {
  return {
    app: 'felt',
    version: 1,
    exportedAt: Date.now(),
    sessions: await db.sessions.toArray(),
    venues: await db.venues.toArray(),
    transactions: await db.transactions.toArray(),
    settings: await getSettings(),
  };
}

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/**
 * Hands the file to the OS share sheet where possible (iOS: Save to Files / iCloud Drive),
 * otherwise triggers a normal download.
 */
export async function shareOrDownload(blob: Blob, filename: string): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const file = new File([blob], filename, { type: blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: filename });
      return 'shared';
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return 'cancelled';
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  return 'downloaded';
}

export async function saveBackup(): Promise<boolean> {
  const data = await buildBackup();
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const res = await shareOrDownload(blob, `felt-backup-${stamp()}.json`);
  if (res === 'cancelled') return false;
  await updateSettings({ lastBackupAt: Date.now() });
  return true;
}

export const BACKUP_VERSION = 1;

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fallback);
const optNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, fallback: string) => (typeof v === 'string' ? v : fallback);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const events = (v: unknown) =>
  Array.isArray(v) ? v.filter(isObj).map((e) => ({ at: num(e.at, 0), amount: num(e.amount, 0) })) : [];

/** Checks one session and fills in any missing optional fields; throws when it can't be trusted. */
function cleanSession(raw: unknown, i: number): Session {
  const where = `session ${i + 1}`;
  if (!isObj(raw)) throw new Error(`The backup is damaged (${where} is not a record).`);
  if (raw.kind !== 'cash' && raw.kind !== 'tournament') throw new Error(`The backup is damaged (${where} has no type).`);
  const startedAt = optNum(raw.startedAt);
  if (startedAt === undefined) throw new Error(`The backup is damaged (${where} has no start time).`);
  const currency = str(raw.currency, 'EUR');
  const base = {
    ...(optNum(raw.id) !== undefined ? { id: raw.id as number } : {}),
    status: raw.status === 'live' ? ('live' as const) : ('done' as const),
    startedAt,
    endedAt: optNum(raw.endedAt),
    breaks: Array.isArray(raw.breaks) ? raw.breaks.filter(isObj).map((b) => ({ from: num(b.from, startedAt), to: optNum(b.to) })) : [],
    venueId: optNum(raw.venueId),
    game: str(raw.game, 'NLH'),
    currency,
    fxToEur: num(raw.fxToEur, 0) > 0 ? (raw.fxToEur as number) : currency === 'EUR' ? 1 : 0,
    tags: strs(raw.tags),
    notes: str(raw.notes, ''),
    stackChecks: events(raw.stackChecks),
    expenses: num(raw.expenses, 0),
  };
  if (!(base.fxToEur > 0)) throw new Error(`The backup is damaged (${where} has no exchange rate for ${currency}).`);
  if (raw.kind === 'cash') {
    return { ...base, kind: 'cash', sb: num(raw.sb, 0), bb: num(raw.bb, 0), buyIns: events(raw.buyIns), cashOut: optNum(raw.cashOut) };
  }
  return {
    ...base,
    kind: 'tournament',
    eventName: str(raw.eventName, ''),
    buyIn: num(raw.buyIn, 0),
    fee: num(raw.fee, 0),
    entries: Math.max(1, Math.round(num(raw.entries, 1))),
    rebuys: events(raw.rebuys),
    addOns: events(raw.addOns),
    bountiesWon: num(raw.bountiesWon, 0),
    prize: num(raw.prize, 0),
    fieldSize: optNum(raw.fieldSize),
    finish: optNum(raw.finish),
    guarantee: optNum(raw.guarantee),
    startingStack: optNum(raw.startingStack),
    formats: strs(raw.formats),
  };
}

/**
 * Reads a backup file and returns cleaned data, or throws with a reason a person can act on.
 * Nothing on the device is touched here, so a bad file can never wipe the current data.
 */
export function parseBackup(text: string): Backup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('This file is not a Felt backup (it is not valid JSON).');
  }
  if (!isObj(data) || data.app !== 'felt' || !Array.isArray(data.sessions)) throw new Error('This is not a Felt backup file.');
  const version = num(data.version, 0);
  if (version > BACKUP_VERSION) throw new Error('This backup was made by a newer version of Felt. Update the app, then restore.');
  if (version < 1) throw new Error('This backup has no version number, so it cannot be trusted.');

  const venues: Venue[] = (Array.isArray(data.venues) ? data.venues : []).filter(isObj).map((v, i) => {
    if (typeof v.name !== 'string') throw new Error(`The backup is damaged (venue ${i + 1} has no name).`);
    return {
      ...(optNum(v.id) !== undefined ? { id: v.id as number } : {}),
      name: v.name,
      city: str(v.city, ''),
      country: str(v.country, ''),
      defaultCurrency: str(v.defaultCurrency, 'EUR'),
    };
  });
  const transactions: Transaction[] = (Array.isArray(data.transactions) ? data.transactions : []).filter(isObj).map((t, i) => {
    if (t.type !== 'deposit' && t.type !== 'withdrawal') throw new Error(`The backup is damaged (bankroll entry ${i + 1}).`);
    return {
      ...(optNum(t.id) !== undefined ? { id: t.id as number } : {}),
      at: num(t.at, 0),
      type: t.type,
      amount: num(t.amount, 0),
      note: str(t.note, ''),
    };
  });
  const s = isObj(data.settings) ? data.settings : {};
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    startingBankroll: num(s.startingBankroll, 0),
    lastBackupAt: optNum(s.lastBackupAt),
    theme: s.theme === 'light' || s.theme === 'dark' ? s.theme : 'system',
    games: strs(s.games).length ? strs(s.games) : DEFAULT_SETTINGS.games,
    fxMemory: isObj(s.fxMemory)
      ? Object.fromEntries(Object.entries(s.fxMemory).filter((e): e is [string, number] => typeof e[1] === 'number' && e[1] > 0))
      : {},
  };

  return {
    app: 'felt',
    version: BACKUP_VERSION,
    exportedAt: num(data.exportedAt, 0),
    sessions: data.sessions.map(cleanSession),
    venues,
    transactions,
    settings,
  };
}

/**
 * Replaces everything on this device with the backup's contents. Runs as one IndexedDB
 * transaction: if any write fails, the clear is rolled back and the old data stays.
 */
export async function restoreBackup(b: Backup): Promise<void> {
  await db.transaction('rw', [db.sessions, db.venues, db.transactions, db.settings], async () => {
    await Promise.all([db.sessions.clear(), db.venues.clear(), db.transactions.clear(), db.settings.clear()]);
    await db.sessions.bulkPut(b.sessions);
    await db.venues.bulkPut(b.venues ?? []);
    await db.transactions.bulkPut(b.transactions ?? []);
    if (b.settings) await db.settings.put({ ...b.settings, id: 'settings' });
  });
}

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Semicolon-separated with comma decimals, so it opens cleanly in a Finnish-locale spreadsheet. */
export async function exportCsv(): Promise<void> {
  const sessions = (await db.sessions.toArray()).filter((s) => s.status === 'done').sort((a, b) => a.startedAt - b.startedAt);
  const venues = new Map((await db.venues.toArray()).map((v) => [v.id, v]));
  const dec = (n: number | undefined) => (n === undefined ? '' : String(Math.round(n * 100) / 100).replace('.', ','));
  const head = [
    'Date', 'Start', 'End', 'Type', 'Venue', 'City', 'Country', 'Game', 'Stakes / Event', 'Currency', 'FX to EUR',
    'Hours', 'Invested', 'Returned', 'Result', 'Result EUR', 'Entries', 'Rebuys', 'Add-ons', 'Finish', 'Field', 'Expenses', 'Tags', 'Notes',
  ];
  const rows = sessions.map((s) => {
    const v = s.venueId ? venues.get(s.venueId) : undefined;
    return [
      date(s.startedAt), time(s.startedAt), s.endedAt ? time(s.endedAt) : '', s.kind, v?.name, v?.city, v?.country, s.game,
      s.kind === 'cash' ? stakeLabel(s) : s.eventName, s.currency, dec(s.fxToEur), dec(hoursPlayed(s)), dec(invested(s)),
      dec(returned(s)), dec(resultLocal(s)), dec(resultEur(s)), s.kind === 'tournament' ? s.entries : '',
      s.kind === 'tournament' ? dec(rebuyTotal(s)) : '', s.kind === 'tournament' ? dec(addOnTotal(s)) : '',
      s.kind === 'tournament' ? s.finish : '', s.kind === 'tournament' ? s.fieldSize : '', dec(s.expenses), s.tags.join(', '), s.notes,
    ];
  });
  const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
  await shareOrDownload(new Blob([csv], { type: 'text/csv' }), `felt-sessions-${stamp()}.csv`);
}
