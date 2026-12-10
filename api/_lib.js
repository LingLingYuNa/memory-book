/**
 * Vercel Serverless API 共用模組（不會暴露為對外端點）
 * ------------------------------------------------------------
 * 負責：
 * 1. 讀寫 Vercel Blob 上的書本設定 JSON 與圖片檔案
 * 2. 驗證環境變數 ADMIN_PASSWORD（若未設定則不強制登入）
 * 3. 安全讀取內建預設範本 data/default-book.json
 */
const crypto = require("crypto");

const BOOK_BLOB_PREFIX = "memory-book/book-data-";
const IMAGE_BLOB_PREFIX = "memory-book/uploads/";

const ALLOWED_IMAGE_EXT = {
  png: { ext: "png", mime: "image/png" },
  jpeg: { ext: "jpg", mime: "image/jpeg" },
  jpg: { ext: "jpg", mime: "image/jpeg" },
  webp: { ext: "webp", mime: "image/webp" },
  gif: { ext: "gif", mime: "image/gif" },
};

function isBlobConfigured() {
  // 同時支援新版 Vercel Blob OIDC（注入 BLOB_STORE_ID）與傳統 Token（BLOB_READ_WRITE_TOKEN）
  return Boolean(
    (process.env.BLOB_READ_WRITE_TOKEN && process.env.BLOB_READ_WRITE_TOKEN.trim()) ||
    (process.env.BLOB_STORE_ID && process.env.BLOB_STORE_ID.trim())
  );
}

function getAdminPassword() {
  return (process.env.ADMIN_PASSWORD || "").trim();
}

function isAuthRequired() {
  return getAdminPassword().length > 0;
}

/** 使用固定時間比對，驗證管理員密碼 */
function isPasswordValid(input) {
  const expected = getAdminPassword();
  if (!expected) return true;
  if (typeof input !== "string" || !input) return false;
  const a = Buffer.from(input, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function verifyAdminRequest(req) {
  if (!isAuthRequired()) return true;
  const headerPwd = req.headers["x-admin-password"];
  const pwd = Array.isArray(headerPwd) ? headerPwd[0] : headerPwd || "";
  return isPasswordValid(pwd);
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.end(JSON.stringify(payload));
}

/** 相容 Vercel 自動解析或原生 stream 的 JSON Body 讀取 */
async function parseJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "object") return req.body;
    if (typeof req.body === "string") return JSON.parse(req.body || "{}");
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

/** 讀取專案內建的原始預設記憶書資料（使用靜態 require 讓 Vercel 自動打包此檔） */
const EMBEDDED_DEFAULT_BOOK = require("../data/default-book.json");

function readDefaultBook() {
  return JSON.parse(JSON.stringify(EMBEDDED_DEFAULT_BOOK));
}

/** 動態載入 ESM 版 @vercel/blob，避免 CommonJS 環境報 ERR_REQUIRE_ESM */
async function getBlobSdk() {
  return await import("@vercel/blob");
}

/** 從 Vercel Blob 讀取最新發佈的書本資料；若尚未發佈或未連接 Blob 則回傳預設書本 */
async function readPublishedBook() {
  if (!isBlobConfigured()) {
    return readDefaultBook();
  }
  const { list } = await getBlobSdk();
  const { blobs } = await list({ prefix: BOOK_BLOB_PREFIX });
  if (!blobs || !blobs.length) {
    return readDefaultBook();
  }
  // 依上傳時間取最新的一份 JSON（徹底避開 CDN 舊檔快取問題）
  blobs.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
  const latest = blobs[0];
  const resp = await fetch(`${latest.url}?t=${Date.now()}`, { cache: "no-store" });
  if (!resp.ok) {
    return readDefaultBook();
  }
  return await resp.json();
}

/** 將新版本書本 JSON 寫入 Vercel Blob，並清理過期的舊 JSON 檔 */
async function writePublishedBook(bookObj) {
  if (!isBlobConfigured()) {
    throw new Error("Vercel 尚未連結 Blob Storage（請至專案 Storage 分頁建立 Blob 並連接此專案）");
  }
  const { put, list, del } = await getBlobSdk();
  const existing = await list({ prefix: BOOK_BLOB_PREFIX });
  const oldUrls = (existing.blobs || []).map((b) => b.url);

  const key = `${BOOK_BLOB_PREFIX}${Date.now()}.json`;
  const payload = JSON.stringify(bookObj, null, 2);
  await put(key, payload, {
    access: "public",
    addRandomSuffix: true,
    contentType: "application/json; charset=utf-8",
    cacheControlMaxAge: 0,
  });

  // 寫入成功後再刪除舊版本，確保資料不中斷
  if (oldUrls.length) {
    await del(oldUrls).catch(() => {});
  }
  return bookObj;
}

/** 上傳圖片（Base64 DataURL）至 Vercel Blob，回傳永久公開 CDN URL */
async function uploadImageToBlob(filename, dataUrl) {
  if (!isBlobConfigured()) {
    throw new Error("Vercel 尚未連結 Blob Storage，無法儲存上傳圖片");
  }
  if (typeof dataUrl !== "string") {
    throw new Error("缺少圖片資料");
  }
  const match = dataUrl.match(/^data:image\/([a-zA-Z0-9+.-]+);base64,(.+)$/);
  if (!match) {
    throw new Error("圖片格式不支援，請上傳 PNG / JPG / WebP / GIF");
  }
  const info = ALLOWED_IMAGE_EXT[match[1].toLowerCase()];
  if (!info) {
    throw new Error("不允許的圖片類型：" + match[1]);
  }

  const buffer = Buffer.from(match[2], "base64");
  const safeBase =
    String(filename || "img")
      .replace(/\.[^.]+$/, "")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .slice(0, 24) || "img";
  const key = `${IMAGE_BLOB_PREFIX}${Date.now()}-${safeBase}.${info.ext}`;

  const { put } = await getBlobSdk();
  const blob = await put(key, buffer, {
    access: "public",
    addRandomSuffix: true,
    contentType: info.mime,
    cacheControlMaxAge: 31536000,
  });
  return blob.url;
}

module.exports = {
  isBlobConfigured,
  isAuthRequired,
  isPasswordValid,
  verifyAdminRequest,
  sendJson,
  parseJsonBody,
  readDefaultBook,
  readPublishedBook,
  writePublishedBook,
  uploadImageToBlob,
};
