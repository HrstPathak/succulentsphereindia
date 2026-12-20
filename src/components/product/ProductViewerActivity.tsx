"use client";

import { useEffect, useMemo, useRef, useState } from "react";

type Props = {
  productId?: string | number;
  productHandle?: string;
  outOfStock?: boolean;
};

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export default function ProductViewerActivity({ productId, productHandle, outOfStock = false }: Props) {
  const productKey = String(productId || productHandle || "product");
  const pattern = useMemo(() => {
    const seed = hashString(productKey);
    return {
      initial: outOfStock ? seed % 3 : 8 + (seed % 11),
      seed,
    };
  }, [outOfStock, productKey]);
  const [viewers, setViewers] = useState(pattern.initial);
  const viewersRef = useRef(pattern.initial);

  useEffect(() => {
    viewersRef.current = pattern.initial;
    setViewers(pattern.initial);
    // Mix a fresh visit seed with the product key so products and visits get
    // distinct update sequences instead of moving through one shared pattern.
    let randomState = (pattern.seed ^ Math.floor(Math.random() * 0xffffffff)) >>> 0;
    if (randomState === 0) randomState = 0x6d2b79f5;
    const random = () => {
      randomState = (Math.imul(randomState, 1664525) + 1013904223) >>> 0;
      return randomState / 0x1_0000_0000;
    };

    let timeout: ReturnType<typeof setTimeout>;
    const update = () => {
      const current = viewersRef.current;
      let next: number;
      if (outOfStock) {
        // Sold out plants stay at zero, one, or two interested viewers.
        next = Math.floor(random() * 2);
        if (next >= current) next += 1;
      } else {
        const direction = random() < 0.52 ? -1 : 1;
        const stepRoll = random();
        const change = stepRoll < 0.62 ? 1 : stepRoll < 0.91 ? 2 : 3;
        next = Math.min(26, Math.max(3, current + direction * change));
        // Keep the count moving at the edges without reversing every product
        // on the same fixed cadence.
        if (next === current) next = current === 26 ? current - change : current + change;
      }
      viewersRef.current = next;
      setViewers(next);
      timeout = setTimeout(update, 4000 + Math.floor(random() * 1001));
    };

    timeout = setTimeout(update, 4000 + Math.floor(random() * 1001));
    return () => clearTimeout(timeout);
  }, [outOfStock, pattern]);

  return (
    <div className="inline-flex max-w-full items-center gap-3 rounded-2xl border border-emerald-200/80 bg-[linear-gradient(135deg,#f4fbf6,#ffffff)] px-3.5 py-2.5 shadow-[0_8px_24px_rgba(24,91,61,0.08)] dark:border-emerald-300/20 dark:bg-[linear-gradient(135deg,rgba(18,48,38,0.72),rgba(13,29,37,0.9))]">
      <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
        <span className="motion-safe:animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-50" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500 ring-4 ring-emerald-100 dark:ring-emerald-400/10" />
      </span>
      <p className="text-sm font-medium tracking-[-0.01em] text-slate-700 dark:text-emerald-50">
        <span className="tabular-nums text-emerald-800 dark:text-emerald-300">{viewers}</span>{" "}
        {viewers === 1 ? "person is" : "people are"} viewing this product
      </p>
      <span className="shrink-0 rounded-full border border-emerald-200 bg-white/80 px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.1em] text-emerald-700 dark:border-emerald-300/20 dark:bg-white/5 dark:text-emerald-300">
        Live
      </span>
    </div>
  );
}
