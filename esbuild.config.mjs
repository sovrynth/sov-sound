import esbuild from "esbuild";
import process from "process";
import fs from "fs";
import path from "path";

const prod = process.argv[2] === "production";
const outDir = path.resolve("..", "..", "..", ".obsidian", "plugins", "sov-soundboard");

fs.mkdirSync(outDir, { recursive: true });

// Copy manifest.json and styles.css to plugin output directory
const copyStatic = () => {
  fs.copyFileSync("manifest.json", path.join(outDir, "manifest.json"));
  if (fs.existsSync("styles.css")) {
    fs.copyFileSync("styles.css", path.join(outDir, "styles.css"));
  }
};

const context = await esbuild.context({
  entryPoints: ["src/main.ts"],
  bundle: true,
  external: [
    "obsidian",
    "electron",
    "@codemirror/autocomplete",
    "@codemirror/collab",
    "@codemirror/commands",
    "@codemirror/language",
    "@codemirror/lint",
    "@codemirror/search",
    "@codemirror/state",
    "@codemirror/view",
    "@lezer/common",
    "@lezer/highlight",
    "@lezer/lr",
  ],
  format: "cjs",
  target: "es2020",
  logLevel: "info",
  sourcemap: prod ? false : "inline",
  treeShaking: true,
  outfile: path.join(outDir, "main.js"),
});

copyStatic();

if (prod) {
  await context.rebuild();
  copyStatic();
  process.exit(0);
} else {
  await context.watch();
}
