"use client";

import { useState } from 'react';
import { askCardName } from '@/lib/google-sheets/sukiPublic';
import { MAX_NICK } from '@/lib/suki';
import SukiCardFace, { type SukiFace } from './SukiCardFace';

/** The card on the customer's own page. A new name waits here until the shop approves it. */
export default function SukiOwnCard({ shopId, code, asked, declined, ...face }: SukiFace & { shopId: string; code: string; asked?: string; declined?: string }) {
  const [waiting, setWaiting] = useState(asked ?? '');
  const [val, setVal] = useState<string | null>(null);
  const [say, setSay] = useState(declined ? `The shop did not approve the name "${declined}". You can ask for another one.` : '');
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await askCardName({ shop: shopId, code, name: val ?? '' }).catch(() => ({ error: 'Not sent. Check your internet and try again.' } as { waiting?: string; error?: string }));
    setBusy(false);
    if (r.waiting === undefined) { setSay(r.error ?? 'Not sent. Try again.'); return; }
    setWaiting(r.waiting);
    setVal(null);
    setSay(r.waiting ? '' : 'This is the name on your card now.');
  };
  return (<>
    <SukiCardFace {...face} />
    {waiting && val === null && <p role="status" className="suki-wait">New name: <b>{waiting}</b><br />Waiting for the shop to approve it. Your card keeps the old name until then.</p>}
    {val === null
      ? <button type="button" className="suki-btn" onClick={() => { setVal(waiting || face.name); setSay(''); }}>{waiting ? 'Change the new name' : 'Change name on card'}</button>
      : (
        <form className="suki-form" onSubmit={save}>
          <label htmlFor="own-name">New name on your card</label>
          <input id="own-name" required autoFocus autoComplete="name" maxLength={MAX_NICK} value={val} onChange={e => setVal(e.target.value)} />
          <button type="submit" className="suki-btn" data-main disabled={busy}>{busy ? 'Sending…' : 'Send to the shop'}</button>
          <button type="button" className="suki-btn" disabled={busy} onClick={() => { setVal(null); setSay(''); }}>Cancel</button>
        </form>
      )}
    <p role="status" className="suki-note">{say}</p>
  </>);
}
