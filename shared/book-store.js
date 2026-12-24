/**
 * Memory Book 共用資料存取層（前後台共用）
 * ------------------------------------------------------------
 * 支援兩種運行模式，系統會自動偵測並切換：
 * 1. 伺服器模式（server）：透過 server.js 的 REST API 讀寫，
 *    資料真實寫入磁碟（data/book-data.json 與 uploads/），多裝置即時同步。
 * 2. 本機離線模式（local）：未啟動伺服器（如直接雙擊開啟 HTML 或部署於靜態主機），
 *    自動使用瀏覽器 IndexedDB 保存後臺修改，同瀏覽器前後台可即時連動。
 */
(function (global) {
  const DB_NAME = "memory-book-cms-db";
  const DB_VERSION = 1;
  const STORE_NAME = "kv";
  const BOOK_KEY = "published-book";
  const SYNC_CHANNEL_NAME = "memory-book-sync-v2";
  const ADMIN_PWD_SESSION_KEY = "memory-book-admin-pwd";

  // 預設書本中繼資料（當資料缺欄位時補齊）
  const DEFAULT_META = {
    pageTitle: "My Memory Book",
    handTitle: "My Memory Book",
    topLeft: "( MEMORY )",
    topCenter: "( RECORD )",
    topRight: "( BOOK )",
    footerLeft: "CREATED BY JAYMEE",
    footerRight: "©2026",
    coverHint: "click to open",
    coverImg: "assets/ui/default-cover.png",
    bgImg: "assets/ui/wood-bg.jpg",
    // 背景進階編輯設定（完全向下相容既有雲端資料）
    bgType: "image",          // "image" | "color" | "gradient"
    bgFit: "cover",           // "cover" | "contain" | "repeat"
    bgColor: "#dfd0b8",
    bgGradFrom: "#f2e7d5",
    bgGradTo: "#cbb494",
    bgGradAngle: 155,
    bgBlur: 0,                // 0 ~ 20 (px)
    bgBrightness: 100,        // 40 ~ 130 (%)
    bgOverlayColor: "#241c14",
    bgOverlayOpacity: 0,      // 0 ~ 70 (%)
    textColor: "#3a2f22",     // 頁首、頁尾、頁碼與手寫大標題顏色
    showHandTitle: true,
    defaultStampImg: "assets/ui/default-stamp.jpg",
  };

  let detectedEnv = null; // { mode: "vercel-blob"|"vercel-readonly"|"server"|"local", writable: bool, authRequired: bool }

  function getAdminPassword() {
    try {
      return global.sessionStorage.getItem(ADMIN_PWD_SESSION_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function setAdminPassword(pwd) {
    try {
      if (pwd) global.sessionStorage.setItem(ADMIN_PWD_SESSION_KEY, pwd);
      else global.sessionStorage.removeItem(ADMIN_PWD_SESSION_KEY);
    } catch (_) {}
  }

  function buildAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const pwd = getAdminPassword();
    if (pwd) headers["x-admin-password"] = pwd;
    return headers;
  }

  /** 建立一個空白單頁物件 */
  function createBlankPage() {
    return { img: null, caption: "" };
  }

  /** 建立一個新的空白跨頁（包含左右兩頁） */
  function createBlankSpread(defaultStampImg) {
    return [
      {
        img: null,
        caption: "",
        layout: "double",
        spanImg: null,
        spanW: 1172,
        spanH: 879,
        bg: defaultStampImg || DEFAULT_META.defaultStampImg,
      },
      createBlankPage(),
    ];
  }

  /** 深拷貝純資料物件 */
  function cloneData(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  /** 取得從 data/book-data.js 載入的內建預設書本 */
  function getEmbeddedDefault() {
    if (global.MEMORY_BOOK_DATA) {
      return normalizeBook(cloneData(global.MEMORY_BOOK_DATA));
    }
    return normalizeBook({
      version: 2,
      updatedAt: new Date().toISOString(),
      meta: { ...DEFAULT_META },
      spread: 0,
      pages: createBlankSpread(DEFAULT_META.defaultStampImg),
    });
  }

  /** 資料結構標準化與防呆，確保頁數為偶數且中繼欄位齊全 */
  function normalizeBook(raw) {
    const data = raw && typeof raw === "object" ? raw : {};
    const meta = { ...DEFAULT_META, ...(data.meta || {}) };
    let pages = Array.isArray(data.pages) ? data.pages : [];
    if (!pages.length) {
      pages = createBlankSpread(meta.defaultStampImg);
    }
    if (pages.length % 2 !== 0) {
      pages.push(createBlankPage());
    }
    // 確保每個左頁都有合理預設值
    for (let i = 0; i < pages.length; i += 2) {
      const lp = pages[i] || createBlankPage();
      const rp = pages[i + 1] || createBlankPage();
      if (lp.layout !== "double" && lp.layout !== "single") {
        lp.layout = lp.spanImg ? "double" : "single";
      }
      if (typeof lp.caption !== "string") lp.caption = "";
      if (typeof rp.caption !== "string") rp.caption = "";
      if (!lp.bg) lp.bg = meta.defaultStampImg;
      pages[i] = lp;
      pages[i + 1] = rp;
    }
    const spreadCount = Math.max(1, Math.ceil(pages.length / 2));
    const spread =
      typeof data.spread === "number" && data.spread >= 0 && data.spread < spreadCount
        ? data.spread
        : 0;

    return {
      version: 2,
      updatedAt: data.updatedAt || new Date().toISOString(),
      meta,
      spread,
      pages,
    };
  }

  // ===== IndexedDB 簡易封裝（用於本機離線模式儲存大型圖片資料）=====
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error("此瀏覽器不支援 IndexedDB"));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbSet(key, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function idbDelete(key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  // ===== 偵測執行環境（Vercel Blob / 本機伺服器 / 本機離線模式）=====
  async function detectEnv(force = false) {
    if (detectedEnv && !force) return detectedEnv;
    if (global.location && global.location.protocol === "file:") {
      detectedEnv = { mode: "local", writable: false, authRequired: false };
      return detectedEnv;
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3000);
      const res = await fetch("/api/health?t=" + Date.now(), {
        method: "GET",
        cache: "no-store",
        signal: controller.signal,
      });
      clearTimeout(timer);
      if (res.ok) {
        const info = await res.json();
        if (info && info.ok) {
          detectedEnv = {
            mode: info.mode || "server",
            writable: info.writable !== false,
            authRequired: Boolean(info.authRequired),
          };
          return detectedEnv;
        }
      }
    } catch (_) {
      // 無法連上 API，自動改用本機 IndexedDB 模式
    }
    detectedEnv = { mode: "local", writable: false, authRequired: false };
    return detectedEnv;
  }

  async function detectMode(force = false) {
    const env = await detectEnv(force);
    return env.mode;
  }

  /** 向後端驗證管理員密碼並寫入 sessionStorage */
  async function verifyAdminPassword(password) {
    const res = await fetch("/api/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ password }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || !json.ok) {
      throw new Error(json.error || "後臺密碼不正確");
    }
    setAdminPassword(password);
    return true;
  }

  function isCloudOrServerMode(env) {
    return env.mode === "server" || env.mode === "vercel-blob" || env.mode === "vercel-readonly";
  }

  /** 載入目前發佈中的書本資料（在雲端／伺服器模式下平行請求 health 與 book，減少首次開啟等待時間） */
  async function loadBook() {
    const isHttp = global.location && global.location.protocol !== "file:";
    if (isHttp) {
      // 同時發送環境偵測與讀取最新書本，省去一次串行網路延遲
      const [env, bookJson] = await Promise.all([
        detectEnv(),
        fetch("/api/book?t=" + Date.now(), { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null),
      ]);

      if (isCloudOrServerMode(env) && bookJson) {
        if (env.mode === "vercel-readonly") {
          try {
            const localDraft = await idbGet(BOOK_KEY);
            if (localDraft) {
              return { mode: env.mode, env, data: normalizeBook(localDraft) };
            }
          } catch (_) {}
        }
        return { mode: env.mode, env, data: normalizeBook(bookJson) };
      }

      // 若無雲端 API，嘗試 IndexedDB 或靜態 book-data.json
      try {
        const saved = await idbGet(BOOK_KEY);
        if (saved) return { mode: env.mode, env, data: normalizeBook(saved) };
      } catch (err) {
        console.warn("讀取本機 IndexedDB 失敗：", err);
      }

      try {
        const res = await fetch("data/book-data.json?t=" + Date.now(), { cache: "no-store" });
        if (res.ok) {
          const json = await res.json();
          return { mode: env.mode, env, data: normalizeBook(json) };
        }
      } catch (_) {}

      return { mode: env.mode, env, data: getEmbeddedDefault() };
    }

    // file:// 純本機離線開啟
    const env = await detectEnv();
    try {
      const saved = await idbGet(BOOK_KEY);
      if (saved) return { mode: env.mode, env, data: normalizeBook(saved) };
    } catch (err) {
      console.warn("讀取本機 IndexedDB 失敗：", err);
    }
    return { mode: env.mode, env, data: getEmbeddedDefault() };
  }

  /** 將已為 DataURL 的圖片字串直接上傳至伺服器/Vercel Blob，回傳輕量 URL */
  async function uploadDataUrl(dataUrl, filename = "image.webp") {
    const res = await fetch("/api/upload", {
      method: "POST",
      headers: buildAuthHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ filename, dataUrl }),
    });
    if (res.status === 401) {
      setAdminPassword("");
      const err = new Error("請先輸入正確的後臺密碼");
      err.code = "UNAUTHORIZED";
      throw err;
    }
    if (res.status === 413) {
      throw new Error("單張圖片超過雲端上傳上限（4MB），請開啟自動壓縮後重新上傳該張圖片");
    }
    if (!res.ok) {
      const errJson = await res.json().catch(() => null);
      throw new Error((errJson && errJson.error) || `圖片上傳失敗 (${res.status})`);
    }
    const uploaded = await res.json();
    return uploaded.url;
  }

  /**
   * 發佈前掃描整本書：若仍有內嵌 DataURL 圖片（例如從 JSON 備份還原或離線暫存），
   * 自動逐張上傳至雲端/伺服器並替換為短 URL，避免 PUT /api/book 超過 Vercel 4.5MB 請求上限。
   */
  async function migrateEmbeddedImages(cleanBook, onProgress) {
    const tasks = [];
    const collect = (holder, key, name) => {
      if (holder && typeof holder[key] === "string" && holder[key].startsWith("data:image/")) {
        tasks.push({ holder, key, name });
      }
    };
    collect(cleanBook.meta, "coverImg", "cover.webp");
    collect(cleanBook.meta, "bgImg", "background.webp");
    collect(cleanBook.meta, "defaultStampImg", "default-stamp.webp");
    cleanBook.pages.forEach((p, idx) => {
      const sp = Math.floor(idx / 2) + 1;
      collect(p, "spanImg", `page${sp}.webp`);
      collect(p, "img", `page${sp}-${idx % 2 === 0 ? "left" : "right"}.webp`);
      collect(p, "bg", `picture${sp}.webp`);
    });
    if (!tasks.length) return 0;

    // 同一張重複 DataURL 只上傳一次
    const cache = new Map();
    for (let i = 0; i < tasks.length; i++) {
      const t = tasks[i];
      if (typeof onProgress === "function") {
        onProgress(i + 1, tasks.length);
      }
      const raw = t.holder[t.key];
      if (cache.has(raw)) {
        t.holder[t.key] = cache.get(raw);
      } else {
        const url = await uploadDataUrl(raw, t.name);
        cache.set(raw, url);
        t.holder[t.key] = url;
      }
    }
    return tasks.length;
  }

  /** 儲存並發佈書本資料（後臺編輯端呼叫） */
  async function saveBook(bookData, options = {}) {
    const clean = normalizeBook(cloneData(bookData));
    clean.updatedAt = new Date().toISOString();
    const env = await detectEnv();

    if ((env.mode === "server" || env.mode === "vercel-blob") && env.writable) {
      // 若有內嵌 DataURL（例如從備份 JSON 匯入），先自動逐張搬上雲端儲存
      await migrateEmbeddedImages(clean, options.onUploadProgress);

      const res = await fetch("/api/book", {
        method: "PUT",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(clean),
      });
      if (res.status === 401) {
        setAdminPassword("");
        const err = new Error("請先輸入正確的後臺密碼");
        err.code = "UNAUTHORIZED";
        throw err;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && errJson.error) || `伺服器儲存失敗 (${res.status})`);
      }
      const saved = await res.json();
      notifySync("published", clean.updatedAt);
      return { mode: env.mode, env, data: normalizeBook(saved.data || clean) };
    }

    // 本機模式或尚未連結 Vercel Blob：寫入 IndexedDB
    await idbSet(BOOK_KEY, clean);
    notifySync("published", clean.updatedAt);
    return { mode: env.mode, env, data: clean };
  }

  /** 還原回初始預設範本 */
  async function resetBook() {
    const env = await detectEnv();
    if ((env.mode === "server" || env.mode === "vercel-blob") && env.writable) {
      const res = await fetch("/api/reset", {
        method: "POST",
        headers: buildAuthHeaders(),
      });
      if (res.status === 401) {
        setAdminPassword("");
        const err = new Error("請先輸入正確的後臺密碼");
        err.code = "UNAUTHORIZED";
        throw err;
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && errJson.error) || `伺服器還原失敗 (${res.status})`);
      }
      const json = await res.json();
      notifySync("reset", new Date().toISOString());
      return { mode: env.mode, env, data: normalizeBook(json.data) };
    }

    await idbDelete(BOOK_KEY);
    const def = getEmbeddedDefault();
    notifySync("reset", def.updatedAt);
    return { mode: env.mode, env, data: def };
  }

  /** 將檔案讀成 DataURL */
  function readFileAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error || new Error("讀取檔案失敗"));
      reader.readAsDataURL(file);
    });
  }

  /** 取得圖片自然寬高（用於跨頁雙面精準裁切計算） */
  function getImageDims(src) {
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => resolve({ w: im.naturalWidth || 1172, h: im.naturalHeight || 879 });
      im.onerror = () => resolve({ w: 1172, h: 879 });
      im.src = src;
    });
  }

  // ===== 圖片自動壓縮設定（依用途自動套用合理解析度上限）=====
  const COMPRESS_PRESETS = {
    balanced: { label: "標準畫質（推薦）", quality: 0.84, maxSide: { spread: 2000, page: 1400, cover: 1400, stamp: 900, bg: 2000 } },
    high:     { label: "高畫質保留",       quality: 0.92, maxSide: { spread: 2600, page: 1800, cover: 1800, stamp: 1200, bg: 2600 } },
    compact:  { label: "極致輕量",         quality: 0.75, maxSide: { spread: 1400, page: 1000, cover: 1000, stamp: 700, bg: 1600 } },
    off:      { label: "關閉（保留原圖）", quality: 1,    maxSide: { spread: 99999, page: 99999, cover: 99999, stamp: 99999, bg: 99999 } },
  };
  const COMPRESS_PREF_KEY = "memory-book-compress-preset";

  function getCompressPreset() {
    try {
      const v = global.localStorage.getItem(COMPRESS_PREF_KEY);
      if (v && COMPRESS_PRESETS[v]) return v;
    } catch (_) {}
    return "balanced";
  }

  function setCompressPreset(presetKey) {
    if (!COMPRESS_PRESETS[presetKey]) return;
    try {
      global.localStorage.setItem(COMPRESS_PREF_KEY, presetKey);
    } catch (_) {}
  }

  /** 估算 DataURL 實際對應的位元組大小 */
  function dataUrlBytes(dataUrl) {
    const idx = dataUrl.indexOf(",");
    if (idx < 0) return dataUrl.length;
    const b64 = dataUrl.slice(idx + 1);
    const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
    return Math.max(0, Math.floor((b64.length * 3) / 4) - pad);
  }

  /** 格式化檔案大小字串（如 3.4 MB / 218 KB） */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  let webpSupportedCache = null;
  function supportsWebpEncode() {
    if (webpSupportedCache !== null) return webpSupportedCache;
    try {
      const c = global.document.createElement("canvas");
      c.width = 2;
      c.height = 2;
      webpSupportedCache = c.toDataURL("image/webp").startsWith("data:image/webp");
    } catch (_) {
      webpSupportedCache = false;
    }
    return webpSupportedCache;
  }

  /**
   * 使用瀏覽器 Canvas 自動縮圖與轉碼壓縮圖片：
   * - 自動依 role（spread / page / cover / stamp）限制最長邊尺寸
   * - 優先轉為 WebP（支援透明背景且壓縮率高），不支援時自動降級為 JPEG
   * - 若為 GIF 動圖、SVG，或壓縮後反而變大，則自動保留原檔
   */
  async function compressImage(file, options = {}) {
    const role = options.role || "spread";
    const presetKey = options.preset || getCompressPreset();
    const preset = COMPRESS_PRESETS[presetKey] || COMPRESS_PRESETS.balanced;

    const origDataUrl = await readFileAsDataURL(file);
    const origDims = await getImageDims(origDataUrl);
    const origBytes = file.size || dataUrlBytes(origDataUrl);

    // 關閉壓縮、或是 GIF / SVG 直接保留原檔
    const skipTypes = ["image/gif", "image/svg+xml"];
    if (presetKey === "off" || skipTypes.includes((file.type || "").toLowerCase())) {
      return {
        dataUrl: origDataUrl,
        w: origDims.w,
        h: origDims.h,
        origBytes,
        finalBytes: origBytes,
        compressed: false,
      };
    }

    const maxSide = (preset.maxSide && preset.maxSide[role]) || 2000;
    const longest = Math.max(origDims.w, origDims.h);
    const scale = longest > maxSide ? maxSide / longest : 1;
    const targetW = Math.max(1, Math.round(origDims.w * scale));
    const targetH = Math.max(1, Math.round(origDims.h * scale));

    // 載入 Image 並繪製到離屏 Canvas
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error("圖片解碼失敗"));
      im.src = origDataUrl;
    });

    const canvas = global.document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const useWebp = supportsWebpEncode();
    const targetMime = useWebp ? "image/webp" : "image/jpeg";

    // 若降級為不支援透明的 JPEG，先墊一層暖紙底色避免透明變黑底
    if (!useWebp) {
      ctx.fillStyle = "#f2f1ef";
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(img, 0, 0, targetW, targetH);

    const outDataUrl = canvas.toDataURL(targetMime, preset.quality);
    const finalBytes = dataUrlBytes(outDataUrl);

    // 防反向變大保護：如果尺寸沒縮小且檔案沒變小，保留原檔
    if (scale === 1 && finalBytes >= origBytes) {
      return {
        dataUrl: origDataUrl,
        w: origDims.w,
        h: origDims.h,
        origBytes,
        finalBytes: origBytes,
        compressed: false,
      };
    }

    return {
      dataUrl: outDataUrl,
      w: targetW,
      h: targetH,
      origBytes,
      finalBytes,
      compressed: true,
    };
  }

  /**
   * 上傳圖片（內建自動壓縮）：
   * - Vercel Blob / 本機伺服器模式：壓縮後傳送至 /api/upload，回傳永久 URL
   * - 本機離線模式：壓縮後直接回傳 DataURL（存入 IndexedDB）
   */
  async function uploadImage(file, options = {}) {
    const result = await compressImage(file, options);
    const env = await detectEnv();

    if ((env.mode === "server" || env.mode === "vercel-blob") && env.writable) {
      const res = await fetch("/api/upload", {
        method: "POST",
        headers: buildAuthHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          filename: file.name || "image.webp",
          dataUrl: result.dataUrl,
        }),
      });
      if (res.status === 401) {
        setAdminPassword("");
        const err = new Error("請先輸入正確的後臺密碼");
        err.code = "UNAUTHORIZED";
        throw err;
      }
      if (res.status === 413) {
        throw new Error("單張圖片超過雲端上傳上限（4MB），請開啟上方自動壓縮功能再試");
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && errJson.error) || `圖片上傳失敗 (${res.status})`);
      }
      const uploaded = await res.json();
      return {
        url: uploaded.url,
        w: result.w,
        h: result.h,
        origBytes: result.origBytes,
        finalBytes: result.finalBytes,
        compressed: result.compressed,
      };
    }

    return {
      url: result.dataUrl,
      w: result.w,
      h: result.h,
      origBytes: result.origBytes,
      finalBytes: result.finalBytes,
      compressed: result.compressed,
    };
  }

  // ===== 跨分頁即時同步廣播（同瀏覽器開啟前後台時，後臺存檔前台即時更新）=====
  function notifySync(type, updatedAt) {
    try {
      if (typeof BroadcastChannel !== "undefined") {
        const ch = new BroadcastChannel(SYNC_CHANNEL_NAME);
        ch.postMessage({ type, updatedAt });
        ch.close();
      }
    } catch (_) {}
    try {
      global.localStorage.setItem("memory-book-last-sync", String(Date.now()));
    } catch (_) {}
  }

  function subscribeSync(callback) {
    let channel = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel(SYNC_CHANNEL_NAME);
        channel.onmessage = (ev) => callback(ev.data);
      }
    } catch (_) {}

    const onStorage = (ev) => {
      if (ev.key === "memory-book-last-sync") {
        callback({ type: "published", updatedAt: new Date().toISOString() });
      }
    };
    global.addEventListener("storage", onStorage);

    return () => {
      if (channel) channel.close();
      global.removeEventListener("storage", onStorage);
    };
  }

  /** 輕量查詢雲端或本機伺服器的最新發佈時間戳（用於跨裝置自動同步） */
  async function fetchRemoteUpdatedAt() {
    const env = await detectEnv();
    if (env.mode !== "vercel-blob" && env.mode !== "server") return null;
    try {
      const res = await fetch("/api/book?meta=1&t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) return null;
      const json = await res.json();
      return json && json.updatedAt ? json.updatedAt : null;
    } catch (_) {
      return null;
    }
  }

  /** 產生靜態網站發佈用的 book-data.js 檔案字串 */
  function buildStaticDataJs(bookData) {
    const clean = normalizeBook(cloneData(bookData));
    clean.updatedAt = new Date().toISOString();
    return (
      "// Memory Book 預設與發佈資料檔（將此檔覆蓋至 data/book-data.js 即可發佈靜態站點）\n" +
      "window.MEMORY_BOOK_DATA = " +
      JSON.stringify(clean, null, 2) +
      ";\n"
    );
  }

  global.MemoryBookStore = {
    DEFAULT_META,
    COMPRESS_PRESETS,
    createBlankPage,
    createBlankSpread,
    normalizeBook,
    detectEnv,
    detectMode,
    getAdminPassword,
    setAdminPassword,
    verifyAdminPassword,
    loadBook,
    saveBook,
    resetBook,
    compressImage,
    getCompressPreset,
    setCompressPreset,
    formatBytes,
    uploadImage,
    readFileAsDataURL,
    getImageDims,
    subscribeSync,
    fetchRemoteUpdatedAt,
    buildStaticDataJs,
  };
})(window);
