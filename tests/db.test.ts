// Must load before Dexie so it picks up the in-memory IndexedDB.
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db, updateSettings } from '../src/db/db';
import { buildBackup, parseBackup, restoreBackup } from '../src/db/backup';
import type { CashSession, TournamentSession } from '../src/db/schema';
import {
  addBounty,
  addBuyIn,
  addRebuy,
  createSession,
  endCash,
  endTournament,
  toggleBreak,
  undoBounty,
  undoBuyIn,
  undoRebuy,
} from '../src/lib/actions';
import { cash, mtt } from './fixtures';

beforeEach(async () => {
  await Promise.all([db.sessions.clear(), db.venues.clear(), db.transactions.clear(), db.settings.clear()]);
});

const getCash = async (id: number) => (await db.sessions.get(id)) as CashSession;
const getMtt = async (id: number) => (await db.sessions.get(id)) as TournamentSession;

describe('live cash actions', () => {
  it('undoBuyIn removes the last rebuy but never the first buy-in', async () => {
    const id = await createSession(cash({ status: 'live', endedAt: undefined }));
    await addBuyIn(id, 200);
    expect((await getCash(id)).buyIns).toHaveLength(2);
    await undoBuyIn(id);
    await undoBuyIn(id);
    expect((await getCash(id)).buyIns).toHaveLength(1);
  });

  it('endCash closes an open break and records cash-out and expenses', async () => {
    const id = await createSession(cash({ status: 'live', endedAt: undefined, startedAt: Date.now() - 3_600_000 }));
    await toggleBreak(id);
    expect((await getCash(id)).breaks.at(-1)?.to).toBeUndefined();
    await endCash(id, 450, 25);
    const s = await getCash(id);
    expect(s.status).toBe('done');
    expect(s.cashOut).toBe(450);
    expect(s.expenses).toBe(25);
    expect(s.endedAt).toBeDefined();
    expect(s.breaks.at(-1)?.to).toBe(s.endedAt);
  });

  it('a note saved while live survives ending the session', async () => {
    const id = await createSession(cash({ status: 'live', endedAt: undefined }));
    await db.sessions.update(id, { notes: 'seat 3 limps everything' });
    await endCash(id, 300);
    expect((await getCash(id)).notes).toBe('seat 3 limps everything');
  });
});

describe('live tournament actions', () => {
  it('rebuy and bounty can be undone', async () => {
    const id = await createSession(mtt({ status: 'live', endedAt: undefined }));
    await addRebuy(id, 90);
    await addBounty(id, 50);
    await addBounty(id, 25);
    await undoRebuy(id);
    await undoBounty(id, 25);
    const s = await getMtt(id);
    expect(s.rebuys).toEqual([]);
    expect(s.bountiesWon).toBe(50);
  });

  it('undoBounty never goes below zero', async () => {
    const id = await createSession(mtt({ status: 'live', endedAt: undefined }));
    await undoBounty(id, 100);
    expect((await getMtt(id)).bountiesWon).toBe(0);
  });

  it('endTournament closes an open break and records the finish', async () => {
    const id = await createSession(mtt({ status: 'live', endedAt: undefined, startedAt: Date.now() - 3_600_000 }));
    await toggleBreak(id);
    await endTournament(id, { prize: 800, finish: 6, fieldSize: 120, expenses: 40 });
    const s = await getMtt(id);
    expect(s).toMatchObject({ status: 'done', prize: 800, finish: 6, fieldSize: 120, expenses: 40 });
    expect(s.breaks.at(-1)?.to).toBe(s.endedAt);
  });
});

describe('backup and restore', () => {
  async function seed() {
    const venueId = (await db.venues.add({ name: 'Casino Helsinki', city: 'Helsinki', country: 'Finland', defaultCurrency: 'EUR' })) as number;
    await createSession(cash({ venueId, cashOut: 350, notes: 'good table' }));
    await createSession(mtt({ venueId, rebuys: [{ at: 1, amount: 90 }], prize: 500, finish: 3, fieldSize: 80 }));
    await createSession(cash({ currency: 'USD', fxToEur: 0.92, tags: ['vegas'] }));
    await db.transactions.add({ at: 1, type: 'deposit', amount: 1000, note: 'start' });
    await updateSettings({ startingBankroll: 2000, games: ['NLH', 'PLO', 'Big O'] });
  }

  it('round-trips everything exactly', async () => {
    await seed();
    const before = await buildBackup();
    const parsed = parseBackup(JSON.stringify(before));
    await Promise.all([db.sessions.clear(), db.venues.clear(), db.transactions.clear(), db.settings.clear()]);
    await restoreBackup(parsed);
    const after = await buildBackup();
    expect(after.sessions).toEqual(before.sessions);
    expect(after.venues).toEqual(before.venues);
    expect(after.transactions).toEqual(before.transactions);
    expect(after.settings).toEqual(before.settings);
  });

  it('refuses files that are not Felt backups', () => {
    expect(() => parseBackup('not json')).toThrow(/not valid JSON/);
    expect(() => parseBackup('{"app":"other","sessions":[]}')).toThrow(/not a Felt backup/);
    expect(() => parseBackup('{"app":"felt","sessions":[]}')).toThrow(/no version/);
    expect(() => parseBackup('{"app":"felt","version":2,"sessions":[]}')).toThrow(/newer version/);
  });

  it('refuses a damaged session before anything is deleted', async () => {
    await seed();
    const count = await db.sessions.count();
    const bad = JSON.stringify({ app: 'felt', version: 1, sessions: [{ kind: 'cash' }] });
    expect(() => parseBackup(bad)).toThrow(/session 1 has no start time/);
    expect(await db.sessions.count()).toBe(count);
  });

  it('fills in missing optional fields so screens never see undefined arrays', () => {
    const b = parseBackup(
      JSON.stringify({
        app: 'felt',
        version: 1,
        sessions: [
          { kind: 'cash', startedAt: 1, endedAt: 2, status: 'done', sb: 1, bb: 2, cashOut: 100 },
          { kind: 'tournament', startedAt: 1, status: 'done', buyIn: 90 },
        ],
      }),
    );
    const [c, t] = b.sessions as [CashSession, TournamentSession];
    expect(c).toMatchObject({ buyIns: [], breaks: [], tags: [], stackChecks: [], notes: '', currency: 'EUR', fxToEur: 1, expenses: 0 });
    expect(t).toMatchObject({ entries: 1, fee: 0, rebuys: [], addOns: [], formats: [], prize: 0, bountiesWon: 0 });
    expect(b.venues).toEqual([]);
    expect(b.settings.games.length).toBeGreaterThan(0);
  });

  it('refuses a foreign-currency session with no exchange rate', () => {
    const bad = JSON.stringify({ app: 'felt', version: 1, sessions: [{ kind: 'cash', startedAt: 1, currency: 'USD' }] });
    expect(() => parseBackup(bad)).toThrow(/no exchange rate for USD/);
  });
});
