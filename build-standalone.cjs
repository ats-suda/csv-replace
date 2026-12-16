const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Script } = require("node:vm");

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
if (process.argv.includes("--check")) {
  if (html !== generated) {
    console.error("配布HTMLが古くなっています。node build-standalone.cjs を実行してください。");
    process.exitCode = 1;
  }
} else if (html !== generated) {
  writeFileSync(htmlPath, generated, "utf8");
}
