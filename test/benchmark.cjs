const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { createReadStream, openAsBlob } = require("node:fs");
const { mkdtemp, open, rm } = require("node:fs/promises");
const { cpus, platform, tmpdir, totalmem } = require("node:os");
const { join, resolve } = require("node:path");
const { performance } = require("node:perf_hooks");
const { setTimeout: pause } = require("node:timers/promises");
const createCsvEngine = require("../csv-engine.js");

const bytesPerBlock = 1_000_000;
const cp932 = process.argv.includes("--cp932");
const encoding = cp932 ? "shift_jis" : "utf-8";
const rules = [["SENSOR_OLD", "SENSOR_NEW"], ["SENSOR_NEW,", "SENSOR_END,"]];
const sourceRow = "SENSOR_OLD,2026-01-01T00:00:00Z,0.1200,1.0E-09,\"sample\"\r\n";
const ordinary = "SENSOR_000,2026-01-01T00:00:00Z,0.1200,1.0E-09,\"sample\"\r\n";
const filler = "\"" + "x".repeat(bytesPerBlock % ordinary.length - 4) + "\"\r\n";
const input = Buffer.from(sourceRow + ordinary.repeat(Math.floor(bytesPerBlock / ordinary.length) - 1) + filler);
const expected = Buffer.from(input.toString("utf-8").replace("SENSOR_OLD,", "SENSOR_END,"));
assert.equal(input.length, bytesPerBlock);
if (cp932) {
  const offset = input.length - filler.length + 1;
  input.set([0x82, 0xa0], offset);
  expected.set([0x82, 0xa2], offset);
  rules.push(["あ", "い"]);
}

function argument(value, fallback) {
  const result = value === undefined ? fallback : Number(value);
  assert(Number.isSafeInteger(result) && result > 0, "容量とファイル数には正の整数を指定");
  return result;
}

async function runPhase(label, run) {
  const started = performance.now();
  let peak = process.memoryUsage.rss();
  const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss()); }, 25);
  try {
    await run();
    peak = Math.max(peak, process.memoryUsage.rss());
    console.log(`${label}: ${((performance.now() - started) / 1000).toFixed(2)} s, peak sampled RSS ${(peak / 2 ** 20).toFixed(1)} MiB`);
  } finally {
    clearInterval(timer);
  }
}

async function main() {
  const [sizeArg, countArg, directoryArg] = process.argv.slice(2).filter(arg => arg !== "--cp932");
  const blocks = argument(sizeArg, 500);
  const count = argument(countArg, 10);
  const parent = directoryArg ? resolve(directoryArg) : tmpdir();
  const expectedMatches = rules.length * blocks;
  const directory = await mkdtemp(join(parent, "csv-benchmark-"));
  const names = Array.from({ length: count }, (_, index) => join(directory, `input-${index}.csv`));
  const engine = createCsvEngine();
  const expectedHash = createHash("sha256");
  for (let block = 0; block < blocks; block++) expectedHash.update(expected);
  const expectedDigest = expectedHash.digest("hex");
  let lastYield = performance.now();
  async function checkpoint() {
    if (performance.now() - lastYield < 25) return;
    await pause(0);
    lastYield = performance.now();
  }
  console.log(`${platform()}, Node ${process.version}, ${cpus()[0].model}, RAM ${(totalmem() / 2 ** 30).toFixed(1)} GiB`);
  console.log(`${blocks} MB × ${count} files, ${cp932 ? "CP932" : "UTF-8"}, ${rules.length} rules, ${expectedMatches} matches per file`);
  try {
    for (const name of names) {
      const file = await open(name, "wx");
      try {
        for (let block = 0; block < blocks; block++) await file.writeFile(input);
      } finally {
        await file.close();
      }
    }
    await runPhase("Preview", async () => {
      for (const name of names) {
        const result = await engine.process(await openAsBlob(name), rules, encoding, { checkpoint });
        assert.equal(result.count, expectedMatches);
      }
    });
    await runPhase("Save", async () => {
      for (const name of names) {
        const destination = await open(name + ".out", "wx");
        try {
          const result = await engine.process(await openAsBlob(name), rules, encoding, {
            checkpoint, write: bytes => destination.writeFile(bytes),
          });
          assert.equal(result.count, expectedMatches);
        } finally {
          await destination.close();
        }
      }
    });
    for (const name of names) {
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of createReadStream(name + ".out")) {
        hash.update(chunk);
        bytes += chunk.length;
      }
      assert.equal(bytes, blocks * bytesPerBlock);
      assert.equal(hash.digest("hex"), expectedDigest);
    }
    console.log(`All ${count} files verified, SHA-256 ${expectedDigest}`);
  } finally {
    // Only remove the directory created by mkdtemp for this run.
    assert.equal(resolve(directory, ".."), resolve(parent));
    await rm(directory, { recursive: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
