/**
 * 三端共享图片媒体资产引用助手：
 * 将本地上传/拖拽/粘贴的 data:image/... 自动落盘到服务端 /api/uploads（带 SHA-256 去重），
 * 返回轻量化短链接 /api/uploads/{id}，彻底消除配置 JSON、本地草稿与撤销栈中的数 MB Base64 膨胀；
 * 若离线或接口异常则自动静默回退原 dataUrl，保证编辑永不中断。
 */

import { api } from "./api.js";

const _memUploadCache = new Map();

function quickSig(str) {
  const len = str.length;
  return `${len}:${str.slice(0, 64)}:${str.slice(Math.floor(len / 2), Math.floor(len / 2) + 32)}:${str.slice(-48)}`;
}

/**
 * 将 data:image/... 转为服务端去重短链接 /api/uploads/{id}
 * @param {string} dataUrl
 * @param {string} [filename]
 * @returns {Promise<string>}
 */
export async function uploadDataUrlAsAsset(dataUrl, filename = "") {
  const raw = String(dataUrl || "").trim();
  if (!raw.startsWith("data:image/") || !raw.includes(";base64,")) return raw;
  const sig = quickSig(raw);
  if (_memUploadCache.has(sig)) return _memUploadCache.get(sig);

  try {
    const mimeMatch = raw.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,/i);
    const mime = (mimeMatch?.[1] || "image/png").toLowerCase();
    const extMap = { "image/png": ".png", "image/jpeg": ".jpg", "image/jpg": ".jpg", "image/gif": ".gif", "image/webp": ".webp", "image/bmp": ".bmp" };
    const ext = extMap[mime] || ".png";
    const safeName = filename && /\.[a-z0-9]+$/i.test(filename) ? filename : `img_${Date.now().toString(36)}${ext}`;
    const res = await api.uploadAttachment({
      filename: safeName,
      content_type: mime,
      content_base64: raw,
    });
    if (res && typeof res.url === "string" && res.url.startsWith("/api/uploads/")) {
      _memUploadCache.set(sig, res.url);
      return res.url;
    }
  } catch {
    // 离线或服务异常时降级保留原 dataUrl，确保编辑流畅不中断
  }
  return raw;
}
