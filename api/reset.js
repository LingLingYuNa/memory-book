const {
  verifyAdminRequest,
  readDefaultBook,
  writePublishedBook,
  sendJson,
} = require("./_lib");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  if (!verifyAdminRequest(req)) {
    return sendJson(res, 401, { error: "尚未登入或後臺密碼錯誤" });
  }
  try {
    const def = readDefaultBook();
    def.updatedAt = new Date().toISOString();
    const saved = await writePublishedBook(def);
    return sendJson(res, 200, { ok: true, data: saved });
  } catch (err) {
    return sendJson(res, 500, { error: err.message || "還原預設書本失敗" });
  }
};
