const { isBlobConfigured, isAuthRequired, sendJson } = require("./_lib");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { error: "Method Not Allowed" });
  }
  const hasBlob = isBlobConfigured();
  return sendJson(res, 200, {
    ok: true,
    mode: hasBlob ? "vercel-blob" : "vercel-readonly",
    writable: hasBlob,
    authRequired: isAuthRequired(),
    time: new Date().toISOString(),
  });
};
