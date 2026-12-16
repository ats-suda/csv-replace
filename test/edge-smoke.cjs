const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { mkdir, mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { setTimeout: wait } = require("node:timers/promises");
const { pathToFileURL } = require("node:url");

async function poll(action, timeout = 15000) {
  const until = Date.now() + timeout;
  do {
    const result = await action();
    if (result) return result;
    await wait(25);
  } while (Date.now() < until);
  throw new Error("操作がタイムアウトしました");
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let id = 0;
  const pending = new Map();
  socket.addEventListener("close", () => {
    for (const promise of pending.values()) promise.reject(new Error("ブラウザとの接続が終了しました"));
    pending.clear();
  });
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    const promise = pending.get(message.id);
    if (!promise) return;
    pending.delete(message.id);
    if (message.error) promise.reject(new Error(message.error.message));
    else promise.resolve(message.result);
  });
  function send(method, params) {
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception.description);
    return response.result.value;
  }
  return { socket, send, evaluate };
}

async function browserTest(page, origin, standalonePath, english) {
  const { evaluate } = page;
  const findStatus = english ? {
    preview: /files ready to save/,
    permission: /Could not write to the destination/,
    saved: /Saved 2 files/,
    inputChanged: /input changed after preview/,
    invalidEncoding: /cannot be saved in CP932.*U\+1F600/,
    canceled: /Operation canceled/,
    canceledSave: /Operation canceled.*Files saved: 0/s,
  } : {
    preview: /ファイルを出力予定/,
    permission: /保存先に書き込めません/,
    saved: /2 件保存しました/,
    inputChanged: /入力が変更/,
    invalidEncoding: /CP932で保存できない文字.*U\+1F600/,
    canceled: /処理を中断しました/,
    canceledSave: /処理を中断しました.*保存済み 0 件/s,
  };
  const destinationLabel = english ? "Destination:" : "保存先";
  await page.send("Page.navigate", { url: pathToFileURL(standalonePath).href });
  await poll(() => evaluate("typeof runCsvWorker === 'function' && document.readyState === 'complete'"));
  assert.equal(await evaluate("document.documentElement.lang"), english ? "en-US" : "ja");
  assert.equal(await evaluate("document.querySelector('#choose').disabled"), false);
  assert.equal(await evaluate("document.querySelectorAll('script[src]').length"), 0);
  assert.match(await evaluate("run({type:'preview'}, 'Worker test').then(result => result.message)"), /values/);
  await page.send("Page.navigate", { url: `${origin}/csv-replace.html` });
  await poll(() => evaluate(`location.origin === ${JSON.stringify(origin)} && typeof runCsvWorker === 'function'`));
  // Inject the directory chooser only. The app, Blob worker, and file I/O are real.
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    window.inDir = await root.getDirectoryHandle('input', {create:true});
    window.outDir = await root.getDirectoryHandle('output', {create:true});
    window.put = async (dir, name, content) => {
      const stream = await (await dir.getFileHandle(name, {create:true})).createWritable();
      await stream.write(content);
      await stream.close();
    };
    window.list = async dir => Array.fromAsync(dir.keys());
    window.read = async (dir, name) => {
      const file = await (await dir.getFileHandle(name)).getFile();
      return Array.from(new Uint8Array(await file.arrayBuffer()));
    };
    await put(inDir, 'raw.CSV', Uint8Array.of(0x87,0x40,0x2c,0x82,0xa0,0x0d,0x0a));
    await put(inDir, 'unicode.csv', '\\uFEFFあ,1.00\\r\\n');
    await put(await inDir.getDirectoryHandle('sub', {create:true}), 'ignored.csv', 'ignored');
    await put(inDir, 'ignored.txt', 'ignored');
    window.outputPicks = 0;
    window.writeRequests = 0;
    window.showDirectoryPicker = async opts => {
      if (opts.id === 'output') outputPicks++;
      if (window.dismissPicker) throw new DOMException('Cancelled', 'AbortError');
      if (opts.id === 'input') return inDir;
      const selected = window.alternateOutput ?? outDir;
      // This wrapper cannot be cloned into the worker. The selected output stays in the page.
      return {
        name: selected.name,
        queryPermission: mode => window.denyOutput ? 'prompt' : selected.queryPermission(mode),
        requestPermission: mode => {
          writeRequests++;
          if (!window.grantOnRequest) return 'denied';
          window.denyOutput = false;
          return selected.queryPermission(mode);
        },
        getDirectoryHandle: (...args) => {
          if (window.denyOutputOperation) throw new DOMException('getDirectoryHandle denied', 'NotAllowedError');
          return selected.getDirectoryHandle(...args);
        },
      };
    };
    window.setValue = (field, value) => {
      field.value = value;
      field.dispatchEvent(new Event('input', {bubbles:true}));
    };
    document.querySelector('#choose').click();
  })()`);

  await poll(() => evaluate("document.querySelector('#folder').textContent === 'input'"));
  await evaluate(`(() => {
    document.querySelector('#encoding').value = 'shift_jis';
    const [before, after] = document.querySelectorAll('#rules textarea');
    setValue(before, 'あ'); setValue(after, 'い');
    document.querySelector('#add').click();
    const row = document.querySelector('#rules').lastElementChild;
    setValue(row.querySelector('select'), 'names');
    const [nameBefore, nameAfter] = row.querySelectorAll('textarea');
    setValue(nameBefore, 'raw'); setValue(nameAfter, 'clean');
    document.querySelector('#preview').click();
  })()`);
  const status = () => evaluate("document.querySelector('#status').textContent");
  const waitFor = name => poll(async () => findStatus[name].test(await status()));
  const previewed = () => waitFor("preview");
  await previewed();
  assert.deepEqual(await evaluate("Array.from(document.querySelector('#resultRows').rows, row => Array.from(row.cells, cell => cell.textContent))"),
    [["raw.CSV", "clean.CSV", "1", "1"], ["unicode.csv", "unicode.csv", "1", "0"]]);
  await evaluate("window.dismissPicker = true; document.querySelector('#save').click()");
  await poll(() => evaluate("!document.querySelector('#save').disabled"));
  assert.deepEqual(await evaluate("list(outDir)"), []);
  await evaluate("window.dismissPicker = false; window.denyOutput = true; document.querySelector('#save').click()");
  await waitFor("permission");
  assert.equal(await evaluate("document.querySelector('#save').disabled"), false);
  assert.equal(await evaluate("document.querySelector('#destination').textContent"), destinationLabel + " output");
  assert.deepEqual(await evaluate("list(outDir)"), []);
  await evaluate("window.grantOnRequest = true; window.denyOutputOperation = true; document.querySelector('#save').click()");
  await waitFor("permission");
  assert.equal(await evaluate("document.querySelector('#save').disabled"), false);
  assert.deepEqual(await evaluate("list(outDir)"), []);
  await evaluate("window.denyOutputOperation = false; document.querySelector('#save').click()");
  await waitFor("saved");
  assert.equal(await evaluate("outputPicks"), 2); // One cancelled selection and one successful selection.
  assert.equal(await evaluate("writeRequests"), 2); // Permission requests reuse the same directory.
  assert.deepEqual(await evaluate("(async () => read(await outDir.getDirectoryHandle((await list(outDir))[0]), 'clean.CSV'))()"),
    [0x87, 0x40, 0x2c, 0x82, 0xa2, 0x0d, 0x0a]);
  assert.deepEqual(await evaluate("(async () => read(await outDir.getDirectoryHandle((await list(outDir))[0]), 'unicode.csv'))()"),
    Array.from(Buffer.from("\uFEFFい,1.00\r\n")));
  assert.deepEqual(await evaluate("read(inDir, 'raw.CSV')"), [0x87, 0x40, 0x2c, 0x82, 0xa0, 0x0d, 0x0a]);

  await evaluate("document.querySelector('#preview').click()");
  await previewed();
  await evaluate("(async () => {await put(inDir, 'raw.CSV', '追加'); document.querySelector('#save').click()})()");
  await waitFor("inputChanged");
  assert.equal((await evaluate("list(outDir)")).length, 1);
  await evaluate(`(async () => {
    await put(inDir, 'raw.CSV', Uint8Array.of(0x82,0xa0));
    setValue(document.querySelectorAll('#rules textarea')[1], '😀');
    document.querySelector('#preview').click();
  })()`);
  await waitFor("invalidEncoding");

  await evaluate(`(async () => {
    await put(inDir, 'large.csv', 'X'.repeat(24 * 1024 * 1024));
    const [before, after] = document.querySelectorAll('#rules textarea');
    setValue(before, 'X'); setValue(after, 'YZ');
    document.querySelector('#preview').click();
    document.querySelector('#cancel').click();
  })()`);
  await waitFor("canceled");
  assert.equal(await evaluate("document.querySelector('#save').disabled"), true);

  await evaluate(`(async () => {
    await put(inDir, 'large.csv', 'X'.repeat(4 * 1024 * 1024));
    window.priorOutput = (await list(outDir))[0];
    document.querySelector('#preview').click();
  })()`);
  await previewed();
  await evaluate("document.querySelector('#save').click()");
  const stoppedFolder = await poll(() => evaluate(`(async () => {
    const folder = (await list(outDir)).find(name => name !== priorOutput);
    if (!folder || !(await list(await outDir.getDirectoryHandle(folder))).includes('large.csv')) return;
    document.querySelector('#cancel').click();
    return folder;
  })()`));
  await waitFor("canceledSave");
  assert.deepEqual(await evaluate(`(async () => list(await outDir.getDirectoryHandle(${JSON.stringify(stoppedFolder)})))()`), []);
  assert.equal(await evaluate("outputPicks"), 2);
  await evaluate(`(async () => {
    window.alternateOutput = await (await navigator.storage.getDirectory()).getDirectoryHandle('second-output', {create:true});
    document.querySelector('#changeDestination').click();
  })()`);
  await poll(() => evaluate(`document.querySelector('#destination').textContent === ${JSON.stringify(destinationLabel + " second-output")}`));
  assert.equal(await evaluate("outputPicks"), 3);
  assert.deepEqual(await evaluate("list(alternateOutput)"), []);
  console.log("Local HTML, Blob worker, preview, CP932/UTF-8 save, permission denied and retry, input changes, errors and cancellation OK");
}

async function largeBrowserTest({ evaluate }) {
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    window.largeInput = await root.getDirectoryHandle('large-input', {create:true});
    window.largeOutput = await root.getDirectoryHandle('large-output', {create:true});
    const line = 'SENSOR_OLD,1.00,2026-01-01\\r\\n';
    const block = line + 'a'.repeat(1000000 - line.length - 2) + '\\r\\n';
    const bytes = new TextEncoder().encode(block);
    for (let index = 0; index < 10; index++) {
      const handle = await largeInput.getFileHandle('input-' + index + '.csv', {create:true});
      const stream = await handle.createWritable();
      for (let offset = 0; offset < 500; offset++) await stream.write(bytes);
      await stream.close();
    }
    window.expectedBlock = new TextEncoder().encode(block.replace('SENSOR_OLD', 'SENSOR_END'));
  })()`);
  console.log("Browser OPFS: 500 MB × 10 files generated");
  const preview = await evaluate(`(async () => {
    const started = performance.now();
    const rules = {body: [['SENSOR_OLD','SENSOR_NEW'],['SENSOR_NEW,','SENSOR_END,']], names: []};
    const message = await run({type:'preview', source:largeInput, rules, encoding:'utf-8'}, 'プレビュー');
    if (message.type === 'failure') throw new Error(message.message);
    window.largePlan = message.result;
    return {ms: performance.now() - started, counts: largePlan.files.map(file => file.bodyCount)};
  })()`);
  assert.deepEqual(preview.counts, Array(10).fill(1000));
  console.log(`Browser OPFS Preview: ${(preview.ms / 1000).toFixed(2)} s`);
  const result = await evaluate(`(async () => {
    const started = performance.now();
    const message = await run({type:'save', source:largeInput, parent:largeOutput, plan:largePlan}, '保存');
    if (message.type === 'failure') throw new Error(message.message);
    return {ms: performance.now() - started, completed: message.result.completed};
  })()`);
  assert.equal(result.completed, 10);
  console.log(`Browser OPFS Save: ${(result.ms / 1000).toFixed(2)} s`);
  const sizes = await evaluate(`(async () => {
    const dest = await largeOutput.getDirectoryHandle((await list(largeOutput))[0]);
    const sizes = [];
    for await (const handle of dest.values()) {
      const file = await handle.getFile();
      let checked = 0;
      let offset = 0;
      for await (const chunk of file.stream()) {
        for (let index = 0; index < chunk.length; index++) {
          if (chunk[index] !== expectedBlock[offset++]) throw new Error(handle.name + ': byte mismatch');
          if (offset === expectedBlock.length) offset = 0;
        }
        checked += chunk.length;
      }
      sizes.push(checked);
    }
    return sizes;
  })()`);
  assert.deepEqual(sizes, Array(10).fill(500_000_000));
  console.log("All 10 browser outputs verified byte for byte");
}

