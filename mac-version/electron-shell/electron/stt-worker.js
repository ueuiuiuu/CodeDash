/**
 * Vosk STT Streaming Worker — 持久化子进程
 *
 * 协议：
 *   node stt-worker.js <modelPath>
 *
 * stdin:  length-prefixed Int16 PCM chunks（持续流入）
 *         4 bytes BE uint32 chunk_len + chunk_len bytes Int16 PCM (16kHz mono)
 * stdout: JSON lines — {"type":"partial","text":"..."} / {"type":"final","text":"..."}
 * stderr: Vosk 模型加载日志
 *
 * 由 Electron 主进程通过 child_process.spawn 调用并保持存活。
 * NODE_PATH 指向 electron-shell/node_modules 以确保找到 vosk。
 */

const vosk = require("vosk");
const fs = require("fs");

const modelPath = process.argv[2];

function fail(msg) {
  process.stdout.write(JSON.stringify({ type: "error", error: msg }) + "\n");
  process.exit(1);
}

if (!modelPath) {
  fail("Usage: node stt-worker.js <modelPath>");
}

if (!fs.existsSync(modelPath)) {
  fail("Model not found: " + modelPath);
}

// 兼容 vosk 不同版本：result() 可能返回 string 或 object
function parseResult(raw) {
  if (typeof raw === "string") return JSON.parse(raw);
  return raw;
}

function writeJSON(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

let model, rec;

try {
  model = new vosk.Model(modelPath);
  rec = new vosk.Recognizer({ model: model, sampleRate: 16000 });
  rec.setMaxAlternatives(0);
  rec.setWords(false);
} catch (e) {
  fail("Failed to init Vosk: " + (e.message || String(e)));
}

// 读取 4 字节 BE uint32
function readUInt32BE(buf, offset) {
  return (
    ((buf[offset]     << 24) >>> 0) +
    ((buf[offset + 1] << 16) >>> 0) +
    ((buf[offset + 2] << 8)  >>> 0) +
     (buf[offset + 3])
  );
}

// stdin 缓冲 — 带 framing 读取
let buf = Buffer.alloc(0);

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);

  while (buf.length >= 4) {
    const len = readUInt32BE(buf, 0);
    if (buf.length < 4 + len) break; // 数据还没到齐

    const pcm = buf.subarray(4, 4 + len);
    buf = buf.subarray(4 + len);

    try {
      const hasFinal = rec.acceptWaveform(pcm);
      const partial = parseResult(rec.partialResult());
      const partialText = partial.partial || "";

      if (hasFinal) {
        const final = parseResult(rec.result());
        const finalText = final.text || "";
        if (finalText) {
          writeJSON({ type: "final", text: finalText });
        }
        // 重置 recognizer 准备下一句
        rec.free();
        rec = new vosk.Recognizer({ model: model, sampleRate: 16000 });
        rec.setMaxAlternatives(0);
        rec.setWords(false);
      } else if (partialText) {
        writeJSON({ type: "partial", text: partialText });
      }
    } catch (e) {
      writeJSON({ type: "error", error: e.message || String(e) });
    }
  }
});

process.stdin.on("end", () => {
  // 处理剩余缓冲区
  if (buf.length > 0) {
    try {
      rec.acceptWaveform(buf);
      const final = parseResult(rec.finalResult());
      const text = final.text || "";
      if (text) {
        writeJSON({ type: "final", text });
      }
    } catch (e) {
      writeJSON({ type: "error", error: e.message || String(e) });
    }
  }

  rec.free();
  model.free();
  process.exit(0);
});

process.stdin.on("error", (err) => {
  writeJSON({ type: "error", error: "stdin error: " + err.message });
  try { rec.free(); } catch {}
  try { model.free(); } catch {}
  process.exit(1);
});