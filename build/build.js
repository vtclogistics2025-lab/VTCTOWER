// Turns the source into files that old browsers can run, such as the ones built into TVs (from Chrome 47, 2015).
// Usage: node build.js <folder that holds js/, vendor/ and styles.css>. The files are changed in place.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, dirname } from "node:path";
import { build } from "esbuild";
import { transformAsync } from "@babel/core";

const here = dirname(fileURLToPath(import.meta.url));
const site = process.argv[2];
const read = (f) => readFileSync(join(site, f), "utf8");
const bundle = async (options) => (await build({ bundle: true, format: "iife", write: false, logLevel: "warning", ...options })).outputFiles[0].text;

const old = async (code) => (await transformAsync(code, {
  cwd: here, configFile: false, babelrc: false, sourceType: "script", compact: false,
  presets: [["@babel/preset-env", { targets: "chrome 40", modules: false }]],
})).code;

// ---------- scripts: one file with everything the page needs ----------
const polyfills = await bundle({ stdin: { contents: 'import "core-js/stable"; import "abortcontroller-polyfill/dist/polyfill-patch-fetch";', resolveDir: here }, target: "es5" });
const supabase = read(`vendor/${readdirSync(join(site, "vendor")).find((f) => f.startsWith("supabase"))}`);
const app = await bundle({ entryPoints: [join(site, "js/app.js")], define: { "import.meta.url": "SCRIPT_URL" } });
const parts = [`var SCRIPT_URL = document.currentScript.src;`, polyfills, await old(supabase), await old(app)];
const { code } = await (await import("esbuild")).transform(parts.join("\n;\n"), { minify: true, target: "es5" });
writeFileSync(join(site, "js/app.js"), code); // reader.js and workbook.js stay: the upload page loads them itself

// ---------- styles: fixed colours, and plain values before the newer functions ----------
let css = read("styles.css").replace(/\/\*[\s\S]*?\*\//g, "");
const colours = Object.fromEntries([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2]]));
css = css.replace(/var\((--[\w-]+)\)/g, (_, name) => colours[name]);
css = css.replace(/([\w-]+):([^;{}]*\b(?:clamp|min)\([^;{}]*);?/g, (all, name, value) => {
  const plain = value.replace(/clamp\([^,()]+,[^,()]+,\s*([^,()]+)\)/g, "$1").replace(/\bmin\([^,()]+,\s*([^,()]+)\)/g, "$1");
  return `${name}:${plain};${name}:${value};`;
});
css = css.replace(/([{;]\s*)gap:\s*([^;}]+)/g, "$1grid-gap: $2; gap: $2");
writeFileSync(join(site, "styles.css"), css);
