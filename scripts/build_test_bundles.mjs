// scripts/build_test_bundles.mjs
// Rebuilds the ESM bundles that the telemetry adversarial suites import, straight
// from current source, so tests never run against stale artifacts.
// Uses esbuild (already present as a Vite dependency). Bundles are gitignored.
import { build } from "esbuild";
import path from "node:path";

const root = process.cwd();
const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  jsx: "automatic",
  alias: { "@": path.join(root, "src") },
  external: ["react", "react-dom", "react/jsx-runtime", "lucide-react", "react-router-dom"],
  logLevel: "warning",
};

const presentation = path.join(root, "src/lib/telemetry-presentation.ts");
await build({ ...common, entryPoints: [presentation], outfile: "scripts/telemetry-presentation.bundle.mjs" });
await build({ ...common, entryPoints: [presentation], outfile: "scripts/presentation.bundle.mjs" });
await build({ ...common, entryPoints: [path.join(root, "src/components/ui/charts.tsx")], outfile: "scripts/charts.bundle.mjs" });
console.log("Test bundles rebuilt from source.");

