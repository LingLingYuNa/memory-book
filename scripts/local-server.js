/**
 * Memory Book 輕量級前後台伺服器（零外部依賴，原生 Node.js）
 * ------------------------------------------------------------
 * 前台展示端：http://localhost:3000/
 * 後臺編輯端：http://localhost:3000/admin
 *
 * API 端點：
 * - GET  /api/health  檢查伺服器運行狀態
 * - GET  /api/book    取得目前發佈的書本資料
 * - PUT  /api/book    儲存並發佈書本資料（同步寫入 JSON 與靜態 JS）
 * - POST /api/upload  上傳圖片並存於 uploads/ 目錄
 * - POST /api/reset   還原為原始預設書本
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const ROOT_DIR = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT_DIR, "data");
const UPLOADS_DIR = path.join(ROOT_DIR, "uploads");
const BOOK_JSON_PATH = path.join(DATA_DIR, "book-data.json");
const BOOK_JS_PATH = path.join(DATA_DIR, "book-data.js");
const DEFAULT_JSON_PATH = path.join(DATA_DIR, "default-book.json");

// 單次請求上限 50MB（方便一次匯入高解析圖片或完整備份 JSON）
const MAX_BODY_BYTES = 50 * 1024 * 1024;

// 確保必要目錄存在
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// 靜態檔案 MIME 對應表
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

// 允許上傳的圖片格式白名單
const ALLOWED_IMAGE_EXT = {
  png: "png",
  jpeg: "jpg",
  jpg: "jpg",
  webp: "webp",
  gif: "gif",
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("請求資料過大（上限 50MB）"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** 寫入 book-data.json 並同步更新可供靜態開啟的 book-data.js */
function writeBookData(bookObj) {
  const jsonStr = JSON.stringify(bookObj, null, 2);
  fs.writeFileSync(BOOK_JSON_PATH, jsonStr, "utf8");
  const jsStr =
    "// Memory Book 預設與發佈資料檔（由後臺自動同步更新）\n" +
    "window.MEMORY_BOOK_DATA = " +
    jsonStr +
    ";\n";
  fs.writeFileSync(BOOK_JS_PATH, jsStr, "utf8");
}

function readBookData() {
  if (fs.existsSync(BOOK_JSON_PATH)) {
    return JSON.parse(fs.readFileSync(BOOK_JSON_PATH, "utf8"));
  }
  if (fs.existsSync(DEFAULT_JSON_PATH)) {
    const def = JSON.parse(fs.readFileSync(DEFAULT_JSON_PATH, "utf8"));
    writeBookData(def);
    return def;
  }
  return { version: 2, updatedAt: new Date().toISOString(), meta: {}, spread: 0, pages: [] };
}

