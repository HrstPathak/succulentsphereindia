import Image from "next/image";
import Link from "next/link";
import { SHIMMER_BLUR_DATA_URL } from "@/lib/image-placeholder";
import { localMediaAsset } from "@/lib/media";
import { shouldBypassImageOptimization } from "@/lib/imageUrl";

const COMBO_BANNER_IMAGE = localMediaAsset("sites/images/271c9484fa-Combo_Builder.png");

/**
 * Decorative plant glyphs for the "Pick any 4" orbs.
 *
 * Hand-drawn inline SVG rather than lucide-react icons: the pinned version
 * (0.408) has no succulent or cactus glyph, and its Sprout/Leaf read as generic
 * seedlings rather than the plants this shop actually sells.
 *
 * All four are solid silhouettes. An outlined treatment turned to mush at 28px
 * - overlapping petal outlines read as speckle rather than as a plant - so each
 * glyph is a single filled shape that stays legible inside a 28px orb.
 */

function SucculentGlyph() {
  // A potted succulent - three upright leaves in a small pot. This is the one
  // glyph that cannot be confused with the flower, cactus or rosette beside it.
  const leaf = "M12 15.8C10.2 13.2 10.3 8.8 12 5.6c1.7 3.2 1.8 7.6 0 10.2Z";
  return (
    <>
      <path d={leaf} transform="rotate(-34 12 15.8)" />
      <path d={leaf} transform="rotate(34 12 15.8)" />
      <path d={leaf} />
      <rect x="5.8" y="14.4" width="12.4" height="2.4" rx="1.2" />
      <path d="M7.2 16.8 8.6 21.4a1 1 0 0 0 1 .8h4.8a1 1 0 0 0 1-.8L16.8 16.8Z" />
    </>
  );
}

function FlowerGlyph() {
  // Five rounded petals around a solid centre.
  return (
    <>
      {[...Array(5)].map((_, i) => (
        <ellipse key={i} cx="12" cy="6.2" rx="3.3" ry="3.9" transform={`rotate(${72 * i} 12 12)`} />
      ))}
      <circle cx="12" cy="12" r="2.9" />
    </>
  );
}

function CactusGlyph() {
  // Three rounded stems joined at the base. Traced as a single outline this
  // silhouette came out as thin sticks with staircase joints, and elbowed arms
  // read as a bracket glyph. Three equal prongs on a shared base are chunky and
  // unambiguous, which is what actually survives a 28px orb.
  const stem = 4;
  return (
    <>
      <rect x="4.5" y="8" width={stem} height="13" rx={stem / 2} />
      <rect x="15.5" y="8" width={stem} height="13" rx={stem / 2} />
      <rect x="10" y="3" width={stem} height="18" rx={stem / 2} />
      <rect x="4.5" y="17" width="15" height={stem} rx={stem / 2} />
    </>
  );
}

function EcheveriaGlyph() {
  // Top-down rosette of six broad paddle leaves. The leaves are wide enough to
  // nearly meet, which is what makes this read as a chunky succulent rather than
  // as a second flower - slim leaves just look like the flower glyph again.
  const leaf = "M12 12.2C8.8 10.8 8.4 6 10.9 3.5c.7-.7 1.5-.7 2.2 0 2.5 2.5 2.1 7.3-1.1 8.7Z";
  return (
    <>
      {[...Array(6)].map((_, i) => (
        <path key={i} d={leaf} transform={`rotate(${60 * i} 12 12)`} />
      ))}
      <circle cx="12" cy="12" r="1.7" />
    </>
  );
}

const GLYPHS = [SucculentGlyph, FlowerGlyph, CactusGlyph, EcheveriaGlyph];

function PlantGlyph({ index, className }: { index: number; className?: string }) {
  const Glyph = GLYPHS[index % GLYPHS.length];
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
      focusable="false"
    >
      <Glyph />
    </svg>
  );
}

