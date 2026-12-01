import { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/db';
import type { CashSession, Session, TournamentSession } from '../db/schema';
import {
  addAddOn,
  addBounty,
  addBuyIn,
  addReEntry,
  addRebuy,
  addStackCheck,
  endCash,
  endTournament,
  toggleBreak,
  undoAddOn,
  undoBounty,
  undoBuyIn,
  undoReEntry,
  undoRebuy,
} from '../lib/actions';
import { addOnTotal, cashBuyInTotal, hoursPlayed, onBreak, rebuyTotal, tournamentCost } from '../lib/calc';
import { headline, useData } from '../lib/data';
import { clock, money, signed, time, tone } from '../lib/format';
import { go } from '../lib/router';
import { LineChart } from '../components/charts/LineChart';
import { AmountSheet, IntField, MoneyField, Sheet, Top, useNow } from '../components/ui';

type Dialog = null | 'rebuy' | 'stack' | 'cashout' | 'mttRebuy' | 'addon' | 'bounty' | 'bust' | 'cashed';

function useUndo() {
  const [toast, setToast] = useState<{ text: string; undo: () => void } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = (text: string, undo: () => void) => {
    clearTimeout(timer.current);
    setToast({ text, undo });
    timer.current = setTimeout(() => setToast(null), 5000);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  const el = toast && (
    <div className="banner" style={{ position: 'fixed', left: 16, right: 16, bottom: 'calc(env(safe-area-inset-bottom) + 84px)', zIndex: 30, maxWidth: 528, margin: '0 auto' }} role="status">
      <span className="grow">{toast.text}</span>
      <button
        className="btn"
        onClick={() => {
          toast.undo();
          setToast(null);
        }}
      >
        Undo
      </button>
    </div>
  );
  return { show, el };
}

export function Live({ id }: { id: number }) {
  const s = useLiveQuery(() => db.sessions.get(id), [id]);
  const { venueById } = useData();
  const [dialog, setDialog] = useState<Dialog>(null);
  const undo = useUndo();

  useEffect(() => {
    if (s?.status === 'done') go(`/done/${id}`, true);
  }, [s?.status, id]);

  if (!s || s.status === 'done') return null;
  const paused = onBreak(s);
  const venue = s.venueId ? venueById.get(s.venueId)?.name : undefined;
  const lastStack = s.stackChecks[s.stackChecks.length - 1]?.amount;
  const close = () => setDialog(null);

  return (
    <>
      <Top title="Live" backTo="/" right={<a className="btn ghost" style={{ minHeight: 40, padding: 0 }} href={`#/session/${id}`}>Edit</a>} />
      <div className="live-head">
        <div className={`live-pill${paused ? ' paused' : ''}`}>{paused ? 'ON BREAK' : 'LIVE'}</div>
        <LiveClock s={s} />
        <div className="what">
          {headline(s)}
          {venue ? ` · ${venue}` : ''} · since {time(s.startedAt)}
        </div>
      </div>

      {s.kind === 'cash' ? (
        <CashPanel s={s} lastStack={lastStack} setDialog={setDialog} onRebuy={() => {
          const amt = s.buyIns[s.buyIns.length - 1].amount;
          addBuyIn(id, amt);
          undo.show(`Rebuy ${money(amt, s.currency)} added`, () => undoBuyIn(id));
        }} />
      ) : (
        <TournamentPanel s={s} lastStack={lastStack} setDialog={setDialog} onReEntry={() => {
          addReEntry(id);
          undo.show(`Re-entry added (${money(s.buyIn + s.fee, s.currency)})`, () => undoReEntry(id));
        }} />
      )}

      <button className="btn block" style={{ marginBottom: 12 }} onClick={() => toggleBreak(id)}>
        {paused ? '▶ Resume play' : '⏸ Take a break'}
      </button>

      {s.stackChecks.length > 0 && (
        <div className="card">
          <h2>Stack</h2>
          <LineChart
            label="Stack over the session"
            height={140}
            series={[{ name: 'Stack', color: 'var(--series-1)', points: [
              ...(s.kind === 'cash' ? [{ t: s.startedAt, v: s.buyIns[0].amount }] : s.startingStack ? [{ t: s.startedAt, v: s.startingStack }] : []),
              ...s.stackChecks.map((c) => ({ t: c.at, v: c.amount })),
            ] }]}
            format={(v) => (s.kind === 'cash' ? money(v, s.currency) : v.toLocaleString('fi-FI'))}
          />
        </div>
      )}

      <NotesCard s={s} />

      {undo.el}

      {dialog === 'rebuy' && s.kind === 'cash' && (
        <AmountSheet title="Rebuy / top-up" label="Amount" currency={s.currency} confirm="Add" quick={s.buyIns.map((b) => b.amount)} onClose={close} onSubmit={(v) => { addBuyIn(id, v); close(); }} />
      )}
      {dialog === 'stack' && (
        <AmountSheet title="Stack check" label={s.kind === 'cash' ? 'Current stack' : 'Chips'} currency={s.kind === 'cash' ? s.currency : 'EUR'} confirm="Save" initial={lastStack} onClose={close} onSubmit={(v) => { addStackCheck(id, v); close(); }} />
      )}
      {dialog === 'cashout' && s.kind === 'cash' && <CashOutSheet s={s} lastStack={lastStack} onClose={close} />}
      {dialog === 'mttRebuy' && s.kind === 'tournament' && (
        <AmountSheet
          title="Rebuy"
          label="Rebuy cost (no fee)"
          currency={s.currency}
          confirm="Add rebuy"
          initial={s.rebuys?.length ? s.rebuys[s.rebuys.length - 1].amount : s.buyIn}
          quick={[...(s.rebuys ?? []).map((r) => r.amount), s.buyIn]}
          onClose={close}
          onSubmit={(v) => {
            addRebuy(id, v);
            undo.show(`Rebuy ${money(v, s.currency)} added`, () => undoRebuy(id));
            close();
          }}
        />
      )}
      {dialog === 'addon' && s.kind === 'tournament' && (
        <AmountSheet
          title="Add-on"
          label="Add-on cost"
          currency={s.currency}
          confirm="Add add-on"
          initial={s.addOns.length ? s.addOns[s.addOns.length - 1].amount : undefined}
          quick={[...s.addOns.map((a) => a.amount), s.buyIn, s.buyIn + s.fee]}
          onClose={close}
          onSubmit={(v) => {
            addAddOn(id, v);
            undo.show(`Add-on ${money(v, s.currency)} added`, () => undoAddOn(id));
            close();
          }}
        />
      )}
      {dialog === 'bounty' && s.kind === 'tournament' && (
        <AmountSheet
          title="Bounty won"
          label="Bounty amount"
          currency={s.currency}
          confirm="Add"
          onClose={close}
          onSubmit={(v) => {
            addBounty(id, v);
            undo.show(`Bounty ${money(v, s.currency)} added`, () => undoBounty(id, v));
            close();
          }}
        />
      )}
      {(dialog === 'bust' || dialog === 'cashed') && s.kind === 'tournament' && (
        <FinishSheet s={s} cashed={dialog === 'cashed'} onClose={close} />
      )}
    </>
  );
}

/** Only the clock re-renders every second; the rest of the screen stays still. */
function LiveClock({ s }: { s: Session }) {
  const now = useNow(1000);
  return <div className="clock">{clock(hoursPlayed(s, now))}</div>;
}

function CashPanel({ s, lastStack, setDialog, onRebuy }: { s: CashSession; lastStack?: number; setDialog: (d: Dialog) => void; onRebuy: () => void }) {
  const inFor = cashBuyInTotal(s);
  const lastBuy = s.buyIns[s.buyIns.length - 1].amount;
  return (
    <>
      <div className="live-numbers">
        <div>
          <div className="label">In for</div>
          <div className="value">{money(inFor, s.currency)}</div>
        </div>
        <div>
          <div className="label">Last stack</div>
          <div className="value">{lastStack !== undefined ? money(lastStack, s.currency) : '–'}</div>
        </div>
        <div>
          <div className="label">Up / down</div>
          <div className={`value ${tone(lastStack !== undefined ? lastStack - inFor : undefined)}`}>
            {lastStack !== undefined ? signed(lastStack - inFor, false, s.currency) : '–'}
          </div>
        </div>
      </div>
      <div className="grid2" style={{ marginBottom: 10 }}>
        <button className="btn huge" onClick={onRebuy}>
          + Rebuy<small>{money(lastBuy, s.currency)}</small>
        </button>
        <button className="btn huge" onClick={() => setDialog('stack')}>
          Stack<small>check</small>
        </button>
      </div>
      <div className="grid2" style={{ marginBottom: 10 }}>
        <button className="btn" onClick={() => setDialog('rebuy')}>
          Other amount
        </button>
        <button className="btn primary" onClick={() => setDialog('cashout')}>
          Cash out
        </button>
      </div>
    </>
  );
}

function TournamentPanel({ s, lastStack, setDialog, onReEntry }: { s: TournamentSession; lastStack?: number; setDialog: (d: Dialog) => void; onReEntry: () => void }) {
  const rebuys = s.rebuys?.length ?? 0;
  return (
    <>
      <div className="live-numbers">
        <div>
          <div className="label">Cost</div>
          <div className="value">{money(tournamentCost(s), s.currency)}</div>
        </div>
        <div>
          <div className="label">Entries</div>
          <div className="value">{s.entries}</div>
        </div>
        <div>
          <div className="label">{lastStack !== undefined ? 'Stack' : 'Bounties'}</div>
          <div className="value">{lastStack !== undefined ? lastStack.toLocaleString('fi-FI') : money(s.bountiesWon, s.currency)}</div>
        </div>
      </div>
      <div className="grid2" style={{ marginBottom: 10 }}>
        <button className="btn huge" onClick={() => setDialog('stack')}>
          Stack<small>chips</small>
        </button>
        <button className="btn huge" onClick={onReEntry}>
          Re-entry<small>{money(s.buyIn + s.fee, s.currency)} incl. fee</small>
        </button>
        <button className="btn huge" onClick={() => setDialog('mttRebuy')}>
          Rebuy<small>{rebuys ? `${rebuys} so far · ${money(rebuyTotal(s), s.currency)}` : 'enter cost, no fee'}</small>
        </button>
        <button className="btn huge" onClick={() => setDialog('addon')}>
          Add-on<small>{s.addOns.length ? `${s.addOns.length} so far · ${money(addOnTotal(s), s.currency)}` : 'enter cost'}</small>
        </button>
      </div>
      <div className="grid3" style={{ marginBottom: 10 }}>
        <button className="btn" onClick={() => setDialog('bounty')}>
          Bounty +
        </button>
        <button className="btn danger" onClick={() => setDialog('bust')}>
          Busted
        </button>
        <button className="btn primary" onClick={() => setDialog('cashed')}>
          Cashed
        </button>
      </div>
    </>
  );
}

const EXPENSES_HINT = 'Travel, food, hotel. Kept out of the poker result.';

function CashOutSheet({ s, lastStack, onClose }: { s: CashSession; lastStack?: number; onClose: () => void }) {
  const [cashOut, setCashOut] = useState<number | undefined>(lastStack);
  const [expenses, setExpenses] = useState<number | undefined>(s.expenses || undefined);
  const ok = cashOut !== undefined && cashOut >= 0;
  return (
    <Sheet title="Cash out" onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok) return;
          await endCash(s.id!, cashOut!, expenses ?? 0);
          go(`/done/${s.id}`, true);
        }}
      >
        <MoneyField label="Cashing out with" value={cashOut} onChange={setCashOut} currency={s.currency} autoFocus />
        <div className="keypad-quick">
          {[...new Set([0, ...(lastStack ? [lastStack] : []), cashBuyInTotal(s)])].map((q) => (
            <button type="button" key={q} onClick={() => setCashOut(q)}>
              {money(q, s.currency)}
            </button>
          ))}
        </div>
        <MoneyField label="Expenses (optional)" value={expenses} onChange={setExpenses} currency={s.currency} hint={EXPENSES_HINT} placeholder="0" />
        <div className="row">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ok}>
            End session
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function FinishSheet({ s, cashed, onClose }: { s: TournamentSession; cashed: boolean; onClose: () => void }) {
  const [expenses, setExpenses] = useState<number | undefined>(s.expenses || undefined);
  const [finish, setFinish] = useState<number>();
  const [field, setField] = useState<number | undefined>(s.fieldSize);
  const [prize, setPrize] = useState<number | undefined>(cashed ? undefined : 0);
  const ok = (!cashed || (prize ?? 0) > 0) && (!finish || !field || finish <= field);
  return (
    <Sheet title={cashed ? 'In the money 🎉' : 'Busted'} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!ok) return;
          await endTournament(s.id!, { prize: prize ?? 0, finish, fieldSize: field, expenses: expenses ?? 0 });
          go(`/done/${s.id}`, true);
        }}
      >
        {cashed && <MoneyField label="Prize" value={prize} onChange={setPrize} currency={s.currency} autoFocus />}
        <div className="grid2">
          <IntField label="Finished" value={finish} onChange={setFinish} autoFocus={!cashed} />
          <IntField label="Of (entries)" value={field} onChange={setField} />
        </div>
        <p className="hint" style={{ marginTop: -6 }}>Finish and field size drive your finish-percentile stats. Leave blank if unknown.</p>
        <MoneyField label="Expenses (optional)" value={expenses} onChange={setExpenses} currency={s.currency} hint={EXPENSES_HINT} placeholder="0" />
        <div className="row">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={!ok}>
            End tournament
          </button>
        </div>
      </form>
    </Sheet>
  );
}

/**
 * Saves half a second after typing stops, and immediately when the field loses focus,
 * the app goes to the background, or the screen closes, so a note survives the app being swiped away.
 */
function NotesCard({ s }: { s: Session }) {
  const [text, setText] = useState(s.notes);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const id = s.id!;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    if (pending.current === null) return;
    db.sessions.update(id, { notes: pending.current });
    pending.current = null;
  }, [id]);

  useEffect(() => {
    const onHidden = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [flush]);

  return (
    <div className="card">
      <label className="field" style={{ marginBottom: 0 }}>
        <span>Notes</span>
        <textarea
          value={text}
          placeholder="Table dynamics, players, hands to review…"
          onChange={(e) => {
            setText(e.target.value);
            pending.current = e.target.value;
            clearTimeout(timer.current);
            timer.current = setTimeout(flush, 500);
          }}
          onBlur={flush}
        />
      </label>
    </div>
  );
}
