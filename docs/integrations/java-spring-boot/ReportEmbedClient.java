package com.example.report.integration;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/**
 * Spring Boot / Java 11+ 一键签发 Report 短期免登票据（embed-ticket）客户端示例。
 *
 * 用法：
 *   ReportEmbedClient client = new ReportEmbedClient("http://127.0.0.1:18085", "<admin-bearer-token>");
 *   String ticket = client.issueEmbedTicket("dashboard", 1L, "zhangsan", "viewer", 300);
 *   // 前端通过 ReportEmbed.mount("#box", { baseUrl, targetType: "dashboard", targetId: 1, ticket }) 免登渲染
 */
public class ReportEmbedClient {
    private final String baseUrl;
    private final String adminToken;
    private final HttpClient httpClient;

    public ReportEmbedClient(String baseUrl, String adminToken) {
        this.baseUrl = baseUrl.replaceAll("/+$", "");
        this.adminToken = adminToken;
        this.httpClient = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    }

    public String issueEmbedTicket(String targetType, long targetId, String username, String role, int ttlSec) throws Exception {
        String body = String.format(
            "{\"target_type\":\"%s\",\"target_id\":%d,\"username\":\"%s\",\"role\":\"%s\",\"ttl_sec\":%d,\"max_uses\":1}",
            targetType, targetId, username, role, ttlSec
        );
        HttpRequest req = HttpRequest.newBuilder()
            .uri(URI.create(baseUrl + "/api/auth/embed-ticket"))
            .header("Content-Type", "application/json")
            .header("Authorization", "Bearer " + adminToken)
            .timeout(Duration.ofSeconds(8))
            .POST(HttpRequest.BodyPublishers.ofString(body))
            .build();
        HttpResponse<String> resp = httpClient.send(req, HttpResponse.BodyHandlers.ofString());
        if (resp.statusCode() >= 300) {
            throw new IllegalStateException("Report embed-ticket error: HTTP " + resp.statusCode() + " " + resp.body());
        }
        return resp.body();
    }
}
