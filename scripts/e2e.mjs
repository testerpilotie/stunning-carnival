// End-to-end check of the built app in a phone-sized Chromium.
//
//   npm run build && npx vite preview --port 4173 &
//   node scripts/e2e.mjs [url] [screenshot-dir]
//
// Uses CHROMIUM_PATH if set (e.g. /opt/pw-browsers/chromium), otherwise Playwright's own browser.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const URL = process.argv[2] ?? 'http://localhost:4173/';
const OUT = process.argv[3] ?? fs.mkdtempSync(path.join(os.tmpdir(), 'felt-e2e-'));
fs.mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
// True only while the error-boundary check deliberately crashes a screen: React and the
// boundary both log that crash, and it is expected.
let crashExpected = false;
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => {
  if (m.type() === 'error' && !crashExpected) errors.push('console: ' + m.text());
});

const shot = (n) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });
const expectText = (t) => page.getByText(t, { exact: false }).first().waitFor({ timeout: 4000 });
const log = (...a) => console.log('✓', ...a);
const fail = (msg) => {
  throw new Error(msg);
};
const dialog = () => page.getByRole('dialog');

async function rawDb(fn, arg) {
  return page.evaluate(
    async ([src, a]) => {
      const db = await new Promise((res, rej) => {
        const r = indexedDB.open('felt');
        r.onsuccess = () => res(r.result);
        r.onerror = rej;
      });
      // eslint-disable-next-line no-new-func
      return new Function('db', 'arg', `return (${src})(db, arg)`)(db, a);
    },
    [fn.toString(), arg],
  );
}

// ---------------------------------------------------------------- empty start
await page.goto(URL);
await expectText('No sessions yet');
await shot('01-home-empty');
log('home empty');

// ---------------------------------------------------------------- cash session
await page.getByRole('link', { name: /Cash game/ }).click();
await page.locator('select').first().selectOption('__new');
await page.getByPlaceholder('Casino Helsinki').fill('Casino Helsinki');
await page.getByPlaceholder('Helsinki', { exact: true }).fill('Helsinki');
await page.getByRole('button', { name: 'Save' }).click();
await page.waitForTimeout(300);
await page.getByRole('button', { name: 'Start session' }).click();
await expectText('LIVE');
await page.getByRole('button', { name: /\+ Rebuy/ }).click();
await expectText('Rebuy 200 € added');

// Negative amounts are refused.
await page.getByRole('button', { name: /^Stack/ }).click();
await dialog().locator('input').fill('-50');
await expectText('without a minus sign');
if (!(await dialog().getByRole('button', { name: 'Save' }).isDisabled())) fail('negative stack accepted');
log('negative amount refused');
await dialog().locator('input').fill('520');
await dialog().getByRole('button', { name: 'Save' }).click();
await page.waitForTimeout(300);

// Notes save while typing, without leaving the field.
await page.getByPlaceholder(/Table dynamics/).fill('Seat 3 limps everything');
await page.waitForTimeout(900);
await page.reload();
await expectText('400 €');
if ((await page.getByPlaceholder(/Table dynamics/).inputValue()) !== 'Seat 3 limps everything') fail('note not saved');
log('live session and note survive reload');
await shot('02-live-cash');

await page.getByRole('button', { name: 'Cash out' }).click();
await dialog().locator('input').nth(0).fill('650');
await dialog().locator('input').nth(1).fill('30');
await page.getByRole('button', { name: 'End session' }).click();
await expectText('+250 €');
await expectText('Expenses 30 €');
await expectText('+220 €');
await shot('03-done-cash');
log('cash out +250, expense 30 shown');

