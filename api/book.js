const {
  verifyAdminRequest,
  parseJsonBody,
  readPublishedBook,
  writePublishedBook,
  sendJson,
} = require("./_lib");

module.exports = async function handler(req, res) {
  if (req.method === "GET") {
    try {
      const data = await readPublishedBook();
      // 支援輕量版本檢查（?meta=1 只回傳 updatedAt，供跨裝置前景自動同步輪詢用）
      const isMetaOnly =
        (req.query && req.query.meta === "1") ||
        (typeof req.url === "string" && req.url.includes("meta=1"));
      if (isMetaOnly) {
        return sendJson(res, 200, { updatedAt: data.updatedAt || "" });
      }
      return sendJson(res, 200, data);
    } catch (err) {
      return sendJson(res, 500, { error: "讀取雲端書本資料失敗：" + err.message });
    }
  }

  if (req.method === "PUT") {
    if (!verifyAdminRequest(req)) {
      return sendJson(res, 401, { error: "尚未登入或後臺密碼錯誤" });
    }
    try {
      const body = await parseJsonBody(req);
      if (!body || !Array.isArray(body.pages)) {
        return sendJson(res, 400, { error: "書本資料格式不正確，缺少 pages 陣列" });
      }
      body.updatedAt = new Date().toISOString();
      const saved = await writePublishedBook(body);
      return sendJson(res, 200, { ok: true, data: saved });
    } catch (err) {
      return sendJson(res, 500, { error: err.message || "寫入雲端失敗" });
    }
  }

  return sendJson(res, 405, { error: "Method Not Allowed" });
};
