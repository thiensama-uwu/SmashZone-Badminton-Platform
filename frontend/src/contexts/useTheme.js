import { useContext } from "react";
import { ThemeContext } from "./context-values";
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw Error("ThemeProvider required");
  return context;
}