/** 處理 API 路由 */
async function handleApi(req, res, pathname) {
  if (req.method === "GET" && pathname === "/api/health") {
    return sendJson(res, 200, {
      ok: true,
      mode: "server",
      writable: true,
      authRequired: false,
      time: new Date().toISOString(),
    });
  }

  if (req.method === "POST" && pathname === "/api/auth") {
    return sendJson(res, 200, { ok: true, authRequired: false });
  }

  if (req.method === "GET" && pathname === "/api/book") {
    try {
      const data = readBookData();
      if (req.url && req.url.includes("meta=1")) {
        return sendJson(res, 200, { updatedAt: data.updatedAt || "" });
      }
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 500, { error: "讀取書本資料失敗：" + err.message });
    }
  }

  if (req.method === "PUT" && pathname === "/api/book") {
    try {
      const raw = await readRequestBody(req);
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.pages)) {
        return sendJson(res, 400, { error: "書本資料格式不正確，缺少 pages 陣列" });
      }
      parsed.updatedAt = new Date().toISOString();
      writeBookData(parsed);
      return sendJson(res, 200, { ok: true, data: parsed });
    } catch (err) {
      return sendJson(res, 400, { error: "儲存失敗：" + err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/upload") {
    try {
      const raw = await readRequestBody(req);
      const { filename, dataUrl } = JSON.parse(raw);
      if (typeof dataUrl !== "string") {
        return sendJson(res, 400, { error: "缺少圖片資料" });
      }
      const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
      if (!match) {
        return sendJson(res, 400, { error: "圖片格式不支援，請上傳 PNG / JPG / WebP / GIF" });
      }
      const mimeExt = match[1].toLowerCase();
      const safeExt = ALLOWED_IMAGE_EXT[mimeExt];
      if (!safeExt) {
        return sendJson(res, 400, { error: "不允許的圖片類型：" + mimeExt });
      }

      const safeBase = String(filename || "img")
        .replace(/\.[^.]+$/, "")
        .replace(/[^a-zA-Z0-9_-]/g, "")
        .slice(0, 24) || "img";
      const uniqueId = crypto.randomBytes(4).toString("hex");
      const outName = `${Date.now()}-${safeBase}-${uniqueId}.${safeExt}`;
      const outPath = path.join(UPLOADS_DIR, outName);

      fs.writeFileSync(outPath, Buffer.from(match[2], "base64"));
      return sendJson(res, 200, { ok: true, url: `uploads/${outName}` });
    } catch (err) {
      return sendJson(res, 400, { error: "圖片上傳失敗：" + err.message });
    }
  }

  if (req.method === "POST" && pathname === "/api/reset") {
    try {
      if (!fs.existsSync(DEFAULT_JSON_PATH)) {
        return sendJson(res, 404, { error: "找不到預設範本檔 default-book.json" });
      }
      const def = JSON.parse(fs.readFileSync(DEFAULT_JSON_PATH, "utf8"));
      def.updatedAt = new Date().toISOString();
      writeBookData(def);
      return sendJson(res, 200, { ok: true, data: def });
    } catch (err) {
      return sendJson(res, 500, { error: "還原預設失敗：" + err.message });
    }
  }

  return sendJson(res, 404, { error: "找不到對應的 API 路徑" });
}

/** 處理靜態檔案請求（防止路徑遍歷攻擊） */
function serveStatic(req, res, pathname) {
  let reqPath = pathname;
  if (reqPath === "/" || reqPath === "/viewer") reqPath = "/index.html";
  if (reqPath === "/admin" || reqPath === "/admin/") reqPath = "/admin.html";

  // 禁止存取伺服器原始碼或私密設定
  if (
    reqPath.startsWith("/scripts/") ||
    reqPath.startsWith("/api/") ||
    reqPath === "/package.json" ||
    reqPath === "/vercel.json" ||
    reqPath === "/start.bat"
  ) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden");
  }

  const decoded = decodeURIComponent(reqPath).replace(/^\/+/, "");
  const fullPath = path.resolve(ROOT_DIR, decoded);

  // 確保目標檔案在專案根目錄內
  if (!fullPath.startsWith(ROOT_DIR)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("Forbidden");
  }

  fs.stat(fullPath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not Found");
    }

    const ext = path.extname(fullPath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    // 圖片資源可短期快取，HTML / JSON / JS 則避免舊快取干擾
    const cacheControl =
      ext === ".html" || ext === ".json" || ext === ".js" || ext === ".css"
        ? "no-cache"
        : "public, max-age=3600";

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Cache-Control": cacheControl,
    });
    fs.createReadStream(fullPath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
  const pathname = urlObj.pathname;

  if (pathname.startsWith("/api/")) {
    handleApi(req, res, pathname);
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method Not Allowed");
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  console.log("==================================================");
  console.log("  Memory Book 雙端系統已啟動！");
  console.log(`  前台展示端：http://localhost:${PORT}/`);
  console.log(`  後臺編輯端：http://localhost:${PORT}/admin`);
  console.log("==================================================");
});
