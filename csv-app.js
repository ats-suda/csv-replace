"use strict";

const get = id => document.getElementById(id);
const supported = Boolean(window.showDirectoryPicker && window.Worker && typeof createCsvEngine === "function" &&
  typeof runCsvWorker === "function");
let source;
let destination;
let plan;
let busy = false;
let activeWorker;

function updateControls() {
  for (const control of document.querySelectorAll("button,select,textarea")) {
    if (control.id !== "cancel") control.disabled = busy || !supported;
  }
  get("save").disabled = busy || !plan || !supported;
  get("save").textContent = destination ? "この保存先に保存" : "保存先を選んで実行";
  get("changeDestination").hidden = !destination;
  get("destination").hidden = !destination;
  get("destination").textContent = destination ? `保存先 ${destination.name}` : "";
  get("cancel").hidden = !activeWorker;
}

function resetPreview() {
  plan = undefined;
  get("results").hidden = true;
  get("resultRows").replaceChildren();
  get("status").textContent = "";
  updateControls();
}

function addRule() {
  const row = get("ruleTemplate").content.firstElementChild.cloneNode(true);
  row.querySelector("button").onclick = () => {
    row.remove();
    resetPreview();
    (get("rules").querySelector("textarea") ?? get("add")).focus();
  };
  get("rules").append(row);
  resetPreview();
  return row;
}

function readRules() {
  const rules = { body: [], names: [] };
  for (const row of get("rules").children) {
    const [before, after] = row.querySelectorAll("textarea");
    if (before.value) rules[row.querySelector("select").value].push([before.value, after.value]);
  }
  return rules;
}

function showResult(files) {
  const rows = files.map(file => {
    const row = document.createElement("tr");
    for (const value of [file.original, file.name, file.bodyCount, file.nameCount]) {
      row.insertCell().textContent = typeof value === "number" ? value.toLocaleString("ja-JP") : value;
    }
    return row;
  });
  get("resultRows").replaceChildren(...rows);
  get("results").hidden = false;
  get("status").textContent = `${files.length} ファイルを出力予定です。`;
}

function showProgress(data, label) {
  const bar = get("progress");
  if (data.total) bar.value = data.bytes / data.total;
  else if (data.count) bar.value = data.done / data.count;
  else bar.removeAttribute("value");
  const percent = data.total ? ` · 入力 ${Math.floor(100 * data.bytes / data.total)}%` : "";
  const files = data.count ? ` ${data.done} / ${data.count} 件完了` : "";
  get("progressText").textContent = `${label}${files}${percent}${data.name ? ` · ${data.name}` : ""}`;
}

async function requireAbsent(directory, name, method) {
  try {
    await directory[method](name);
  } catch (error) {
    if (error.name === "NotFoundError") return;
    if (error.name !== "TypeMismatchError") throw error;
  }
  throw new Error(`保存先に同名の項目が存在します（${name}）`);
}

function createSaveTarget(parent) {
  let directory;
  let fileName;
  let stream;

  async function discard() {
    if (stream) await stream.abort().catch(() => {});
    stream = undefined;
    if (!fileName) return;
    try {
      await directory.removeEntry(fileName);
    } catch (error) {
      if (error.name !== "NotFoundError") throw error;
    } finally {
      fileName = undefined;
    }
  }

  return {
    async folder() {
      if (await parent.queryPermission({ mode: "readwrite" }) !== "granted") {
        throw new DOMException("保存先への書き込みが許可されていません", "NotAllowedError");
      }
      const name = "csv_" + crypto.randomUUID();
      await requireAbsent(parent, name, "getDirectoryHandle");
      directory = await parent.getDirectoryHandle(name, { create: true });
      return `${parent.name}/${name}`;
    },
    async open(name) {
      await requireAbsent(directory, name, "getFileHandle");
      const handle = await directory.getFileHandle(name, { create: true });
      fileName = name;
      stream = await handle.createWritable({ mode: "exclusive" });
    },
    write: bytes => stream.write(bytes),
    async close() {
      await stream.close();
      stream = undefined;
      fileName = undefined;
    },
    discard,
  };
}

