import { mkdir, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const entries = [
  ["src/inline-entry.tsx", "dist/incident-card.html", "Supplier disruption"],
  ["src/canvas-entry.tsx", "dist/decision-canvas.html", "Supplier Shockroom decision canvas"],
  ["src/approval-entry.tsx", "dist/approval-card.html", "Supplier Shockroom approval"],
];

await mkdir(new URL("../dist/", import.meta.url), { recursive: true });
for (const [entry, output, title] of entries) {
  const result = await build({
    entryPoints: [new URL(`../${entry}`, import.meta.url).pathname],
    bundle: true,
    minify: true,
    write: false,
    outdir: new URL("../dist/.bundle", import.meta.url).pathname,
    format: "iife",
    target: ["es2022"],
    jsx: "automatic",
    loader: { ".tsx": "tsx", ".css": "css" },
  });
  const js = result.outputFiles.find(({ path }) => path.endsWith(".js"))?.text;
  const css = result.outputFiles.find(({ path }) => path.endsWith(".css"))?.text ?? "";
  if (!js) throw new Error(`No JavaScript bundle generated for ${entry}`);
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>`;
  await writeFile(new URL(`../${output}`, import.meta.url), html, "utf8");
}
