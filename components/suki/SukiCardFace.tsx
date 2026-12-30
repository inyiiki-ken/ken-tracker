import { MAX_STAMPS } from '@/lib/suki';
import { qrPath } from '@/lib/qr';

const Crown = () => <svg viewBox="0 0 48 36" aria-hidden="true"><path d="M3 9l9 9L18 6l6-6 6 6 6 12 9-9-5 21H8zM8 32h32v4H8z" /></svg>;
const Gift = () => (
  <span className="suki-gift"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M1 4h6v4H1zm8 0h6v4H9zM2 9h5v6H2zm7 0h5v6H9zM8 4C4 4 4 0 6 1c1 .4 2 3 2 3s1-2.600 2-3c2-1 2 3-2 3z" /></svg></span>
);
function Qr({ link }: { link: string }) {
  const qr = qrPath(link);
  return <svg viewBox={`-2 -2 ${qr.n + 4} ${qr.n + 4}`} role="img" aria-label="QR code of this card"><path fill="#fff" d="M-2-2h99v99h-99z" /><path fill="#151413" d={qr.path} /></svg>;
}

export interface SukiFace {
  name: string;
  count: number;
  /** Stamp numbers with a reward. */
  rewards: number[];
  resellerId?: string;
  /** Grams for one stamp. */
  grams: number;
  shop: string;
  logo?: string | null;
  /** Printed look (white); with `link`, its QR code. */
  print?: boolean;
  link?: string;
}

/** The card as the customer sees it. Used by the app and by the customer's own card page. */
export default function SukiCardFace({ name, count, rewards, resellerId, grams, shop, logo, print, link }: SukiFace) {
  return (
    <div className="suki-card" data-print={print || undefined} data-suki-card>
      <div className="suki-top">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {logo && <img src={logo} alt={shop} />}
        <div className="suki-name">{name}<small>{shop} suki card</small></div>
        <div className="suki-n">{count}<small>of {MAX_STAMPS}</small></div>
      </div>
      <div className="suki-slots">
        {Array.from({ length: MAX_STAMPS }, (_, i) => i + 1).map(n => {
          const reward = n === MAX_STAMPS || rewards.includes(n);
          const on = n <= count;
          return <div key={n} className="suki-slot" data-on={on || undefined} data-reward={reward || undefined}>{on ? <Crown /> : n}{reward && <Gift />}</div>;
        })}
      </div>
      <div className="suki-foot">
        {resellerId
          ? <span>Reseller ID <b>{resellerId}</b></span>
          : <span>1 stamp for every <b>{grams} g</b> of gold.<br />Pick up and walk-in only.</span>}
        {print && link && <Qr link={link} />}
      </div>
    </div>
  );
}