// ---------------------------------------------------------------- tournament
await page.goto(URL + '#/new/tournament');
await page.getByPlaceholder('Friday Deepstack').fill('Friday Deepstack');
const moneyInputs = page.locator('input[inputmode="decimal"]');
await moneyInputs.nth(0).fill('90');
await moneyInputs.nth(1).fill('10');
await page.getByRole('button', { name: 'Start tournament' }).click();
await expectText('LIVE');
await page.getByRole('button', { name: /Re-entry/ }).click();
await expectText('Re-entry added');
await page.getByRole('button', { name: /^Rebuy/ }).click();
await dialog().locator('input').fill('90');
await page.getByRole('button', { name: 'Add rebuy' }).click();
await expectText('Rebuy 90 € added');
await page.getByRole('button', { name: /^Add-on/ }).click();
await dialog().locator('input').fill('90');
await page.getByRole('button', { name: 'Add add-on' }).click();
await expectText('Add-on 90 € added');
await page.getByRole('button', { name: 'Bounty +' }).click();
await dialog().locator('input').fill('50');
await dialog().getByRole('button', { name: 'Add' }).click();
await expectText('Bounty 50 € added');
await page.getByRole('button', { name: 'Undo' }).click();
await page.waitForTimeout(300);
if ((await page.locator('.live-numbers').textContent()).includes('50 €')) fail('bounty undo did not apply');
log('bounty has undo');
await expectText('380 €');
await page.getByRole('button', { name: 'Cashed' }).click();
await dialog().locator('input').nth(0).fill('800');
await dialog().locator('input').nth(1).fill('1');
await dialog().locator('input').nth(2).fill('120');
await dialog().getByRole('button', { name: 'End tournament' }).click();
await expectText('+420 €');
await expectText('+110,5');
await expectText('Top 0,8 % of the field');
log('tournament +420, ROI +110,5 %, winner shown as top 0,8 %');

// ---------------------------------------------------------------- live USD cash: up/down in $
await page.goto(URL + '#/new/cash');
await page.getByLabel('Currency').selectOption('USD');
await page.getByLabel(/1 USD in EUR/).fill('0,9');
await page.getByRole('button', { name: 'Start session' }).click();
await expectText('LIVE');
await page.getByRole('button', { name: /^Stack/ }).click();
await dialog().locator('input').fill('320');
await dialog().getByRole('button', { name: 'Save' }).click();
const upDownCell = page.locator('.live-numbers > div').nth(2).locator('.value');
await page.waitForFunction((el) => el.textContent.trim() !== '–', await upDownCell.elementHandle());
const upDown = (await upDownCell.textContent()).trim();
if (!/^\+120\s?\$$/.test(upDown)) fail('USD up/down shows ' + upDown);
log('USD game shows up/down as', upDown);
await page.getByRole('button', { name: 'Cash out' }).click();
await dialog().locator('input').nth(0).fill('320');
await page.getByRole('button', { name: 'End session' }).click();
await expectText('Session done');

// ---------------------------------------------------------------- a year of history
await rawDb(async (db) => {
  const H = 3600000;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const tx = db.transaction(['sessions', 'venues', 'settings', 'transactions'], 'readwrite');
  const add = (store, v) => new Promise((res) => (tx.objectStore(store).add(v).onsuccess = (e) => res(e.target.result)));
  const vids = [];
  for (const v of [
    { name: 'Olympic Park', city: 'Tallinn', country: 'Estonia', defaultCurrency: 'EUR' },
    { name: 'Kings Casino', city: 'Rozvadov', country: 'Czechia', defaultCurrency: 'EUR' },
    { name: 'Aria', city: 'Las Vegas', country: 'USA', defaultCurrency: 'USD' },
  ])
    vids.push(await add('venues', v));
  const start = new Date('2025-11-01T18:00:00').getTime();
  for (let i = 0; i < 70; i++) {
    const t = start + i * 4.9 * 24 * H + rnd() * 4 * H;
    const hours = 2 + rnd() * 6;
    const base = { status: 'done', startedAt: t, endedAt: t + hours * H, breaks: [], tags: rnd() < 0.15 ? ['trip'] : [], notes: '', stackChecks: [], expenses: rnd() < 0.1 ? 120 : 0 };
    const vegas = i > 50 && i < 56;
    const venueId = vegas ? vids[2] : rnd() < 0.5 ? 1 : vids[rnd() < 0.6 ? 0 : 1];
    const cur = vegas ? 'USD' : 'EUR';
    const fx = vegas ? 0.92 : 1;
    if (rnd() < 0.6) {
      const big = rnd() < 0.3;
      const bi = big ? 500 : 200;
      const n = rnd() < 0.3 ? 2 : 1;
      const out = Math.max(0, Math.round(bi * n + (rnd() - 0.45) * bi * 1.6 + hours * 6));
      await add('sessions', { ...base, kind: 'cash', venueId, currency: cur, fxToEur: fx, game: rnd() < 0.8 ? 'NLH' : 'PLO', sb: big ? 2 : 1, bb: big ? 5 : 2, buyIns: Array.from({ length: n }, () => ({ at: t, amount: bi })), cashOut: Math.round(out / 5) * 5 });
    } else {
      const [b, f] = [[90, 10], [135, 15], [270, 30], [990, 110]][Math.floor(rnd() * 4)];
      const field = 60 + Math.floor(rnd() * 300);
      const finish = 1 + Math.floor(rnd() ** 1.15 * field);
      const prize = finish <= field * 0.13 ? Math.round(((b * field) / Math.max(1.3, finish)) * 0.22) : 0;
      await add('sessions', { ...base, kind: 'tournament', venueId, currency: cur, fxToEur: fx, game: 'NLH', eventName: ['Daily Deepstack', 'Weekend Main', 'Bounty Hunter'][Math.floor(rnd() * 3)], buyIn: b, fee: f, entries: rnd() < 0.3 ? 2 : 1, rebuys: [], addOns: [], bountiesWon: rnd() < 0.2 ? 50 : 0, prize, fieldSize: field, finish, formats: rnd() < 0.5 ? ['Re-entry'] : ['Deepstack'] });
    }
  }
  tx.objectStore('settings').put({ id: 'settings', startingBankroll: 5000, theme: 'system', games: ['NLH', 'PLO', 'PLO5', 'Mixed', 'Big O'], fxMemory: {} });
  tx.objectStore('transactions').add({ at: start + 100 * 24 * H, type: 'withdrawal', amount: 1000, note: 'Summer trip' });
  await new Promise((res) => (tx.oncomplete = res));
});
await page.goto(URL);
await page.reload();
await expectText('Recent');
await shot('04-home-seeded');
log('history seeded');

