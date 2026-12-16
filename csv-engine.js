"use strict";

// The factory is also loaded inside a Blob worker so the app can open from disk.
function createCsvEngine() {
  const chunkSize = 256 * 1024;
  const textChunkSize = 64 * 1024;
  const bom = Uint8Array.of(0xef, 0xbb, 0xbf);
  const utf8 = new TextEncoder();
  let cp932Codes;

  async function outputName(name, rules, used, checkpoint = () => {}) {
    const matches = rules.map(() => 0);
    const output = applyRules([name.slice(0, -4)], rules, matches, checkpoint);
    let stem = "";
    for await (const piece of output) {
      if (stem.length + piece.length > 251) throw new Error("置換後のファイル名が長すぎます");
      stem += piece;
    }
    const result = stem + name.slice(-4);
    if (!stem || result.length > 255 || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(stem) ||
        /^(con|conin\$|conout\$|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:[ ]*\.|$)/i.test(stem)) {
      throw new Error(`無効な出力名です（${result}）`);
    }
    const key = result.normalize().toLowerCase();
    if (used.has(key)) throw new Error(`出力名が重複します（${result}）`);
    used.add(key);
    return { name: result, count: sum(matches) };
  }

  function getCp932Codes() {
    if (cp932Codes) return cp932Codes;
    const decoder = new TextDecoder("shift_jis", { fatal: true });
    const codes = new Uint32Array(65536);
    function record(bytes, code) {
      try {
        const value = decoder.decode(bytes);
        if (value.length === 1 && !codes[value.charCodeAt(0)]) {
          codes[value.charCodeAt(0)] = code + 1;
        }
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
      }
    }
    for (let byte = 0; byte <= 0xff; byte++) record(Uint8Array.of(byte), byte);
    const pair = new Uint8Array(2);
    for (let lead = 0x81; lead <= 0xfc; lead++) {
      if (lead > 0x9f && lead < 0xe0) continue;
      pair[0] = lead;
      for (let trail = 0x40; trail <= 0xfc; trail++) {
        if (trail === 0x7f) continue;
        pair[1] = trail;
        record(pair, (lead << 8) | trail);
      }
    }
    cp932Codes = codes;
    return codes;
  }

  function encodeCp932(value, bytes) {
    const codes = getCp932Codes();
    let length = 0;
    for (let index = 0; index < value.length; index++) {
      const code = codes[value.charCodeAt(index)] - 1;
      if (code === -1) {
        const point = value.codePointAt(index);
        throw new Error(`CP932で保存できない文字があります（U+${point.toString(16).toUpperCase().padStart(4, "0")}）`);
      }
      if (bytes) {
        if (code > 0xff) bytes[length++] = code >> 8;
        bytes[length++] = code & 0xff;
      }
    }
    return bytes?.subarray(0, length);
  }

  async function* read(file, start, size, onRead, checkpoint) {
    for (let offset = start; offset < file.size; offset += size) {
      await checkpoint();
      const end = Math.min(offset + size, file.size);
      const bytes = new Uint8Array(await file.slice(offset, end).arrayBuffer());
      if (bytes.length !== end - offset) throw new Error("入力ファイルを最後まで読み取れませんでした");
      await checkpoint();
      onRead(bytes.length);
      yield bytes;
    }
  }

  async function* decode(bytes, encoding) {
    const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true });
    function decodeChunk(chunk, stream) {
      let text;
      try {
        text = decoder.decode(chunk, { stream });
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        throw new Error(`本文を${encoding === "utf-8" ? "UTF-8" : "CP932"}として読み取れません。文字コードを確認してください`);
      }
      if (text.includes("\0")) throw new Error("本文にNUL文字があります。UTF-16またはバイナリの可能性があります");
      return text;
    }
    for await (const chunk of bytes) yield decodeChunk(chunk, true);
    yield decodeChunk(undefined, false);
  }

  async function* replace(input, [before, after], matches, stage, checkpoint) {
    let carry = "";
    let parts = [];
    let length = 0;

    function* append(value) {
      for (let start = 0; start < value.length;) {
        const end = Math.min(value.length, start + textChunkSize - length);
        parts.push(value.slice(start, end));
        length += end - start;
        start = end;
        if (length === textChunkSize) {
          yield parts.join("");
          parts = [];
          length = 0;
        }
      }
    }

    function* consume(text, final) {
      // Starts after this boundary may need characters from the next chunk.
      const safeEnd = final ? text.length : text.length - before.length + 1;
      let cursor = 0;
      while (cursor < safeEnd) {
        const match = text.indexOf(before, cursor);
        if (match < 0 || match >= safeEnd) {
          yield* append(text.slice(cursor, safeEnd));
          cursor = safeEnd;
          break;
        }
        yield* append(text.slice(cursor, match));
        yield* append(after);
        matches[stage]++;
        cursor = match + before.length;
      }
      carry = text.slice(cursor);
    }

    for await (const text of input) {
      for (const piece of consume(carry + text, false)) {
        await checkpoint();
        yield piece;
      }
    }
    for (const piece of consume(carry, true)) {
      await checkpoint();
      yield piece;
    }
    if (length) yield parts.join("");
  }

  function sum(matches) {
    return matches.reduce((total, count) => total + count, 0);
  }

  function applyRules(input, rules, matches, checkpoint) {
    return rules.reduce((output, rule, index) => replace(output, rule, matches, index, checkpoint), input);
  }

  async function process(file, rules, encoding, options = {}) {
    const { write, onRead = () => {}, checkpoint = () => {}, size = chunkSize } = options;
    if (!rules.length) {
      if (write) {
        for await (const bytes of read(file, 0, size, onRead, checkpoint)) await write(bytes);
      }
      return { count: 0 };
    }
    await checkpoint();
    const prefix = new Uint8Array(await file.slice(0, bom.length).arrayBuffer());
    const hasBom = bom.every((byte, index) => prefix[index] === byte);
    if ((prefix[0] === 0xff && prefix[1] === 0xfe) || (prefix[0] === 0xfe && prefix[1] === 0xff)) {
      throw new Error("UTF-16のBOMを検出しました。対応する文字コードはUTF-8とCP932です");
    }
    if (hasBom) encoding = "utf-8";
    if (hasBom && write) await write(bom);
    if (hasBom) onRead(bom.length);
    const bytes = read(file, hasBom ? bom.length : 0, size, onRead, checkpoint);
    const matches = rules.map(() => 0);
    const output = applyRules(decode(bytes, encoding), rules, matches, checkpoint);
    const cp932 = encoding === "shift_jis";
    // An output chunk can end between the UTF-16 code units of an emoji.
    let highSurrogate = "";
    const encodeBuffer = cp932 && write ? new Uint8Array((textChunkSize + 1) * 2) : undefined;
    async function emit(text) {
      if (cp932) {
        const encoded = encodeCp932(text, encodeBuffer);
        if (write) await write(encoded);
      } else if (write) {
        await write(utf8.encode(text));
      }
    }
    for await (let text of output) {
      await checkpoint();
      if (!cp932 && !write) continue;
      text = highSurrogate + text;
      highSurrogate = "";
      const last = text.charCodeAt(text.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        highSurrogate = text.slice(-1);
        text = text.slice(0, -1);
      }
      if (text) await emit(text);
    }
    if (highSurrogate) await emit(highSurrogate);
    return { count: sum(matches), encoding };
  }

  return { outputName, process };
}

if (typeof module !== "undefined") module.exports = createCsvEngine;