function run(data, label) {
  // Writable handles stay in the window that obtained the user's permission.
  const { parent, ...job } = data;
  const output = parent && createSaveTarget(parent);
  const script = `"use strict";\n${createCsvEngine.toString()}\n(${runCsvWorker.toString()})();`;
  const url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
  let pendingOutput;
  return new Promise((resolve, reject) => {
    const worker = new Worker(url);
    activeWorker = worker;
    get("cancel").disabled = false;
    get("progressArea").hidden = false;
    showProgress({}, label);
    updateControls();
    worker.onmessage = ({ data: message }) => {
      if (message.type === "progress") showProgress(message, label);
      else if (message.type === "output") {
        const { action, value } = message;
        pendingOutput = (async () => {
          try {
            worker.postMessage({ type: "output-result", value: await output[action](value) });
          } catch (error) {
            worker.postMessage({ type: "output-result", error: { name: error.name, message: error.message } });
          }
        })();
      }
      else resolve(message);
    };
    worker.onerror = event => reject(new Error(event.message || "バックグラウンド処理を開始できませんでした"));
    worker.onmessageerror = () => reject(new Error("処理結果を読み取れませんでした"));
    worker.postMessage(job);
  }).finally(async () => {
    if (activeWorker) activeWorker.terminate();
    activeWorker = undefined;
    URL.revokeObjectURL(url);
    get("progressArea").hidden = true;
    updateControls();
    await pendingOutput;
    if (output) await output.discard();
  });
}

async function pick(options) {
  try {
    return await window.showDirectoryPicker(options);
  } catch (error) {
    if (error.name !== "AbortError") throw error;
    return undefined;
  }
}

async function selectDestination() {
  const selected = await pick({ id: "output", mode: "readwrite" });
  if (selected) destination = selected;
  return selected;
}

async function requestWritePermission(directory) {
  const mode = { mode: "readwrite" };
  try {
    if (await directory.queryPermission(mode) === "granted") return true;
    return await directory.requestPermission(mode) === "granted";
  } catch (error) {
    if (!["SecurityError", "NotAllowedError", "AbortError"].includes(error.name)) throw error;
    return false;
  }
}

function savePermissionMessage() {
  const retry = plan ? "『この保存先に保存』" : "プレビューしてから『この保存先に保存』";
  return `保存先に書き込めませんでした。${retry}を押し、ブラウザに確認された場合は書き込みを許可してください。許可しても続く場合は『保存先を変更』を押してください。`;
}

function describeFailure(result) {
  const location = result.currentFile ? `\n対象ファイル ${result.currentFile}` : "";
  const output = result.folder ? `\n保存済み ${result.completed} 件 · ${result.folder}` : "";
  let message = result.cancelled ? "処理を中断しました。" : result.message;
  if (result.permissionDenied) {
    message = savePermissionMessage();
  }
  get("status").textContent = `${message}${location}${output}`;
}

function bind(id, action) {
  get(id).onclick = async () => {
    if (busy) return;
    busy = true;
    updateControls();
    try {
      await action();
    } catch (error) {
      get("status").textContent = error.message;
    } finally {
      busy = false;
      updateControls();
      if (id === "preview" && plan) get("save").focus();
      else if (id === "save" && !plan) get("preview").focus();
      else get(id).focus();
    }
  };
}

addRule();
get("add").onclick = () => addRule().querySelector("textarea").focus();
get("rules").addEventListener("input", resetPreview);
get("encoding").addEventListener("change", resetPreview);
get("cancel").onclick = () => {
  activeWorker?.postMessage({ type: "cancel" });
  get("cancel").disabled = true;
  get("status").textContent = "中断しています…";
};

bind("choose", async () => {
  const selected = await pick({ id: "input", mode: "read" });
  if (!selected) return;
  source = selected;
  get("folder").textContent = source.name;
  resetPreview();
});

bind("preview", async () => {
  resetPreview();
  if (!source) throw new Error("入力フォルダを選択してください");
  const rules = readRules();
  if (!rules.body.length && !rules.names.length) throw new Error("検索文字列を入力してください");
  const response = await run({ type: "preview", source, rules, encoding: get("encoding").value }, "プレビュー中");
  if (response.type === "failure") return describeFailure(response);
  plan = response.result;
  showResult(plan.files);
});

bind("changeDestination", async () => {
  if (await selectDestination()) get("status").textContent = "保存先を変更しました。";
});

bind("save", async () => {
  if (!plan) return;
  const parent = destination ?? await selectDestination();
  if (!parent) return;
  updateControls();
  if (!await requestWritePermission(parent)) {
    get("status").textContent = savePermissionMessage();
    return;
  }
  const batch = plan;
  resetPreview();
  const response = await run({ type: "save", source, parent, plan: batch }, "保存中");
  if (response.type === "failure") {
    if (response.permissionDenied && !response.folder) {
      plan = batch;
      showResult(batch.files);
    }
    return describeFailure(response);
  }
  get("status").textContent = `${response.result.completed} 件保存しました · ${response.result.folder}`;
});

if (!supported) {
  get("status").textContent = "この環境ではフォルダを直接読み書きできません。フォルダアクセスに対応したデスクトップ版のChromeまたはEdgeで、このHTMLを開いてください。";
}
