import { useEffect, useState } from "react";
import type { ScopedDealView } from "../api/client";
import { openLeg, type OpenedLeg } from "./sealedTerms";

/** Sealed terms of each leg in a deal view, opened with the wallet's note keys. Keyed by leg index. */
export function useOpenedLegs(view: ScopedDealView | null, address: string, ring: string[]): Record<number, OpenedLeg> {
  const [opened, setOpened] = useState<Record<number, OpenedLeg>>({});
  const ringKey = ring.join(",");
  useEffect(() => {
    let live = true;
    if (!view) return;
    Promise.all(view.legs.map(async (l) => [l.legIndex, await openLeg(l, view.dealId, address, ring)] as const)).then((rows) => {
      if (live) setOpened(Object.fromEntries(rows));
    });
    return () => {
      live = false;
    };
  }, [view, address, ringKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return opened;
}
