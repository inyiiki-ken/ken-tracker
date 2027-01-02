"use client";

import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { MessageCircle, Copy, FileText, Printer, Gift, Link2, LockOpen, Pencil, Plus } from 'lucide-react';
import type { DatabaseRowType } from '@/types';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import InvoiceModal from '@/components/InvoiceModal';
import { useBrand } from '@/components/BrandThemeLoader';
import { formatDate } from '@/lib/formatters';
import { customerKey } from '@/lib/customerId';
import { fillMessage, firstName, MAX_STAMPS, MSG_LABEL, moreText, rewardsReady, stampsText, waNumber, type MsgKey, type SukiState } from '@/lib/suki';
import SukiCardView from './SukiCardView';
import { NameAskButtons } from './SukiNameAsk';
import SukiWalkIn from './SukiWalkIn';
import type { SukiCtx } from './SukiProvider';

export type SukiWin =
  | { t: 'card'; key: string }
  | { t: 'make'; key: string; k: MsgKey; gained: number; rows?: DatabaseRowType[]; edit?: boolean }
  | { t: 'msg'; key: string; k: MsgKey; gained?: number; rows?: DatabaseRowType[]; vars?: Record<string, string | number> }
  | { t: 'inv'; rows: DatabaseRowType[]; back?: SukiWin }
  /** `key`: a customer who adds more. */
  | { t: 'walk'; key?: string }
  | { t: 'new' };

function Shell({ title, onClose, wide, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className={`${wide ? 'max-w-4xl' : 'max-w-lg'} w-[calc(100vw-1.5rem)] rounded-lg bg-card border-border max-h-[92dvh] p-4 sm:p-6`} aria-describedby={undefined}>
        <DialogHeader><DialogTitle className="font-cinzel text-primary text-left pr-6">{title}</DialogTitle></DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}

export default function SukiDialogs({ ctx, win }: { ctx: SukiCtx; win: SukiWin }) {
  const close = () => ctx.open(null);
  if (win.t === 'walk') return <SukiWalkIn key={win.key ?? ''} ctx={ctx} who={win.key ? ctx.states.get(win.key) : undefined} onClose={close} />;
  if (win.t === 'new') return <Make ctx={ctx} win={{ t: 'make', key: '', k: 'card', gained: 0 }} onClose={close} />;
  if (win.t === 'inv') {
    const ids = new Set(win.rows.map(r => r.id));
    const who = customerKey(win.rows[0]?.minerName ?? '');
    const all = ctx.records.filter(r => ids.has(r.id) || customerKey(r.minerName ?? '') === who);
    return <InvoiceModal records={all} accountRecords={ctx.records} initialBox="delivered" onClose={() => (win.back ? ctx.open(win.back) : close())} />;
  }
  const s = ctx.states.get(win.key);
  if (!s) return null;
  if (win.t === 'make') return <Make key={win.key} ctx={ctx} s={s} win={win} onClose={close} />;
  if (win.t === 'msg') return <Message key={`${win.key}${win.k}`} ctx={ctx} s={s} win={win} onClose={close} />;
  return <CardWindow ctx={ctx} s={s} onClose={close} />;
}

/** Without `s`: a card for a name typed here, new or already in the orders. */
function Make({ ctx, s, win, onClose }: { ctx: SukiCtx; s?: SukiState; win: Extract<SukiWin, { t: 'make' }>; onClose: () => void }) {
  const [name, setName] = useState(s?.name ?? '');
  const [phone, setPhone] = useState(s?.phone ?? '');
  const [ok, setOk] = useState(s?.card?.waOk === true);
  const [busy, setBusy] = useState(false);
  const found = s ?? ctx.byName(name);
  const back = () => (win.edit && s ? ctx.open({ t: 'card', key: s.key }) : onClose());
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!waNumber(phone)) { toast.error('Type the mobile number with 05X or the country code.'); return; }
    if (!s && found?.reseller) { toast.error(`${found.name} is a reseller. Resellers get no suki card.`); return; }
    if (!s && found?.card?.createdAt) { toast.message(`${found.name} already has a card.`); ctx.open({ t: 'card', key: found.key }); return; }
    const who = found ?? { key: customerKey(name), name: name.trim() };
    setBusy(true);
    const card = await ctx.change(who, { op: 'create', name, phone, waOk: ok });
    setBusy(false);
    if (card && win.edit) back();
    else if (card) ctx.open({ t: 'msg', key: who.key, k: win.k, gained: win.gained, rows: win.rows });
  };
  return (
    <Shell title={win.edit ? 'Change name or number' : 'Create suki card'} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {!win.edit && (found
          ? <p className="text-sm">{found.name} has <b className="text-primary">{stampsText(found.count)}</b>. Ask for the name and mobile number.</p>
          : <p className="text-sm">The card starts with 0 stamps. Ask for the name and mobile number.</p>)}
        <div><Label htmlFor="sk-name">Name</Label><Input id="sk-name" required autoComplete="off" list={s ? undefined : 'sk-names'} value={name} onChange={e => { setName(e.target.value); const m = s ? undefined : ctx.byName(e.target.value); if (m?.phone && !phone) setPhone(m.phone); }} className="mt-1 h-10 bg-background" />{!s && <datalist id="sk-names">{[...ctx.states.values()].map(x => <option key={x.key} value={x.name} />)}</datalist>}</div>
        <div><Label htmlFor="sk-tel">Mobile number</Label><Input id="sk-tel" type="tel" required autoComplete="off" placeholder="05X XXX XXXX" value={phone} onChange={e => setPhone(e.target.value)} className="mt-1 h-10 bg-background" /></div>
        <label className="flex items-center gap-2 text-sm min-h-9"><Checkbox checked={ok} onCheckedChange={v => setOk(v === true)} /> Customer said OK to WhatsApp messages</label>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>{win.edit ? 'Save' : 'Create card'}</Button>
          {win.rows && <Button type="button" variant="outline" onClick={() => ctx.open({ t: 'inv', rows: win.rows!, back: win })}><FileText /> Invoice</Button>}
          <Button type="button" variant="outline" onClick={back}>{win.edit ? 'Cancel' : 'Later'}</Button>
        </div>
      </form>
    </Shell>
  );
}