// ---------------------------------------------------------------- stats
await page.goto(URL + '#/stats');
await expectText('Net result');
await expectText('Net after expenses');
await shot('05-stats-overview');

// Tap a month bar (stays "hovered" on touch), then narrow the date range: must not crash.
const monthCard = page.locator('.card', { hasText: 'By month' });
await monthCard.scrollIntoViewIfNeeded();
const monthBox = await monthCard.locator('svg').boundingBox();
await page.mouse.click(monthBox.x + monthBox.width - 12, monthBox.y + monthBox.height / 2);
await page.locator('.tooltip').first().waitFor({ timeout: 2000 });
await page.locator('.filters select').first().selectOption('90');
await page.waitForTimeout(300);
if (await page.getByText('This screen hit an error').count()) fail('chart crashed after filter change');
await page.locator('.filters select').first().selectOption('30');
await page.waitForTimeout(300);
if (await page.getByText('This screen hit an error').count()) fail('chart crashed after second filter change');
await page.locator('.filters select').first().selectOption('all');
log('tapped bar + filter change does not crash');

await page.getByRole('button', { name: 'Cash', exact: true }).click();
await expectText('How sure is your hourly?');
const stakeCard = page.locator('.card', { hasText: '€/h by blind size' });
const stakeRows = await stakeCard.locator('tbody tr td:first-child').allTextContents();
if (stakeRows[0] !== '1/2' || !stakeRows.includes('1/2 USD')) fail('stake rows ' + stakeRows);
await shot('06-stats-cash');

// Stakes filter keeps 1/2 € and 1/2 USD apart.
const stakeSelect = page.locator('.filters select', { has: page.locator('option', { hasText: 'All stakes' }) });
const stakeOptions = await stakeSelect.locator('option').allTextContents();
if (!stakeOptions.includes('1/2') || !stakeOptions.includes('1/2 USD')) fail('stake options ' + stakeOptions);
await stakeSelect.selectOption('1/2 USD');
await page.waitForTimeout(200);
const onlyUsd = await stakeCard.locator('tbody tr td:first-child').allTextContents();
if (onlyUsd.join() !== '1/2 USD') fail('stake filter rows ' + onlyUsd);
log('stakes filter separates currencies:', stakeOptions.slice(1).join(' | '));
await page.getByRole('button', { name: 'Reset' }).click();

