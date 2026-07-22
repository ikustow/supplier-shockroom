import { createRoot } from "react-dom/client";
import { ApprovalCard } from "./approval-card.js";
import "./styles.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<ApprovalCard />);
