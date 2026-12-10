import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Snowflake } from "lucide-react";

import { SHIMMER_BLUR_DATA_URL } from "@/lib/image-placeholder";
import { localMediaAsset } from "@/lib/media";
import { shouldBypassImageOptimization } from "@/lib/imageUrl";
import styles from "./HeroSection.module.css";

const heroImage = {
  src: localMediaAsset("sites/images/HomePage/AfterMonsoonHero.webp"),
  alt: "Snow-covered pine trees and mountain scenery in winter",
};

export default function HeroSection() {
  return (
    <section className="ss-hero relative isolate flex w-full min-h-[520px] items-center overflow-hidden sm:min-h-[560px] lg:min-h-[640px]">
      <Image
        src={heroImage.src}
        alt={heroImage.alt}
        unoptimized={shouldBypassImageOptimization(heroImage.src)}
        fill
        priority
        fetchPriority="high"
        placeholder="blur"
        blurDataURL={SHIMMER_BLUR_DATA_URL}
        quality={80}
        /* Narrow screens crop the 16:9 source hard; biasing the crop right keeps
           the potted succulent in frame instead of slicing it off. */
        className="z-0 object-cover object-[72%_50%] sm:object-center"
        sizes="100vw"
      />

      {/* Keep the image and snow beneath the copy. */}
      <div aria-hidden="true" className={styles.imageShade} />
      <Image
        src="/images/snow03.gif"
        alt=""
        aria-hidden="true"
        draggable={false}
        fill
        unoptimized
        className={styles.snowfall}
        sizes="100vw"
      />

      <div className="container relative z-20 mx-auto flex h-full items-center px-6 sm:px-4">
        <div className={styles.mobileCopy}>
          <div className={styles.saleLabel}>
            <span aria-hidden="true" className={styles.saleRule} />
            <span className={styles.saleText}>
              <Snowflake size={18} strokeWidth={1.6} aria-hidden="true" />
              <span>Winter Sale</span>
            </span>
            <span aria-hidden="true" className={styles.saleRule} />
          </div>
          <h1 className={styles.mobileHeadline}>
            Bring Home
            <br />
            The Winter
            <br />
            <span>Vibes</span>
          </h1>
          <p className={styles.mobileDescription}>
            Cozy up your space with beautiful succulents &amp; planters.
            <br />
            Up to <strong>40% off</strong> this winter.
          </p>
          <div className={styles.mobileActions}>
            <Link href="/shop" className={styles.primaryAction}>
              Shop the Winter Sale <ArrowRight size={18} aria-hidden="true" />
            </Link>
            <Link href="/plant-care" className={styles.secondaryAction}>
              Get Plant Care Tips
            </Link>
          </div>
        </div>

        <div className={`${styles.desktopCopy} max-w-xl text-white`}>
          <div className="mb-3 flex items-center gap-3 text-[10px] font-semibold uppercase tracking-[0.32em] text-white/90 sm:text-xs">
            <span aria-hidden="true" className="h-px w-7 bg-white/65 sm:w-10" />
            <span className="flex flex-col items-center gap-1">
              <Snowflake size={16} strokeWidth={1.6} aria-hidden="true" />
              <span>Winter Sale</span>
            </span>
            <span aria-hidden="true" className="h-px w-7 bg-white/65 sm:w-10" />
          </div>
          <h1
            className="mb-4 font-serif text-[48px] leading-[0.98] tracking-tight text-white sm:text-[50px] md:text-[60px] lg:text-[68px]"
            style={{
              textShadow:
                "0 2px 14px rgba(4,15,27,0.42)",
            }}
          >
            Bring Home
            <br />
            The Winter
            <br />
            <span className="font-semibold italic text-[#d9ed9d]">Vibes</span>
          </h1>

          <p
            className="mb-7 max-w-sm text-sm leading-relaxed text-white/90 sm:text-base"
            style={{ textShadow: "0 1px 8px rgba(4,15,27,0.55)" }}
          >
            Cozy up your space with beautiful succulents &amp; planters.
            <br />
            Up to <span className="font-semibold text-white">40% off</span> this winter.
          </p>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/shop"
              className="group inline-flex items-center gap-2 rounded-full bg-[#2f4a3a] px-7 py-3.5 text-sm font-semibold text-white shadow-[0_12px_28px_rgba(23,35,20,0.28)] transition duration-200 hover:-translate-y-0.5 hover:bg-[#263d30] hover:shadow-[0_16px_34px_rgba(23,35,20,0.34)] sm:text-base"
            >
              Shop the Winter Sale
              <ArrowRight
                size={18}
                className="transition-transform duration-200 group-hover:translate-x-1"
                aria-hidden="true"
              />
            </Link>

            <Link
              href="/plant-care"
              className="inline-flex items-center rounded-full border border-white/75 bg-white/10 px-7 py-3.5 text-sm font-semibold text-white backdrop-blur-sm transition duration-200 hover:bg-white/20 sm:text-base"
            >
              Get Plant Care Tips
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
