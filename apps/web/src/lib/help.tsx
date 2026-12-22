import { createContext, useContext } from "react";

/** Opens the Help window from anywhere on a signed-in screen; null where Help isn't available (its AI coach needs a permission). */
export const HelpContext = createContext<((opener: HTMLElement | null, aboutScreen: boolean) => void) | null>(null);
export const useHelp = () => useContext(HelpContext);
