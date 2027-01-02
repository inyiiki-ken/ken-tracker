"use client";

import { useState } from 'react';
import { renameMyCard } from '@/lib/google-sheets/sukiPublic';
import { MAX_NICK } from '@/lib/suki';
import SukiCardFace, { type SukiFace } from './SukiCardFace';

/** The card on the customer's own page, with "Change name". */
export default function SukiOwnCard({ shopId, code, ...face }: SukiFace & { shopId: string; code: string }) {
  const [name, setName] = useState(face.name);
  const [val, setVal] = useState<string | null>(null);
  const [say, setSay] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const r = await renameMyCard({ shop: shopId, code, name: val ?? '' }).catch(() => ({ error: 'Not saved. Check your internet and try again.' } as { name?: string; error?: string }));
    setBusy(false);
    if (r.name) { setName(r.name); setVal(null); setSay('Your new name is saved.'); } else setSay(r.error ?? 'Not saved. Try again.');
  };
  return (<>
    <SukiCardFace {...face} name={name} />
    {val === null
      ? <button type="button" className="suki-btn" onClick={() => { setVal(name); setSay(''); }}>Change name on card</button>
      : (
        <form className="suki-form" onSubmit={save}>
          <label htmlFor="own-name">Name on your card</label>
          <input id="own-name" required autoFocus autoComplete="name" maxLength={MAX_NICK} value={val} onChange={e => setVal(e.target.value)} />
          <button type="submit" className="suki-btn" data-main disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          <button type="button" className="suki-btn" disabled={busy} onClick={() => { setVal(null); setSay(''); }}>Cancel</button>
        </form>
      )}
    <p role="status" className="suki-note">{say}</p>
  </>);
}
