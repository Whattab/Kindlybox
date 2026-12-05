import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/utils/supabase/server";
import { createServiceClient } from "@/utils/supabase/admin";
import { ArrowRight, RedoDot, Check, Users } from "lucide-react";
import { ShareButtons } from "@/components/ShareButtons";
import { GiftImage } from "@/components/GiftImage";
import { saveGiftToProfile } from "./actions";
import { EmailPicksForm } from "./EmailPicksForm";
import { RefineBar } from "./RefineBar";
import { SwapButton } from "./SwapButton";
import { normalizeSuggestion, SUGGESTION_SELECT } from "@/lib/quiz-email";
import { rankLabel, interestChips, pronounFor } from "@/lib/quiz-labels";
import { vocabLabel } from "@/lib/gift-vocab";
import { DigitalGiftCallout } from "@/components/DigitalGiftCallout";
import { suggestDigitalExtra } from "@/lib/digital-suggest";
import { extrasEnabled } from "@/lib/extras";
import { isAmazonItem, AMAZON_PRICE_PLACEHOLDER } from "@/lib/amazon-display";
import { sameKey } from "@/lib/group-gift";
import { organiserKeysInBrowser } from "@/app/together/viewer";

// Step 7: what a refined page says it's showing, and the "couldn't refine" notices.
const REFINED_LABEL: Record<string, string> = {
  cheaper: "Cheaper picks", unique: "More unique picks",
  experience: "Experiences & gift cards", "last-minute": "Last-minute ideas — no shipping needed",
  swap: "Swapped one gift",
};

