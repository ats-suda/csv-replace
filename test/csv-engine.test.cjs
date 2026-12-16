const assert = require("node:assert/strict");
const { test } = require("node:test");
const createCsvEngine = require("../csv-engine.js");

const engine = createCsvEngine();
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder("utf-8", { ignoreBOM: true });

async function transform(input, rules, encoding, size) {
  const file = new Blob([input]);
  const parts = [];
  let read = 0;
  const result = await engine.process(file, rules, encoding, {
    size,
    onRead: length => { read += length; },
    write: bytes => { parts.push(Buffer.from(bytes)); },
  });
  return { bytes: Buffer.concat(parts), count: result.count, read };
}

function wholeTextOracle(text, rules) {
  let count = 0;
  for (const [before, after] of rules) {
    const parts = text.split(before);
    text = parts.join(after);
    count += parts.length - 1;
  }
  return { text, count };
}

test("UTF-8の分割変換が全体置換と一致する", async () => {
  const examples = [
    ["abcabc", [["ab", "X"], ["Xc", "Y"]]],
    ["aaaababa", [["aa", ""], ["aba", "続"]]],
    ["あ😀あ,\"2.00\"\r\n①,1.0E-09\n終", [["😀あ", "🎉"], ["①", "丸"]]],
    ["改\r\n行\n末", [["改\r\n行", "改行"]]],
    ["a".repeat(128), [["a".repeat(33), "😀"], ["😀😀", "X"]]],
    ["", [["検索", "置換"]]],
    ["一致なし", [["別", ""]]],
    ["abbbabc", [["b", "_$&$`$'"], ["'a", ""]]],
  ];
  for (const [input, rules] of examples) {
    const expected = wholeTextOracle(input, rules);
    for (const bom of ["", "\uFEFF"]) {
      const bytes = utf8.encode(bom + input);
      for (const size of [1, 2, 3, 5, 7, 16, 256]) {
        const actual = await transform(bytes, rules, "utf-8", size);
        assert.equal(fromUtf8.decode(actual.bytes), bom + expected.text);
        assert.equal(actual.count, expected.count);
        assert.equal(actual.read, bytes.length);
      }
    }
  }
});

test("置換結果の大幅な増加と絵文字の出力境界を扱う", async () => {
  const rules = [["X", "a".repeat(65535) + "😀"], ["😀a", "!a"], ["!aa", "〜"]];
  const text = "XX";
  const expected = wholeTextOracle(text, rules);
  const actual = await transform(text, rules, "utf-8", 1);
  assert.equal(fromUtf8.decode(actual.bytes), expected.text);
  assert.equal(actual.count, expected.count);
});

test("文字コードとBOMを維持し、CP932で出力できない文字を検出する", async () => {
  const input = Buffer.from([0x87, 0x40, 0x2c, 0x82, 0xa0, 0x0d, 0x0a]);
  const rules = [["あ", "い"]];
  const actual = await transform(input, rules, "shift_jis", 1);
  assert.deepEqual(actual.bytes, Buffer.from([0x87, 0x40, 0x2c, 0x82, 0xa2, 0x0d, 0x0a]));
  assert.equal(actual.count, 1);
  const utf8Bom = await transform("\uFEFFあ", rules, "shift_jis", 1);
  assert.equal(fromUtf8.decode(utf8Bom.bytes), "\uFEFFい");
  await assert.rejects(engine.process(new Blob([input]), [["あ", "😀"]], "shift_jis"), /U\+1F600/);
  const resolved = await transform(input, [["あ", "😀"], ["😀", "い"]], "shift_jis", 1);
  assert.deepEqual(resolved.bytes, actual.bytes);
});

test("不完全なUTF-8・CP932、NUL、UTF-16 BOMを検出する", async () => {
  const rules = [["a", "b"]];
  await assert.rejects(transform(Buffer.from([0x61, 0xe3, 0x81]), rules, "utf-8", 1), /UTF-8/);
  await assert.rejects(transform(Buffer.from([0x61, 0x82]), rules, "shift_jis", 1), /CP932/);
  await assert.rejects(transform(Buffer.from([0x61, 0]), rules, "utf-8", 1), /NUL/);
  await assert.rejects(transform(Buffer.from([0xff, 0xfe]), rules, "utf-8", 1), /UTF-16/);
});

test("本文ルールがなければプレビューで本文を読まず、保存でそのままコピーする", async () => {
  assert.deepEqual(await engine.process({ slice() { assert.fail("本文を読み込んだ"); } }, [], "utf-8"), { count: 0 });
  const input = Buffer.from([0xef, 0xbb, 0xbf, 0x81, 0, 0xff]);
  const actual = await transform(input, [], "shift_jis", 1);
  assert.deepEqual(actual.bytes, input);
  assert.equal(actual.read, input.length);
});

test("ファイル名の連鎖、拡張子、禁止名、重複を確認する", async () => {
  const used = new Set();
  assert.deepEqual(await engine.outputName("abcdef.CSV", [["abc", "Z"], ["Zdef", "新規"]], used),
    { name: "新規.CSV", count: 2 });
  await assert.rejects(engine.outputName("新規.csv", [], used), /重複/);
  await assert.rejects(engine.outputName("a.csv", [["a", "LPT¹"]], used), /無効/);
  await assert.rejects(engine.outputName("a.csv", [["a", ""]], used), /無効/);
  await assert.rejects(engine.outputName("a.csv", [["a", "a".repeat(252)]], used), /長すぎ/);
});

test("中断後は次のチャンクを出力しない", async () => {
  const controller = new AbortController();
  let writes = 0;
  await assert.rejects(engine.process(new Blob(["a".repeat(200000)]), [["a", "xy"]], "utf-8", {
    size: 12000,
    checkpoint: () => controller.signal.throwIfAborted(),
    write() {
      writes++;
      controller.abort();
    },
  }), { name: "AbortError" });
  assert.equal(writes, 1);
});
