import { createContext, useContext } from "react";

/** Nested trails share one per-subtree layer budget. Zero means outside a trail. */
export const TrailLayerBudget = createContext(0);

export function useCheckTrailMedia(component: string) {
  if (useContext(TrailLayerBudget) !== 0) {
    throw new Error(`Trail currently supports graphics, text and static images, not ${component}`);
  }
}
