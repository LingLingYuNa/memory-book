const { isAuthRequired, isPasswordValid, parseJsonBody, sendJson } = require("./_lib");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  if (!isAuthRequired()) {
    return sendJson(res, 200, { ok: true, authRequired: false });
  }
  try {
    const body = await parseJsonBody(req);
    if (!isPasswordValid(body.password || "")) {
      return sendJson(res, 401, { ok: false, error: "後臺密碼不正確，請重新輸入" });
    }
    return sendJson(res, 200, { ok: true, authRequired: true });
  } catch (err) {
    return sendJson(res, 400, { ok: false, error: "請求格式錯誤：" + err.message });
  }
};
