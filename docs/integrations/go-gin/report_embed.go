package reportembed

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"
)

// TicketResponse 短期免登票据返回结构
type TicketResponse struct {
	Ticket    string `json:"ticket"`
	ExpiresAt int64  `json:"expires_at"`
}

// IssueEmbedTicket 为 Go / Gin 业务后端签发 Report 短期免登票据
func IssueEmbedTicket(baseURL, adminToken, targetType string, targetID int64, username, role string, ttlSec int) (*TicketResponse, error) {
	payload := map[string]any{
		"target_type": targetType,
		"target_id":   targetID,
		"username":    username,
		"role":        role,
		"ttl_sec":     ttlSec,
		"max_uses":    1,
	}
	raw, _ := json.Marshal(payload)
	req, err := http.NewRequest(http.MethodPost, strings.TrimRight(baseURL, "/")+"/api/auth/embed-ticket", bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+adminToken)

	client := &http.Client{Timeout: 8 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("report embed-ticket failed: HTTP %d", resp.StatusCode)
	}
	var out TicketResponse
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return &out, nil
}
