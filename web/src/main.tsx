import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, MemoryRouter } from "react-router-dom";
import App from "./App";
import "./index.css";

// Artifact host may set data-theme on <html>; follow it when present.
{
  const root = document.documentElement;
  const apply = () => { const t = root.dataset.theme; if (t === "light") root.classList.remove("dark"); else if (t === "dark") root.classList.add("dark"); };
  apply();
  new MutationObserver(() => { apply(); window.dispatchEvent(new Event("lr-theme")); }).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {import.meta.env.VITE_LOCAL === "1" ? <MemoryRouter><App /></MemoryRouter> : <BrowserRouter><App /></BrowserRouter>}
  </React.StrictMode>,
);