function Message({ ctx, s, win, onClose }: { ctx: SukiCtx; s: SukiState; win: Extract<SukiWin, { t: 'msg' }>; onClose: () => void }) {
  const { settings } = useBrand();
  const [text, setText] = useState(() => fillMessage(ctx.cfg.messages[win.k], {
    name: firstName(s.name), shop: settings.companyName, count: s.count, link: ctx.linkOf(s), id: s.card?.unlock?.id ?? '',
    gained: win.gained ? stampsText(win.gained) : 'a new stamp', reward: rewardsReady(s, ctx.cfg).map(r => r.text || `reward at ${r.n} stamps`).join(', '), ...win.vars,
  }));
  const num = waNumber(s.phone);
  const more = moreText(s, ctx.cfg, ctx.today);
  const sent = () => { if (win.k !== 'hint' || s.card?.createdAt) void ctx.change(s, { op: 'log', k: win.k, c: s.count }); };
  return (
    <Shell title={MSG_LABEL[win.k]} onClose={onClose}>
      {win.k !== 'hint' && <SukiCardView s={s} cfg={ctx.cfg} />}
      {win.k === 'full' && <p className="text-sm text-warning">The card is full. {ctx.can.admin ? 'Open the card and tap Unlock to turn on the reseller rate.' : 'Tell the admin, so they can turn on the reseller rate.'}</p>}
      {win.rows && win.k !== 'hint' && more && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-sm">
          <p className="flex-1 basis-48">{more}</p>
          <Button size="sm" variant="outline" onClick={() => ctx.open({ t: 'walk', key: s.key })}><Plus /> Add more</Button>
        </div>
      )}
      <div>
        <Label htmlFor="sk-msg">Message to {s.name}. You can change it.</Label>
        <Textarea id="sk-msg" value={text} onChange={e => setText(e.target.value)} className="mt-1 min-h-32 text-sm bg-background" />
        <p className="text-xs text-muted-foreground mt-1">{num ? `WhatsApp opens the chat with +${num}. Tap send there.` : 'No number yet. WhatsApp asks who to send it to.'}</p>
        {s.card?.createdAt && !s.card.waOk && <p className="text-xs text-warning mt-1">{s.name} has not said OK to WhatsApp messages yet. Ask first.</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button asChild className="bg-emerald-600 text-white hover:bg-emerald-700">
          <a href={`https://wa.me/${num}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" onClick={sent}><MessageCircle /> Send on WhatsApp</a>
        </Button>
        <Button variant="outline" onClick={() => navigator.clipboard.writeText(text).then(() => toast.success('Text copied'), () => toast.error('Could not copy'))}><Copy /> Copy text</Button>
        {win.k === 'full' && ctx.can.admin && <Button variant="outline" onClick={() => ctx.open({ t: 'card', key: s.key })}>Open card</Button>}
        {win.rows && win.k !== 'hint' && <Button variant="outline" onClick={() => ctx.open({ t: 'inv', rows: win.rows!, back: win })}><FileText /> Invoice</Button>}
        <Button variant="ghost" onClick={onClose}>Done</Button>
      </div>
    </Shell>
  );
}

function printCard() {
  const card = document.querySelector('[data-suki-card][data-print]');
  if (!card) return;
  let css = '';
  for (const sheet of Array.from(document.styleSheets)) {
    try { for (const rule of Array.from(sheet.cssRules)) if (rule.cssText.includes('.suki-')) css += rule.cssText; } catch { /* fonts from another site */ }
  }
  const w = window.open('', '_blank');
  if (!w) { toast.error('The print window was blocked. Allow pop-ups and try again.'); return; }
  w.document.write(`<!DOCTYPE html><html><head><title>Suki card</title><style>@page{margin:12mm}:root{--font-cinzel:Cinzel,Georgia;--font-lato:Lato,Arial}*{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}body{margin:0;background:#fff}${css}.suki-card{max-width:95mm;margin:0}</style></head><body>${card.outerHTML}</body></html>`);
  w.document.close();
  setTimeout(() => w.print(), 400);
}

function CardWindow({ ctx, s, onClose }: { ctx: SukiCtx; s: SukiState; onClose: () => void }) {
  const [print, setPrint] = useState(false);
  const [ask, setAsk] = useState<'fix' | 'remove' | null>(null);
  const [n, setN] = useState('1');
  const [why, setWhy] = useState('');
  const [busy, setBusy] = useState(false);
  const { cfg, can, today } = ctx;
  const run = async (op: Parameters<SukiCtx['change']>[1], done?: () => void) => {
    setBusy(true);
    const ok = await ctx.change(s, op);
    setBusy(false);
    if (ok) { setAsk(null); setWhy(''); done?.(); }
  };
  if (s.reseller) return <Shell title={s.name} onClose={onClose}><p className="text-sm">This customer is a reseller, so there is no suki card and no stamps.</p></Shell>;
  const since = s.card?.removed.at(-1)?.day ?? '';
  const given = (s.card?.given ?? []).filter(g => !since || g.day > since);
  const quietLog = s.card?.log ?? [];
  const h3 = 'font-cinzel text-sm text-primary mt-4 mb-1';
  const li = 'flex items-center justify-between gap-3 py-2 border-t border-border text-sm';
  return (
    <Shell title={s.name} onClose={onClose} wide>
      <div className="grid gap-6 md:grid-cols-[minmax(0,400px)_minmax(0,1fr)]">
        <div className="space-y-3 min-w-0">
          <SukiCardView s={s} cfg={cfg} print={print} link={ctx.linkOf(s)} />
          <div className="flex flex-wrap gap-2 justify-center">
            <Button variant="outline" size="sm" onClick={() => setPrint(p => !p)}>{print ? 'Show digital card' : 'Show printed card'}</Button>
            {print && <Button size="sm" onClick={printCard}><Printer /> Print</Button>}
            {can.staff && (s.card?.createdAt
              ? <Button size="sm" className="bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => ctx.open({ t: 'msg', key: s.key, k: s.card?.unlock ? 'unlock' : quietLog.length ? (s.count >= MAX_STAMPS ? 'full' : rewardsReady(s, cfg).length ? 'reward' : 'stamp') : 'card' })}><MessageCircle /> Send on WhatsApp</Button>
              : <Button size="sm" onClick={() => ctx.open({ t: 'make', key: s.key, k: 'card', gained: s.count })}>Create card</Button>)}
          </div>
          {can.staff && s.card?.createdAt && (
            <div className="flex flex-wrap gap-2 justify-center">
              <Button variant="ghost" size="sm" onClick={() => ctx.open({ t: 'walk', key: s.key })}><Plus /> {s.gramsByDay[today] ? 'Add more' : 'New walk-in'}</Button>
              <Button variant="ghost" size="sm" onClick={() => ctx.open({ t: 'make', key: s.key, k: 'card', gained: 0, edit: true })}><Pencil /> Name or number</Button>
              {ctx.linkOf(s) && <Button variant="ghost" size="sm" onClick={() => navigator.clipboard.writeText(ctx.linkOf(s)).then(() => toast.success('Card link copied'), () => toast.error('Could not copy'))}><Link2 /> Copy card link</Button>}
            </div>
          )}
          {can.staff && s.card?.ask && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary/10 px-3 py-2 text-sm">
              <p className="flex-1 basis-40">The customer wants a new name on the card: <b>{s.card.ask.name}</b>{!can.admin && ' (waiting for an admin)'}</p>
              <NameAskButtons key={s.card.ask.name} ctx={ctx} s={s} />
            </div>
          )}
          {can.staff && s.card?.nick && (
            <p className="text-xs text-muted-foreground text-center">The card says <b className="text-foreground">{s.card.nick}</b>, the name the customer asked for. Orders still say {s.name}. <button type="button" disabled={busy} className="text-primary underline" onClick={() => run({ op: 'ownName' })}>Put {s.name} back</button></p>
          )}
          {print && <p className="text-xs text-muted-foreground text-center">{ctx.linkOf(s) ? 'The QR code opens this customer’s own card, always with the newest count.' : 'Create the card first to get its QR code.'}</p>}
        </div>
        <div className="min-w-0">
          <h3 className={`${h3} mt-0`}>Rewards</h3>
          <ul>
            {[...cfg.rewards].sort((a, b) => a.n - b.n).map(m => {
              const g = given.find(x => x.n === m.n);
              return (
                <li key={m.n} className={li}>
                  <span>{m.n} stamps: {g?.text || m.text || 'Reward not set'}</span>
                  {g ? <span className="text-success text-xs shrink-0">Given {formatDate(g.day)}</span>
                    : m.n <= s.count ? (can.staff ? <Button size="sm" variant="outline" disabled={busy} onClick={() => run({ op: 'give', n: m.n, text: m.text })}><Gift /> Give reward</Button> : <span className="text-primary text-xs">Ready</span>)
                      : <span className="text-muted-foreground text-xs shrink-0">{m.n - s.count} to go</span>}
                </li>
              );
            })}
            <li className={li}>
              <span>10 stamps: Reseller rate</span>
              {s.card?.unlock ? <span className="text-success text-xs">On, {s.card.unlock.id}</span>
                : s.count >= MAX_STAMPS ? (can.admin ? <Button size="sm" disabled={busy} onClick={() => run({ op: 'unlock', prefix: cfg.idPrefix }, () => ctx.open({ t: 'msg', key: s.key, k: 'unlock' }))}><LockOpen /> Unlock</Button> : <span className="text-primary text-xs">Waiting for Admin</span>)
                  : <span className="text-muted-foreground text-xs">{MAX_STAMPS - s.count} to go</span>}
            </li>
          </ul>
          {s.card?.unlock && can.staff && (<>
            <h3 className={h3}>Reseller rate now, per gram</h3>
            <p className="text-sm">{ctx.goldToday ? ctx.rateLine : 'Waiting for today’s gold rate.'}</p>
            <p className="text-xs text-muted-foreground">Only staff see this, never the customer. Newest gold rate + making charge. For all new gold orders since {formatDate(s.card.unlock.day)}.</p>
          </>)}
          {can.staff && (<>
            <h3 className={h3}>Stamp history</h3>
            <ul>
              {[...s.lines].reverse().map((l, i) => <li key={i} className={li}><span>{formatDate(l.day)}<span className="block text-xs text-muted-foreground">{l.what}</span></span><b className="text-primary">{l.n > 0 ? '+' : ''}{l.n}</b></li>)}
              {!s.lines.length && <li className={`${li} text-muted-foreground`}>No stamps yet</li>}
              {(s.card?.removed ?? []).map((x, i) => <li key={`r${i}`} className={li}><span>{formatDate(x.day)}<span className="block text-xs text-muted-foreground">Reseller rate {x.id} removed by {x.by}: {x.why}</span></span></li>)}
            </ul>
            {quietLog.length > 0 && (<>
              <h3 className={h3}>Messages</h3>
              <ul>{[...quietLog].reverse().slice(0, 8).map((l, i) => <li key={i} className={li}><span>{MSG_LABEL[l.k]}</span><span className="text-xs text-muted-foreground">Opened in WhatsApp, {formatDate(l.at)}</span></li>)}</ul>
            </>)}
          </>)}
          {can.admin && !ask && (
            <div className="flex flex-wrap gap-2 mt-4">
              {!s.card?.unlock && <Button variant="outline" size="sm" onClick={() => setAsk('fix')}>Fix stamps by hand</Button>}
              {s.card?.unlock && can.superAdmin && <Button variant="outline" size="sm" className="text-destructive border-destructive/40" onClick={() => setAsk('remove')}>Remove the reseller rate</Button>}
            </div>
          )}
          {ask && (
            <form className="mt-4 rounded-lg border border-border bg-background p-3 space-y-3" onSubmit={e => {
              e.preventDefault();
              if (ask === 'remove') void run({ op: 'remove', why });
              else if (!Math.trunc(Number(n))) toast.error('Type how many stamps to add or take off.');
              else void run({ op: 'fix', n: Number(n), why });
            }}>
              {ask === 'fix'
                ? <div><Label htmlFor="sk-n">Stamps to add. Use a minus to take off, like -1.</Label><Input id="sk-n" type="number" step="1" min="-10" max="10" value={n} onChange={e => setN(e.target.value)} className="mt-1 w-28" /></div>
                : <p className="text-sm">New gold orders go back to the normal price, and the card starts again from 0.</p>}
              <div><Label htmlFor="sk-why">Reason</Label><Input id="sk-why" required value={why} onChange={e => setWhy(e.target.value)} className="mt-1" /></div>
              <div className="flex gap-2"><Button size="sm" type="submit" disabled={busy}>{ask === 'fix' ? 'Save' : 'Remove the rate'}</Button><Button size="sm" type="button" variant="ghost" onClick={() => setAsk(null)}>Cancel</Button></div>
            </form>
          )}
        </div>
      </div>
    </Shell>
  );
}
