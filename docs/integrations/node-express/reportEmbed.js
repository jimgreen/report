/**
 * Node.js (Express / Fastify) 服务端签发 Report 短期免登票据（embed-ticket）示例。
 */
export async function issueReportEmbedTicket({
  baseUrl = "http://127.0.0.1:18085",
  adminToken,
  targetType = "dashboard",
  targetId = 1,
  username = "viewer",
  role = "viewer",
  ttlSec = 300,
}) {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/auth/embed-ticket`;
  const resp = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({
      target_type: targetType,
      target_id: Number(targetId),
      username,
      role,
      ttl_sec: ttlSec,
      max_uses: 1,
    }),
  });
  if (!resp.ok) {
    throw new Error(`签发免登票据失败: HTTP ${resp.status} ${await resp.text()}`);
  }
  return resp.json();
}
