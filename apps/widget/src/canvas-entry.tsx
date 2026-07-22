import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { DecisionCanvas } from "./decision-canvas.js";
import "./styles.css";

createRoot(document.getElementById("root")!).render(<StrictMode><DecisionCanvas /></StrictMode>);
