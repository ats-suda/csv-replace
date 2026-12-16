const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Script } = require("node:vm");
const translations = require("./en-US.cjs");

const htmlPath = join(__dirname, "csv-replace.html");
const sources = ["csv-engine.js", "csv-worker.js", "csv-app.js"];
const startMarker = "  <!-- BEGIN GENERATED JAVASCRIPT -->";
const endMarker = "  <!-- END GENERATED JAVASCRIPT -->";
const read = path => readFileSync(path, "utf8").replace(/\r\n/g, "\n");

const html = read(htmlPath);
const start = html.indexOf(startMarker);
const end = html.indexOf(endMarker);
if (start < 0 || end <= start || start !== html.lastIndexOf(startMarker) || end !== html.lastIndexOf(endMarker)) {
  throw new Error("配布HTMLにJavaScriptの生成範囲が見つかりません");
}

const license = read(join(__dirname, "LICENSE")).trimEnd();
const notice = license.split("\n").map(line => line ? `// ${line}` : "//").join("\n");
if (/<\/?script\b|<!--/i.test(license)) {
  throw new Error("LICENSE にインラインスクリプトの解釈を変える文字列が含まれています");
}

const scripts = sources.map(name => {
  const source = read(join(__dirname, name)).trimEnd();
  if (/<\/?script\b|<!--/i.test(source)) {
    throw new Error(`${name} にインラインスクリプトの解釈を変える文字列が含まれています`);
  }
  return `// ${name}\n${source}`;
}).join("\n\n");
const script = `${notice}\n\n${scripts}`;
new Script(script, { filename: "csv-replace.html" });

const generated = `${html.slice(0, start + startMarker.length)}\n  <script>\n${script}\n  </script>\n${html.slice(end)}`;
const translationByLabel = new Map(translations);
const labels = [...translationByLabel.keys()].sort((a, b) => b.length - a.length);
const pattern = new RegExp(labels.map(label => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
const translatedLabels = new Set();
const english = generated.replace(pattern, label => {
  translatedLabels.add(label);
  return translationByLabel.get(label);
});
for (const label of labels) {
  if (!translatedLabels.has(label)) throw new Error(`Unused en-US translation: ${label}`);
}
const leftover = english.split("\n").find(line => /[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}]/u.test(line));
if (leftover) throw new Error(`Missing en-US translation: ${leftover.trim()}`);
const englishScript = english.slice(english.indexOf("<script>") + "<script>".length, english.indexOf("</script>"));
new Script(englishScript, { filename: "csv-replace.en-US.html" });

const check = process.argv.includes("--check");
for (const [name, content] of [["csv-replace.html", generated], ["csv-replace.en-US.html", english]]) {
  const path = join(__dirname, name);
  let existing;
  try {
    existing = readFileSync(path, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (check) {
    if (existing !== content) {
      console.error(`${name} is missing or out of date. Run node build-standalone.cjs.`);
      process.exitCode = 1;
    }
  } else if (existing !== content) {
    writeFileSync(path, content, "utf8");
  }
}
