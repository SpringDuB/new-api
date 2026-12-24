package controller

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
)

type artifactStoreSettings struct {
	Mode        string `json:"mode"`
	AccountID   string `json:"account_id,omitempty"`
	Endpoint    string `json:"endpoint"`
	Bucket      string `json:"bucket"`
	Region      string `json:"region"`
	Prefix      string `json:"prefix"`
	MediaOrigin string `json:"media_origin,omitempty"`
	PresignTTL  int    `json:"presign_ttl"`
	MaxMB       int64  `json:"max_mb"`
	Configured  bool   `json:"credentials_configured"`
}

func GetTaskArtifactStoreSettings(c *gin.Context) {
	c.Header("Cache-Control", "private, no-store")
	config := system_setting.LoadTaskArtifactStoreConfig()
	oss := artifactStoreSettings{
		Mode: "oss", Endpoint: config.OSSEndpoint, Bucket: config.OSSBucket, Region: config.OSSRegion, Prefix: config.OSSPrefix,
		PresignTTL: config.OSSPresignTTLSeconds, MaxMB: config.OSSMaxBytes >> 20, Configured: config.OSSAccessKey != "" && config.OSSSecretKey != "",
	}
	r2 := artifactStoreSettings{
		Mode: "r2", AccountID: config.R2.AccountID, Endpoint: config.R2.Endpoint(), Region: config.R2.RegionName(), Prefix: config.R2.Prefix,
		Bucket: config.R2.Bucket, MediaOrigin: config.R2.Origin(), MaxMB: config.R2.MaxBytes >> 20, Configured: config.R2.Credentials != "",
		// Older settings forms require a positive TTL, even for public links.
		PresignTTL: system_setting.DefaultTaskArtifactStorePresignTTLSeconds,
	}
	active := oss
	if config.Mode == "r2" {
		active = r2
	}
	active.Mode = config.Mode
	common.ApiSuccess(c, struct {
		artifactStoreSettings
		OSS         artifactStoreSettings `json:"oss"`
		R2          artifactStoreSettings `json:"r2"`
		MediaOrigin string                `json:"media_origin"`
	}{active, oss, r2, config.R2.Origin()})
}

// A draft may only reuse credentials from its own provider. Rebinding R2
// credentials to a different account or bucket requires entering a fresh pair.
func artifactStoreDraft(c *gin.Context) (system_setting.TaskArtifactStoreConfig, bool) {
	config := system_setting.LoadTaskArtifactStoreConfig()
	var request struct {
		artifactStoreSettings
		AccessKey string `json:"access_key"`
		SecretKey string `json:"secret_key"`
	}
	if common.DecodeJson(c.Request.Body, &request) != nil || request.MaxMB < 1 || request.MaxMB > 4096 {
		return config, false
	}
	config.Mode = request.Mode
	switch request.Mode {
	case "upstream":
		// Leave both read profiles intact.
	case "oss":
		config.OSSEndpoint, config.OSSBucket, config.OSSRegion = request.Endpoint, request.Bucket, request.Region
		config.OSSPrefix, config.OSSPresignTTLSeconds, config.OSSMaxBytes = request.Prefix, request.PresignTTL, request.MaxMB<<20
		if request.AccessKey != "" {
			config.OSSAccessKey = request.AccessKey
		}
		if request.SecretKey != "" {
			config.OSSSecretKey = request.SecretKey
		}
	case "r2":
		r := &config.R2
		requestedEndpoint := strings.TrimRight(strings.TrimSpace(request.Endpoint), "/")
		if requestedEndpoint == "" {
			requestedEndpoint = r.Endpoint()
		}
		requestedAccountID := system_setting.R2AccountIDFromEndpoint(requestedEndpoint)
		if requestedAccountID == "" && requestedEndpoint == r.Endpoint() {
			requestedAccountID = r.AccountID
		}
		if request.AccessKey == "" && request.SecretKey == "" &&
			(r.AccountID != requestedAccountID || r.Bucket != request.Bucket || r.Endpoint() != requestedEndpoint) {
			return config, false
		}
		r.AccountID, r.EndpointURL, r.Region, r.MediaOriginURL = requestedAccountID, requestedEndpoint, request.Region, request.MediaOrigin
		r.Bucket, r.Prefix = request.Bucket, request.Prefix
		r.MaxBytes = request.MaxMB << 20
		if request.AccessKey != "" || request.SecretKey != "" {
			if err := r.SetCredentials(request.AccessKey, request.SecretKey); err != nil {
				return config, false
			}
		}
	default:
		return config, false
	}
	return config, system_setting.ValidateTaskArtifactStoreConfig(config) == nil
}

func UpdateTaskArtifactStoreSettings(c *gin.Context) {
	config, ok := artifactStoreDraft(c)
	if !ok {
		common.ApiErrorT(c, "Invalid task artifact storage configuration")
		return
	}
	// Verify the exact submitted credentials and the custom domain before
	// making a new R2 writer visible to concurrent requests.
	if config.Mode == "r2" && !probeArtifactStore(c, config) {
		return
	}
	encoded, err := common.Marshal(config)
	if err != nil || model.UpdateOptionsBulk(map[string]string{system_setting.TaskArtifactStoreOptionKey: string(encoded)}) != nil {
		common.ApiErrorT(c, "Failed to save task artifact storage settings")
		return
	}
	GetTaskArtifactStoreSettings(c)
}

func probeArtifactStore(c *gin.Context, config system_setting.TaskArtifactStoreConfig) bool {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 30*time.Second)
	defer cancel()
	if err := service.ProbeTaskArtifactStore(ctx, config); err != nil {
		if errors.Is(err, service.ErrR2Lifecycle) {
			common.ApiErrorT(c, "Configure a 15-day expiration rule for the API bucket and object key prefix.")
		} else if config.Mode == "r2" {
			common.ApiErrorT(c, "R2 connection test failed. Check the endpoint, bucket, credentials, custom domain, and public access.")
		} else {
			common.ApiError(c, err)
		}
		return false
	}
	return true
}

func TestTaskArtifactStoreConnection(c *gin.Context) {
	config := system_setting.LoadTaskArtifactStoreConfig()
	if c.Request.ContentLength != 0 {
		draft, ok := artifactStoreDraft(c)
		if !ok || draft.Mode != "r2" {
			common.ApiErrorT(c, "Invalid task artifact storage configuration")
			return
		}
		config = draft
	}
	if config.Mode == "upstream" {
		common.ApiErrorT(c, "Task artifact storage is not enabled")
		return
	}
	if !probeArtifactStore(c, config) {
		return
	}
	if config.Mode == "r2" {
		common.ApiSuccessT(c, "R2 connection test passed", nil)
		return
	}
	common.ApiSuccessT(c, "OSS connection test passed", nil)
}