async function main() {
  const args = process.argv.slice(2);
  const english = args.includes("--en-US");
  const filename = english ? "csv-replace.en-US.html" : "csv-replace.html";
  const edge = args.find(arg => arg !== "--large" && arg !== "--en-US") || join(process.env["ProgramFiles(x86)"], "Microsoft", "Edge", "Application", "msedge.exe");
  const parent = tmpdir();
  const standalone = await readFile(resolve(__dirname, "..", filename));
  const profile = await mkdtemp(join(parent, "csv-edge-test-"));
  const distribution = join(profile, "distribution");
  await mkdir(distribution);
  const standalonePath = join(distribution, filename);
  await writeFile(standalonePath, standalone);
  // OPFS is unavailable from file: URLs. Use loopback for tests that inject picker results.
  const server = createServer((request, response) => {
    if (request.url !== "/csv-replace.html") {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(standalone);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const browser = spawn(edge, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
  { windowsHide: true, stdio: "ignore" });
  let launchError;
  browser.on("error", error => { launchError = error; });
  let page;
  let browserTarget;
  try {
    const port = await poll(async () => {
      if (launchError) throw launchError;
      try {
        const [value] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
        return value.trim();
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "EBUSY") throw error;
      }
    });
    const base = `http://127.0.0.1:${port}`;
    const info = await (await fetch(`${base}/json/version`)).json();
    console.log(info.Browser);
    browserTarget = await connect(info.webSocketDebuggerUrl);
    const pages = await (await fetch(`${base}/json/list`)).json();
    page = await connect(pages.find(entry => entry.type === "page").webSocketDebuggerUrl);
    await browserTest(page, `http://127.0.0.1:${server.address().port}`, standalonePath, english);
    if (args.includes("--large")) await largeBrowserTest(page);
  } finally {
    server.close();
    if (browserTarget) {
      await Promise.race([browserTarget.send("Browser.close").catch(() => {}), wait(1000)]);
      browserTarget.socket.close();
    }
    page?.socket.close();
    if (browser.exitCode === null) browser.kill();
    assert.equal(resolve(profile, ".."), resolve(parent));
    try {
      await rm(profile, { recursive: true, maxRetries: 8, retryDelay: 200 });
    } catch (error) {
      console.error(`一時プロファイルを削除できませんでした: ${error.message}`);
      process.exitCode = 1;
    }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
