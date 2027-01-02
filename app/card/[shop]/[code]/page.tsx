import type { Metadata, Viewport } from "next";
import SukiOwnCard from "@/components/suki/SukiOwnCard";
import { DEFAULT_BRAND_SETTINGS, type BrandSettings } from "@/lib/brandSettings";
import { readPublicCard } from "@/lib/google-sheets/sukiStore";
import { gramsPerStamp, MAX_STAMPS, restartedOn, stampsText } from "@/lib/suki";

/**
 * A customer's own suki card, opened from their private link or the QR code on
 * the printed card. No sign in: whoever has the link sees the name, the stamps
 * and the rewards, and nothing else about the customer. Never the reseller
 * price: customers ask the shop for it. The only thing they can do
 * here is ask for another name on the card, which the shop approves.
 */
export const dynamic = "force-dynamic";
export const viewport: Viewport = { themeColor: "#0b0a09", width: "device-width", initialScale: 1, maximumScale: 5 };
export const metadata: Metadata = {
  title: "Your suki card", description: "Your stamps and rewards.",
  // Private page: keep it out of search, and don't offer to install the staff app.
  robots: { index: false, follow: false }, referrer: "no-referrer", manifest: null, appleWebApp: null,
};

function Note({ title, text }: { title: string; text: string }) {
  return <main className="suki-page"><h1>{title}</h1><p>{text}</p></main>;
}

export default async function CardPage({ params }: { params: { shop: string; code: string } }) {
  let found;
  try { found = await readPublicCard(decodeURIComponent(params.shop), params.code); }
  catch (err) {
    console.error("Suki card page:", err);
    return <Note title="Please try again" text="Your card could not be loaded just now. Wait a minute, then open the link again." />;
  }
  if (!found) return <Note title="Card not found" text="This card link does not work. Ask the shop to send you a new one." />;

  const { card, cfg, logo } = found;
  let brand: BrandSettings = DEFAULT_BRAND_SETTINGS;
  try { brand = { ...brand, ...JSON.parse(found.brand || "{}") }; } catch { /* defaults */ }
  const count = card.unlock ? MAX_STAMPS : card.stored ?? 0;
  const since = restartedOn(card);
  const rewards = [...cfg.rewards].sort((a, b) => a.n - b.n).map((r) => {
    const given = card.given.find((g) => g.n === r.n && (!since || g.day > since));
    return { n: r.n, text: given?.text || r.text || "Reward", state: given ? "Received" : r.n <= count ? "Ready, ask at the shop" : `${stampsText(r.n - count)} to go` };
  });
  const today = new Date(Date.now() + 4 * 3600_000).toISOString().slice(0, 10);
  return (
    <main className="suki-page">
      <SukiOwnCard shopId={decodeURIComponent(params.shop)} code={params.code} asked={card.ask?.name} declined={card.askNo} name={card.nick || card.name} count={count} rewards={cfg.rewards.map((r) => r.n)} resellerId={card.unlock?.id} grams={gramsPerStamp(cfg, today)} shop={brand.companyName} logo={logo} />
      {!card.unlock && count >= MAX_STAMPS && <p className="suki-say">Your card is full. We will message you when your reseller rate is on.</p>}
      {card.unlock && <p className="suki-say">Your reseller rate is on for new gold orders. Message us to ask for the rate, and show your reseller ID at the shop.</p>}
      <h2>Your rewards</h2>
      <ul>
        {rewards.map((r) => <li key={r.n}><span><b>{stampsText(r.n)}</b>{r.text}</span><i data-ok={r.n <= count || undefined}>{r.state}</i></li>)}
        <li><span><b>{MAX_STAMPS} stamps</b>Reseller rate</span><i data-ok={count >= MAX_STAMPS || undefined}>{card.unlock ? "On" : count >= MAX_STAMPS ? "Card is full" : `${stampsText(MAX_STAMPS - count)} to go`}</i></li>
      </ul>
      <footer>{[brand.companyName, brand.invoiceAddress || brand.location, brand.invoiceContact].filter(Boolean).map((x) => <span key={x}>{x}</span>)}</footer>
    </main>
  );
}
