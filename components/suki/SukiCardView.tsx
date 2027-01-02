"use client";

import { gramsPerStamp, type SukiConfig, type SukiState } from '@/lib/suki';
import { useBrand } from '@/components/BrandThemeLoader';
import { todayLocalISO } from '@/lib/businessConfig';
import SukiCardFace from './SukiCardFace';

/** A customer's card inside the app: digital (dark) or printed (white, with the QR code of its link). */
export default function SukiCardView({ s, cfg, print, link }: { s: SukiState; cfg: SukiConfig; print?: boolean; link?: string }) {
  const { settings, invoiceLogo, headerLogo } = useBrand();
  return (
    <SukiCardFace
      name={s.card?.nick || s.name} count={s.count} rewards={cfg.rewards.map(r => r.n)} resellerId={s.card?.unlock?.id}
      grams={gramsPerStamp(cfg, todayLocalISO())} shop={settings.companyName} logo={invoiceLogo || headerLogo} print={print} link={link}
    />
  );
}
