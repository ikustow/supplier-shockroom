import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { IncidentApp } from "./incident-app.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<StrictMode><IncidentApp /></StrictMode>);