await page.getByRole('button', { name: 'MTT', exact: true }).click();
await expectText('ROI by buy-in');
await shot('07-stats-mtt');
await page.locator('.filters select').nth(1).selectOption({ label: 'Olympic Park' });
await page.getByRole('button', { name: 'Venues', exact: true }).click();
if ((await page.locator('.card', { hasText: 'By venue' }).locator('tbody tr').count()) !== 1) fail('venue filter');
await page.getByRole('button', { name: 'Reset' }).click();
log('stats tabs and venue filter');

// ---------------------------------------------------------------- edit uses custom games
const firstSession = await rawDb(async (db) => new Promise((res) => (db.transaction('sessions').objectStore('sessions').getAllKeys().onsuccess = (e) => res(e.target.result[0]))));
await page.goto(URL + `#/session/${firstSession}`);
await expectText('Edit session');
const games = await page.locator('datalist#games option').evaluateAll((os) => os.map((o) => o.value));
if (!games.includes('Big O')) fail('custom game missing from edit: ' + games);
log('edit form lists custom games:', games.join(', '));

// ---------------------------------------------------------------- backup round-trip
await page.goto(URL + '#/settings');
await page.waitForFunction(() => document.querySelectorAll('.kv .v')[1]?.textContent !== '0');
const dl = page.waitForEvent('download');
await page.getByRole('button', { name: 'Save backup (JSON)' }).click();
const backupPath = `${OUT}/backup.json`;
await (await dl).saveAs(backupPath);
const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
await rawDb(async (db) => {
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').clear();
  await new Promise((res) => (tx.oncomplete = res));
});
await page.reload();
await expectText('Sessions on this device');
page.once('dialog', (d) => d.accept());
await page.locator('input[type=file]').setInputFiles(backupPath);
await expectText('Restored');
const restored = Number(await page.locator('.kv').nth(1).locator('.v').textContent());
if (restored !== backup.sessions.length) fail(`restored ${restored} of ${backup.sessions.length}`);
log('backup → wipe → restore', restored, 'sessions');

// A damaged backup is refused and nothing is deleted.
const badPath = `${OUT}/bad-backup.json`;
fs.writeFileSync(badPath, JSON.stringify({ app: 'felt', version: 1, sessions: [{ kind: 'cash' }] }));
await page.locator('input[type=file]').setInputFiles(badPath);
await expectText('has no start time');
if (Number(await page.locator('.kv').nth(1).locator('.v').textContent()) !== restored) fail('bad backup changed data');
log('damaged backup refused, data untouched');

// ---------------------------------------------------------------- error boundary
crashExpected = true;
const brokenId = await rawDb(async (db) => {
  const tx = db.transaction('sessions', 'readwrite');
  const id = await new Promise((res) => (tx.objectStore('sessions').add({ kind: 'cash', status: 'done', startedAt: Date.now(), endedAt: Date.now() + 1, buyIns: null, breaks: [], tags: [], stackChecks: [] }).onsuccess = (e) => res(e.target.result)));
  await new Promise((res) => (tx.oncomplete = res));
  return id;
});
await page.goto(URL);
await expectText('This screen hit an error');
await shot('08-error-boundary');
await page.getByRole('button', { name: 'Open Settings' }).click();
await expectText('Sessions on this device');
await page.getByRole('link', { name: 'History' }).click();
await expectText('This screen hit an error');
await page.getByRole('button', { name: 'Go to home' }).waitFor();
log('a crashing screen shows the recovery card; tabs still work');
await rawDb(async (db, id) => {
  const tx = db.transaction('sessions', 'readwrite');
  tx.objectStore('sessions').delete(id);
  await new Promise((res) => (tx.oncomplete = res));
}, brokenId);
await page.goto(URL);
await expectText('Recent');
crashExpected = false;

// ---------------------------------------------------------------- offline
await page.goto(URL);
await page.waitForFunction(() => !!navigator.serviceWorker?.controller, null, { timeout: 10000 }).catch(() => null);
await page.reload();
await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 10000 });
await ctx.setOffline(true);
await page.reload();
await expectText('Recent');
await ctx.setOffline(false);
log('works offline');

await page.emulateMedia({ colorScheme: 'dark' });
await page.goto(URL + '#/stats');
await page.waitForTimeout(400);
await shot('09-stats-dark');

await browser.close();
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no console errors');
console.log('screenshots in', OUT);
process.exit(errors.length ? 1 : 0);
