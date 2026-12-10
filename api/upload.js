const { verifyAdminRequest, parseJsonBody, uploadImageToBlob, sendJson } = require("./_lib");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  if (!verifyAdminRequest(req)) {
    return sendJson(res, 401, { error: "尚未登入或後臺密碼錯誤" });
  }
  try {
    const body = await parseJsonBody(req);
    const url = await uploadImageToBlob(body.filename, body.dataUrl);
    return sendJson(res, 200, { ok: true, url });
  } catch (err) {
    return sendJson(res, 400, { error: err.message || "圖片上傳失敗" });
  }
};
