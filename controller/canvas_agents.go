package controller

import (
	"bytes"
	"io"
	"net/http"
	"regexp"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

var agentFlowID = regexp.MustCompile(`^[0-9a-f]{32}$`)
var agentConnectionID = regexp.MustCompile(`^[0-9a-f]{16}$`)

// Never redirect a request containing the server credential. This client has
// no browser cookie jar and the destination isn't taken from the request.
var agentPortalClient = &http.Client{
	Timeout:       10 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

type agentCommand struct {
	Duration           string            `json:"duration,omitempty"`
	DeviceName         string            `json:"deviceName,omitempty"`
	BudgetVersion      *int64            `json:"budgetVersion,omitempty"`
	Subject            int               `json:"subject"`
	Action             string            `json:"action"`
	Flow               string            `json:"flow,omitempty"`
	Connection         string            `json:"connection,omitempty"`
	Live               bool              `json:"live,omitempty"`
	Drama              bool              `json:"drama,omitempty"`
	Budget             common.RawMessage `json:"budget,omitempty"`
	UnlimitedConfirmed bool              `json:"unlimitedConfirmed,omitempty"`
	Client             string            `json:"client,omitempty"`
	Platform           string            `json:"platform,omitempty"`
}

// Explicit response allowlist: browser login and MCP credentials must never
// be forwarded to the dashboard, even if the Canvas response gains fields.
type agentGrant struct {
	Duration        string     `json:"duration,omitempty"`
	DeviceName      string     `json:"deviceName,omitempty"`
	BudgetVersion   int64      `json:"budgetVersion"`
	ID              string     `json:"id"`
	CreatedAt       time.Time  `json:"createdAt"`
	ExpiresAt       time.Time  `json:"expiresAt"`
	LastUsedAt      *time.Time `json:"lastUsedAt,omitempty"`
	Client          string     `json:"client,omitempty"`
	Platform        string     `json:"platform,omitempty"`
	Budget          float64    `json:"budget"`
	RemainingBudget float64    `json:"remainingBudget"`
	Live            bool       `json:"live"`
	Drama           bool       `json:"drama"`
}

func CanvasAgents(c *gin.Context) {
	setAuthNoStore(c)
	identity, ok := middleware.GetSessionAuthIdentity(c)
	if !ok {
		writeCanvasError(c, service.ErrAuthTokenInvalid)
		return
	}
	origin, secret, enabled := common.StolasCanvasConfiguration()
	if !enabled {
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	var command agentCommand
	site := c.GetHeader("Sec-Fetch-Site")
	if c.ContentType() != "application/json" || c.GetHeader("X-Stolas-Portal") != "1" || (site != "" && site != "same-origin") {
		writeCanvasError(c, service.ErrCanvasAuthorization)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
	if err != nil || common.Unmarshal(body, &command) != nil || command.Subject != identity.UserID {
		writeCanvasError(c, service.ErrCanvasAuthorization)
		return
	}
	command.Subject = identity.UserID
	switch command.Action {
	case "list", "revokeAll":
		if command.Connection != "" || command.Flow != "" {
			writeCanvasError(c, service.ErrCanvasAuthorization)
			return
		}
	case "revoke", "budget":
		if !agentConnectionID.MatchString(command.Connection) || command.Flow != "" || (command.Action == "budget" && (command.BudgetVersion == nil || *command.BudgetVersion < 0 || len(command.Budget) == 0)) {
			writeCanvasError(c, service.ErrCanvasAuthorization)
			return
		}
	case "preview", "allow", "deny", "result":
		if !agentFlowID.MatchString(command.Flow) || command.Connection != "" {
			writeCanvasError(c, service.ErrCanvasAuthorization)
			return
		}
	default:
		writeCanvasError(c, service.ErrCanvasAuthorization)
		return
	}
	if command.Action == "budget" || (command.Action == "allow" && command.Duration != "" && command.Duration != "1h") {
		scope := service.CanvasAgentContext{Target: command.Flow, Duration: command.Duration, Budget: string(command.Budget), Drama: command.Drama, Live: command.Live}
		if command.Action == "budget" {
			scope.Target, scope.Duration, scope.Version = command.Connection, "budget", *command.BudgetVersion
		}
		context, err := common.Marshal(scope)
		if err != nil {
			writeCanvasError(c, service.ErrCanvasAuthorization)
			return
		}
		if middleware.RequireSecurityProof(c, service.VerificationOperation{Scope: service.VerificationScopeCanvasAgent, Context: context}) == nil {
			return
		}
	}
	data, err := common.Marshal(command)
	if err != nil {
		writeCanvasError(c, service.ErrCanvasAuthorization)
		return
	}
	req, err := http.NewRequestWithContext(c.Request.Context(), http.MethodPost, origin+"/api/local-mcp/portal", bytes.NewReader(data))
	if err != nil {
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+secret)
	response, err := agentPortalClient.Do(req)
	if err != nil {
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusBadRequest || response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusGone {
			writeCanvasError(c, service.ErrCanvasAuthorization)
			return
		}
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	var reply struct {
		Code *int `json:"code"`
		Data struct {
			Status    string       `json:"status"`
			Renewable bool         `json:"renewable,omitempty"`
			Drama     bool         `json:"drama,omitempty"`
			Ticket    string       `json:"ticket,omitempty"`
			Canvas    string       `json:"canvas,omitempty"`
			Grants    []agentGrant `json:"grants,omitempty"`
		} `json:"data"`
	}
	if common.DecodeJson(io.LimitReader(response.Body, 2<<20), &reply) != nil || reply.Code == nil || *reply.Code != 0 || reply.Data.Status == "" {
		writeCanvasError(c, service.ErrCanvasDisabled)
		return
	}
	reply.Data.Canvas = ""
	if command.Action != "allow" && command.Action != "deny" {
		reply.Data.Ticket = ""
	} else {
		reply.Data.Canvas = origin
	}
	common.ApiSuccess(c, reply.Data)
}
