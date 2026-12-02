import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";

addEventListener("message", (e) => {
  if (e.origin === "https://genki.lulox.com.ar" && e.data?.type === "genki:theme" && (e.data.theme === "dark" || e.data.theme === "light")) document.documentElement.dataset.theme = e.data.theme;
});
createRoot(document.getElementById("root")!).render(<App />);