export default function ComboTeaserBanner() {
  return (
    <div className="relative overflow-hidden rounded-[36px] border border-white/80 bg-[radial-gradient(120%_120%_at_10%_0%,#fff8ef_0%,#f6f1e6_42%,#e8efe8_100%)] px-6 py-12 text-[#2a2f2b] shadow-[0_30px_70px_rgba(35,40,34,0.18)] md:px-12 lg:px-16">
      <div className="pointer-events-none absolute inset-0 opacity-95">
        <Image
          src={COMBO_BANNER_IMAGE}
          alt=""
          unoptimized={shouldBypassImageOptimization(COMBO_BANNER_IMAGE)}
          fill
          sizes="100vw"
          loading="lazy"
          placeholder="blur"
          blurDataURL={SHIMMER_BLUR_DATA_URL}
          className="object-cover"
        />
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_12%_10%,rgba(255,255,255,0.7),rgba(255,255,255,0)_40%)]" />
      </div>
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_60%_18%,rgba(255,255,255,0.55),rgba(255,255,255,0)_50%),linear-gradient(180deg,rgba(255,252,248,0.55)_0%,rgba(245,241,232,0.5)_45%,rgba(232,239,232,0.6)_100%)]" />
      <div className="pointer-events-none absolute -left-24 top-10 h-52 w-52 rounded-full bg-[radial-gradient(circle,rgba(191,205,169,0.3),transparent_72%)]" />
      <div className="pointer-events-none absolute -right-28 -top-20 h-60 w-60 rounded-full bg-[radial-gradient(circle,rgba(214,170,144,0.22),transparent_70%)]" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_20%_25%,rgba(255,255,255,0.35),transparent_40%),radial-gradient(circle_at_80%_35%,rgba(255,255,255,0.28),transparent_45%)]" />
      <div className="pointer-events-none absolute inset-0 opacity-35 [background-image:radial-gradient(circle,rgba(255,255,255,0.9)_1px,transparent_1px)] [background-size:22px_22px] [background-position:0_0]" />
      <div className="pointer-events-none absolute inset-0 border border-white/60" />

      <div className="relative mx-auto flex max-w-2xl flex-col items-center text-center">
        <div className="inline-flex items-center gap-2 rounded-full border border-white/90 bg-white/90 px-6 py-2 text-[11px] font-semibold uppercase tracking-[0.45em] text-emerald-800 shadow-[0_10px_24px_rgba(16,90,54,0.12)]">
          Custom Combo Builder
        </div>
        <h3 className="mt-6 text-[34px] font-serif tracking-tight leading-tight text-[#3e3a35] md:text-5xl">
          Mix &amp; Match 4 Plants, Save 10%
        </h3>
        <p className="mt-3 max-w-xl text-sm text-emerald-900/70 md:text-base">
          Build your own custom combo box -- handpicked from 60+ varieties
        </p>
        <Link
          href="/combo-builder"
          className="mt-8 inline-flex items-center justify-center rounded-full bg-[linear-gradient(180deg,#3e5b48_0%,#2f4d3f_100%)] px-8 py-3 text-sm font-semibold text-white shadow-[0_18px_32px_rgba(16,90,54,0.35)] transition hover:-translate-y-0.5 hover:shadow-[0_22px_40px_rgba(16,90,54,0.45)]"
        >
          Build Your Combo
        </Link>

        <div className="mt-8 w-full rounded-[28px] border border-white/85 bg-white/[0.88] p-6 shadow-[0_20px_46px_rgba(13,27,21,0.18)] backdrop-blur">
          <div className="mb-3 text-xs font-semibold uppercase tracking-[0.32em] text-emerald-800">Pick any 4</div>
          <div className="mx-auto flex items-center justify-center gap-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <div
                key={`combo-circle-${index}`}
                className="combo-pick-orb grid h-14 w-14 place-items-center rounded-full border border-white/95 bg-[radial-gradient(circle_at_35%_30%,#ffffff,#f1e7d9_55%,#e2d6c6_100%)] shadow-[0_10px_20px_rgba(15,24,20,0.16)]"
                style={{ animationDelay: `${index * 160}ms` }}
              >
                <PlantGlyph index={index} className="h-7 w-7 text-emerald-800" />
              </div>
            ))}
          </div>
          <div className="mt-4 text-xs text-emerald-900/60">Curated, packed, and delivered with care.</div>
          <div className="mx-auto mt-4 w-fit rounded-full border border-white/80 bg-white/90 px-5 py-1.5 text-[11px] font-semibold uppercase tracking-[0.4em] text-emerald-800 shadow-[0_10px_20px_rgba(16,90,54,0.12)]">
            Limited slots daily
          </div>
        </div>
      </div>
    </div>
  );
}
