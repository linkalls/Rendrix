import { createContext } from "react";

// Native A/V consumes integer output-frame requests. Keep visual Sequence
// timing separate until the media protocol can map the entire retimed span.
export const RetimedSequenceContext = createContext(false);
