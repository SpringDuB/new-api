package service

import (
	"errors"
	"math"
	"net/http"
	"regexp"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/model_setting"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

// Only these single, non-negative, monotone tiers have a proven ceiling.
// Never infer a cap from a sample quote, an estimated duration, or a token
// estimate. The billing engine, not this recognizer, computes the amount.
const mcpTier = `^\s*tier\(\s*"[^"\\]*"\s*,\s*`
const mcpPrice = `[0-9]+(?:\.[0-9]+)?`

var mcpImagePrice = regexp.MustCompile(mcpTier + `fixed\(\s*` + mcpPrice + `\s*\)\s*\)(?:\s*\*\s*image_count)?\s*$`)
var mcpTaskPrice = regexp.MustCompile(mcpTier + `(?:u\(\s*"([a-zA-Z0-9_]+)"\s*\)\s*\*\s*)?` + mcpPrice + `\s*\)\s*$`)

// CanvasMCPMaxMicros returns zero if a positive ceiling cannot be proven.
// For measured units, reserve the host's maximum, not the requested count.
func CanvasMCPMaxMicros(snap *billingexpr.BillingSnapshot, schema map[string]jsplugin.UsageFieldSchema) int64 {
	if snap == nil || snap.QuotaPerUnit <= 0 || math.IsNaN(snap.QuotaPerUnit) || math.IsInf(snap.QuotaPerUnit, 0) || snap.GroupRatio <= 0 || math.IsNaN(snap.GroupRatio) || math.IsInf(snap.GroupRatio, 0) {
		return 0
	}
	_, body := billingexpr.ParseExprVersion(snap.ExprString)
	input := billingexpr.RequestInput{}
	if snap.TaskUsageBilling {
		match := mcpTaskPrice.FindStringSubmatch(body)
		if match == nil {
			return 0
		}
		if key := match[1]; key != "" {
			var limit float64
			switch schema[key].Unit {
			case "second":
				limit = relaycommon.MaxTaskDurationSeconds
			case "count":
				limit = dto.MaxImageN
			default:
				return 0
			}
			input.Usage = map[string]any{key: limit}
		}
	} else {
		if !mcpImagePrice.MatchString(body) {
			return 0
		}
		n := dto.MaxImageN
		input.ImageCount = &n
	}
	result, err := billingexpr.ComputeTieredQuotaWithRequest(snap, billingexpr.TokenParams{}, input)
	if err != nil || result.Clamp != nil || result.ActualQuotaAfterGroup <= 0 || result.ActualQuotaAfterGroup < snap.EstimatedQuotaAfterGroup {
		return 0
	}
	// An unsuccessful request can be charged a policy fee instead of its
	// normal price after a refund. Keep that outcome within the same cap.
	quota := result.ActualQuotaAfterGroup
	if settings := model_setting.GetGrokSettings(); settings != nil && settings.ViolationDeductionEnabled {
		if math.IsNaN(settings.ViolationDeductionAmount) || math.IsInf(settings.ViolationDeductionAmount, 0) {
			return 0
		}
		quota = max(quota, calcViolationFeeQuota(settings.ViolationDeductionAmount, snap.GroupRatio))
	}
	// Round up to a millionth of a balance credit, independent of display FX.
	micros, remainder := decimal.NewFromInt(int64(quota)).Shift(6).QuoRem(decimal.NewFromFloat(snap.QuotaPerUnit), 0)
	if !remainder.IsZero() {
		micros = micros.Add(decimal.NewFromInt(1))
	}
	if !micros.IsPositive() || micros.GreaterThanOrEqual(decimal.NewFromInt(1_000_000_000_000_000)) {
		return 0
	}
	return micros.IntPart()
}

// CheckCanvasMCPBudget checks the frozen price and group on each route for
// legacy queued jobs only. It never clips settlement or gives credit. New
// wallet-only submissions carry no ceiling and use ordinary billing.
func CheckCanvasMCPBudget(c *gin.Context, snap *billingexpr.BillingSnapshot, schema map[string]jsplugin.UsageFieldSchema) *types.NewAPIError {
	if c == nil {
		return nil
	}
	maximum, limited := common.GetContextKeyType[int64](c, constant.ContextKeyCanvasMaxMicros)
	if !limited {
		return nil
	}
	if required := CanvasMCPMaxMicros(snap, schema); required > 0 && required <= maximum {
		return nil
	}
	return types.NewErrorWithStatusCode(errors.New("MCP budget does not cover this route"), types.ErrorCodeInsufficientUserQuota, http.StatusForbidden, types.ErrOptionWithSkipRetry())
}
