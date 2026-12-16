"use strict";

function runCsvWorker() {
  const engine = createCsvEngine();
  const cancellation = new AbortController();
  let lastYield = performance.now();
  let lastProgress = 0;
  let folder;
  let completed = 0;
  let currentFile;
  let pendingOutput;

  function output(action, value) {
    return new Promise((resolve, reject) => {
      pendingOutput = { resolve, reject };
      postMessage({ type: "output", action, value });
    });
  }

  async function checkpoint() {
    cancellation.signal.throwIfAborted();
    if (performance.now() - lastYield >= 25) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
      cancellation.signal.throwIfAborted();
    }
  }

  function progress(bytes, total, name, done, count, force = false) {
    if (force || performance.now() - lastProgress >= 100) {
      lastProgress = performance.now();
      postMessage({ type: "progress", bytes, total, name, done, count });
    }
  }

  async function listCsv(source) {
    const entries = [];
    for await (const handle of source.values()) {
      await checkpoint();
      if (handle.kind === "file" && /\.csv$/i.test(handle.name)) entries.push(handle);
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name, "ja") || (a.name < b.name ? -1 : Number(a.name > b.name)));
  }

  async function preview(source, rules, encoding) {
    const handles = await listCsv(source);
    if (!handles.length) throw new Error("入力フォルダの直下にCSVがありません");
    const used = new Set();
    const files = [];
    for (const handle of handles) {
      await checkpoint();
      currentFile = handle.name;
      const file = await handle.getFile();
      const output = await engine.outputName(file.name, rules.names, used, checkpoint);
      files.push({ handle, original: file.name, size: file.size, modified: file.lastModified,
        name: output.name, nameCount: output.count });
    }
    const total = rules.body.length ? files.reduce((sum, file) => sum + file.size, 0) : 0;
    let bytes = 0;
    for (const [index, entry] of files.entries()) {
      await checkpoint();
      currentFile = entry.original;
      progress(bytes, total, currentFile, index, files.length, true);
      if (rules.body.length) {
        const file = await checkedFile(entry.handle, entry);
        const result = await engine.process(file, rules.body, encoding, {
          checkpoint,
          onRead(length) {
            bytes += length;
            progress(bytes, total, currentFile, index, files.length);
          },
        });
        await checkedFile(entry.handle, entry);
        entry.bodyCount = result.count;
        entry.encoding = result.encoding;
      } else {
        entry.bodyCount = 0;
      }
    }
    return { files, rules: rules.body, encoding };
  }

  function changedInput() {
    return new Error("プレビュー後に入力が変更されました。プレビューをやり直してください");
  }

  async function checkedFile(handle, entry) {
    let file;
    try {
      file = await handle.getFile();
    } catch (error) {
      if (error.name === "NotFoundError") throw changedInput();
      throw error;
    }
    if (file.name !== entry.original || file.size !== entry.size || file.lastModified !== entry.modified) {
      throw changedInput();
    }
    return file;
  }

  async function save(source, plan) {
    const handles = await listCsv(source);
    const expected = new Map(plan.files.map(file => [file.original, file]));
    if (handles.length !== expected.size) throw changedInput();
    for (const handle of handles) {
      await checkpoint();
      currentFile = handle.name;
      const entry = expected.get(handle.name);
      if (!entry || !await handle.isSameEntry(entry.handle)) throw changedInput();
      await checkedFile(handle, entry);
    }
    currentFile = undefined;
    await checkpoint();
    folder = await output("folder");
    const total = plan.files.reduce((sum, file) => sum + file.size, 0);
    let bytes = 0;
    for (const entry of plan.files) {
      currentFile = entry.original;
      await checkpoint();
      progress(bytes, total, currentFile, completed, plan.files.length, true);
      const file = await checkedFile(entry.handle, entry);
      try {
        await output("open", entry.name);
        const rules = entry.bodyCount === 0 ? [] : plan.rules;
        const result = await engine.process(file, rules, plan.encoding, {
          checkpoint,
          write: chunk => output("write", chunk),
          onRead(length) {
            bytes += length;
            progress(bytes, total, currentFile, completed, plan.files.length);
          },
        });
        await checkpoint();
        await checkedFile(entry.handle, entry);
        if (result.count !== entry.bodyCount || (rules.length && result.encoding !== entry.encoding)) throw changedInput();
        await checkpoint();
        await output("close");
      } catch (error) {
        try {
          await output("discard");
        } catch (cleanup) {
          throw new Error(`${error.message}。未完了の出力 ${entry.name} を削除できませんでした（${cleanup.message}）`);
        }
        throw error;
      }
      completed++;
    }
    return { folder, completed };
  }

  self.onmessage = async ({ data }) => {
    if (data.type === "output-result") {
      const { resolve, reject } = pendingOutput;
      pendingOutput = undefined;
      if (data.error) {
        const error = new DOMException(data.error.message, data.error.name);
        error.outputPermissionDenied = error.name === "NotAllowedError" || error.name === "SecurityError";
        reject(error);
      } else resolve(data.value);
      return;
    }
    if (data.type === "cancel") {
      cancellation.abort();
      return;
    }
    try {
      const result = data.type === "preview"
        ? await preview(data.source, data.rules, data.encoding)
        : await save(data.source, data.plan);
      postMessage({ type: "result", result });
    } catch (error) {
      postMessage({ type: "failure", message: error.message, currentFile, folder, completed,
        permissionDenied: error.outputPermissionDenied === true,
        cancelled: cancellation.signal.aborted && error.name === "AbortError" });
    }
  };
}