export default async function ResultsPage({
  params,
  searchParams,
}: {
  params: { sessionId: string };
  searchParams?: { refine?: string; kind?: string };
}) {
  const supabase = createClient();
  const { data: { user } } = await supabase.auth.getUser();

  // Quiz results are read with the service client, on the server only. The
  // quiz_sessions/gift_suggestions tables are no longer world-readable (they
  // hold captured emails), and results pages must still work for signed-out
  // shoppers — the session id in the URL is an unguessable UUID.
  const db = createServiceClient();

  // Fetch session
  const { data: session } = await db
    .from("quiz_sessions")
    .select("*")
    .eq("id", params.sessionId)
    .single();

  if (!session) {
    return notFound();
  }

  // Fetch suggestions
  const { data: suggestions } = await db
    .from("gift_suggestions")
    .select(SUGGESTION_SELECT)
    .eq("session_id", session.id)
    .order("rank", { ascending: true });

  if (!suggestions || suggestions.length === 0) {
    return notFound();
  }

  // Already organising a group for these picks (this account, or this
  // browser's organiser key)? Reopen it instead of starting a duplicate.
  const browserKeys = organiserKeysInBrowser();
  const { data: sessionGroups } = await db
    .from("group_gifts").select("id, manage_key, organiser_user_id")
    .eq("session_id", session.id).order("created_at", { ascending: false });
  const myGroup = (sessionGroups || []).find((g) =>
    (user && g.organiser_user_id === user.id) || sameKey(g.manage_key, browserKeys[g.id]));

  // Generate share link
  const domain = process.env.NEXT_PUBLIC_APP_URL || "https://kindlybox.com";
  const shareLink = `${domain}/results/${session.id}`;
  const recipientName = session.answers?.recipientName?.trim();

  // Header copy: "FOR SARAH · BIRTHDAY" (or just "BIRTHDAY PICKS" with no name),
  // and a pronoun-aware headline ("picked for her") from the gender answer.
  const occasion: string = vocabLabel(session.answers?.occasion || "");
  const eyebrow = recipientName
    ? `For ${recipientName} · ${occasion}`
    : `${occasion} picks`;
  const pronoun = pronounFor(session.answers?.gender);
  const chips = interestChips(session.answers?.interests);

  return (
    <main className="min-h-screen bg-background">
      <header className="px-6 py-4 border-b border-primary/5 bg-white shadow-sm flex items-center justify-between">
        <Link href="/">
          <h1 className="font-serif text-2xl font-bold tracking-tight text-primary hover:text-primary/80 transition-colors">
            KindlyBox
          </h1>
        </Link>
        <Link href="/dashboard" className="text-sm font-medium text-gray-600 hover:text-accent">
          My Dashboard
        </Link>
      </header>

      <div className="max-w-5xl mx-auto px-4 py-12 sm:px-6 lg:px-8">
        <div className="text-center mb-16 animate-in fade-in slide-in-from-bottom-4 duration-700">
          {session.answers?.refinedFrom && (
            <div className="mb-5 inline-flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-full bg-accent/10 px-4 py-1.5 text-sm text-primary">
              <span className="font-semibold">{REFINED_LABEL[session.answers.refinement] || "New picks"}</span>
              <span className="text-gray-400">·</span>
              <Link href={`/results/${session.answers.refinedFrom}`} className="text-accent underline underline-offset-2">← previous picks</Link>
            </div>
          )}
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent mb-4">
            {eyebrow}
          </p>
          <h1 className="text-4xl md:text-5xl font-serif font-bold text-primary mb-6">
            {suggestions.length === 3 ? "Three gifts," : `${suggestions.length} gifts,`}
            <br />
            <span className="italic text-accent">picked for {pronoun}.</span>
          </h1>
          {chips.length > 0 && (
            <div className="flex flex-wrap items-center justify-center gap-2 mb-2">
              {chips.map((chip) => (
                <span
                  key={chip}
                  className="inline-flex items-center gap-1.5 rounded-full border border-primary/10 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 shadow-sm"
                >
                  <Check className="w-3.5 h-3.5 text-accent" />
                  {chip}
                </span>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-3 mt-8">
            <Link 
              href="/quiz"
              className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-accent transition-colors bg-white px-4 py-2 rounded-full shadow-sm border border-gray-100"
            >
              <RedoDot className="w-4 h-4" />
              Retake Quiz
            </Link>
            <ShareButtons shareLink={shareLink} />
            <Link
              href={myGroup ? `/together/${myGroup.id}` : `/together/new?s=${session.id}`}
              className="inline-flex items-center gap-2 text-sm font-medium text-gray-600 hover:text-accent transition-colors bg-white px-4 py-2 rounded-full shadow-sm border border-gray-200"
            >
              <Users className="w-4 h-4" />
              {myGroup ? "Open your group" : "Gift together"}
            </Link>
          </div>
          {/* v2 quiz asks for the email here, after the gifts (Step 6c). */}
          {!session.email_captured && <EmailPicksForm sessionId={session.id} />}
          {searchParams?.refine === "none" && (
            <p className="mt-6 text-sm text-gray-600">
              {searchParams.kind === "swap"
                ? <>We couldn&apos;t find another gift to swap in — these are still the best matches for your answers.</>
                : <>We couldn&apos;t find anything new for &ldquo;{REFINED_LABEL[searchParams.kind || ""]?.toLowerCase() || "that"}&rdquo; — these are still the best matches for your answers.</>}
            </p>
          )}
          {searchParams?.refine === "limit" ? (
            <p className="mt-6 text-sm text-gray-600">You&apos;ve explored a lot of ideas! <Link href="/quiz" className="font-semibold text-accent underline">Retake the quiz</Link> to start fresh.</p>
          ) : (
            <RefineBar sessionId={session.id} />
          )}
        </div>

        <div className="flex flex-col gap-6 max-w-2xl mx-auto">
          {suggestions.map((suggestion: any, index: number) => {
            // A pick is either a curated gift or an affiliate product — normalize
            // both into the same shape so the card below renders unchanged.
            const normalized = normalizeSuggestion(suggestion);
            if (!normalized) return null;
            const { gift, isProduct } = normalized;
            // Amazon items must never show a hand-entered price (Associates rule).
            // Feed products are never Amazon; curated gifts carry the network tag.
            const isAmazon = !isProduct && isAmazonItem({
              affiliate_network: suggestion.gifts?.affiliate_network,
              url: suggestion.gifts?.affiliate_url,
            });
            return (
              <div
                key={suggestion.id}
                className="bg-[#FBF6EE] rounded-3xl p-5 sm:p-6 shadow-xl shadow-primary/5 border border-primary/5 group transition-all duration-300 hover:-translate-y-1 hover:shadow-2xl hover:shadow-primary/10"
                style={{ animationDelay: `${index * 150}ms` }}
              >
                <div className="flex items-start gap-4">
                  <div className="relative w-20 h-20 sm:w-24 sm:h-24 rounded-2xl overflow-hidden bg-gray-100 flex-shrink-0">
                    <GiftImage src={gift.image_url} alt={gift.name} />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold uppercase tracking-[0.15em] text-accent mb-1">
                      {rankLabel(index)}
                    </p>
                    <h3 className="font-serif text-xl sm:text-2xl font-bold text-primary leading-tight">
                      {gift.name}
                    </h3>
                  </div>
                </div>

                {suggestion.personalized_reason ? (
                  <p className="font-hand text-2xl sm:text-3xl text-primary/90 leading-snug mt-4 break-words">
                    &ldquo;{suggestion.personalized_reason}&rdquo;
                  </p>
                ) : (
                  <p className="text-gray-600 text-sm leading-relaxed mt-4">
                    {gift.description}
                  </p>
                )}

                <div className="mt-5 pt-4 border-t border-dashed border-gray-200 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-semibold text-primary text-lg">
                      {isAmazon
                        ? AMAZON_PRICE_PLACEHOLDER
                        : <>${gift.price_min}{gift.price_max && gift.price_max !== gift.price_min ? ` – $${gift.price_max}` : ""}</>}
                    </div>

                    <a
                      href={`/go/s/${suggestion.id}`}
                      target="_blank"
                      rel="sponsored nofollow noopener noreferrer"
                      className="inline-flex items-center justify-center gap-2 bg-primary text-white px-5 py-2.5 rounded-full text-sm font-semibold hover:bg-primary/90 transition-colors shadow-md group/btn"
                    >
                      Buy gift
                      <ArrowRight className="w-4 h-4 group-hover/btn:translate-x-1 transition-transform" />
                    </a>
                  </div>

                  {user ? (
                    <form action={saveGiftToProfile} className="w-full">
                      <input type="hidden" name="gift_name" value={gift.name} />
                      <input type="hidden" name="gift_description" value={gift.description || ""} />
                      <input type="hidden" name="gift_id" value={isProduct ? "" : (gift.id || "")} />
                      <input type="hidden" name="image_url" value={gift.image_url || ""} />
                      <input type="hidden" name="price_paid" value={isAmazon ? "" : (gift.price_max || gift.price_min || 0)} />
                      <input type="hidden" name="session_id" value={params.sessionId} />
                      <button
                        type="submit"
                        className="w-full rounded-full border border-primary/10 bg-white px-4 py-2 text-sm font-semibold text-primary hover:bg-primary/5 transition-colors"
                      >
                        Save to profile
                      </button>
                    </form>
                  ) : (
                    <Link
                      href={`/auth/login?next=/results/${params.sessionId}`}
                      className="block w-full rounded-full border border-primary/10 bg-white px-4 py-2 text-center text-sm font-semibold text-primary hover:bg-primary/5 transition-colors"
                    >
                      Save to profile
                    </Link>
                  )}
                  <SwapButton sessionId={params.sessionId} suggestionId={suggestion.id} />
                </div>
              </div>
            );
          })}
        </div>

        {/* KindlyBox's own high-margin, one-of-a-kind product — surfaced here
            because the affiliate matcher never sees it. Gated on EXTRAS_ENABLED
            so we never link to a disabled flow. */}
        {extrasEnabled() && <DigitalGiftCallout suggestion={suggestDigitalExtra(session.answers)} />}

        {/* Gift guides intentionally hidden until real articles are published —
            the placeholder guide added no value on every quiz. Re-enable once
            the blog has genuine, varied content. */}

        <p className="text-center text-xs text-gray-400 mt-12 max-w-2xl mx-auto">
          KindlyBox may earn a commission from purchases made through links on this page, at no extra cost to you. As an Amazon Associate, KindlyBox earns from qualifying purchases.
        </p>
      </div>
    </main>
  );
}
