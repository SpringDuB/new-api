package controller

import (
	"bytes"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/oauth"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	builtinplugins "github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/operation_setting"
	"github.com/QuantumNous/new-api/setting/ratio_setting"
	"github.com/gin-gonic/gin"
	"github.com/pquerna/otp/totp"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestCanvasAgentsSessionAndPrivateBridge(t *testing.T) {
	secret := strings.Repeat("s", 40)
	ticket := strings.Repeat("b", 64)
	calls := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		calls++
		assert.Equal(t, "/api/local-mcp/portal", req.URL.Path)
		assert.Equal(t, "Bearer "+secret, req.Header.Get("Authorization"))
		assert.Empty(t, req.Header.Get("Cookie"))
		var cmd agentCommand
		assert.NoError(t, common.DecodeJson(req.Body, &cmd))
		assert.Equal(t, 42, cmd.Subject)
		switch cmd.Action {
		case "revokeAll":
			http.Redirect(w, req, "/elsewhere", http.StatusTemporaryRedirect)
			return
		case "allow":
			assert.Equal(t, new(false), cmd.PaidGeneration)
			assert.Equal(t, strings.Repeat("a", 32), cmd.Flow)
			_, _ = w.Write([]byte(`{"code":0,"data":{"status":"decided","ticket":"` + ticket + `","canvas":"https://not-the-configured-canvas.example","accessToken":"private"}}`))
			return
		}
		_, _ = w.Write([]byte(`{"code":0,"data":{"status":"listed","ticket":"private","grants":[{"id":"abcd1234abcd1234","accessToken":"private","paidGeneration":true,"remainingBudget":0.000001}]}}`))
	}))
	defer server.Close()
	previous := agentPortalClient
	t.Cleanup(func() { agentPortalClient = previous })
	client := *previous
	client.Transport = server.Client().Transport
	agentPortalClient = &client
	t.Setenv("STOLAS_CANVAS_URL", server.URL)
	t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", secret)
	call := func(body string, session, header bool, site string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequest("POST", "/api/canvas/agents", strings.NewReader(body))
		c.Request.Header.Set("Content-Type", "application/json")
		c.Request.Header.Set("Cookie", "dashboard=private")
		c.Request.Header.Set("Sec-Fetch-Site", site)
		if header {
			c.Request.Header.Set("X-Stolas-Portal", "1")
		}
		c.Set("id", 42)
		if session {
			c.Set("session_id", "dashboard")
			c.Set("session_version", int64(1))
			c.Set("auth_version", int64(1))
		}
		CanvasAgents(c)
		return w
	}
	const list = `{"action":"list","subject":42}`
	assert.Equal(t, 401, call(list, false, true, "same-origin").Code)
	assert.Equal(t, 400, call(list, true, false, "same-origin").Code)
	assert.Equal(t, 400, call(list, true, true, "same-site").Code)
	assert.Equal(t, 400, call(list, true, true, "cross-site").Code)
	for _, invalid := range []string{
		`{"action":"list","subject":43}`,
		`{"action":"revoke","subject":42}`,
		`{"action":"allow","subject":42,"flow":"invalid"}`,
		`{"action":"revokeAll","subject":42,"connection":"bad"}`,
		`{"action":"budget","subject":42,"connection":"aaaaaaaaaaaaaaaa","budget":2,"budgetVersion":0}`,
		`{"action":"allow","subject":42,"flow":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"1h","budget":1}`,
		`{"action":"allow","subject":42,"flow":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"1h","paidGeneration":null}`,
	} {
		assert.Equal(t, 400, call(invalid, true, true, "same-origin").Code)
	}
	assert.Zero(t, calls)
	for _, body := range []string{
		`{"action":"allow","subject":42,"flow":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"30d","paidGeneration":false}`,
		`{"action":"allow","subject":42,"flow":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"1h","paidGeneration":true}`,
	} {
		assert.Equal(t, http.StatusForbidden, call(body, true, true, "same-origin").Code)
	}
	assert.Zero(t, calls, "persistent access and paid generation require reauthentication")
	for _, invalid := range []string{
		`{"target":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"30d","budget":-1,"live":false,"drama":false}`,
		`{"target":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"30d","paidGeneration":null,"live":false,"drama":false}`,
	} {
		_, err := service.BindVerificationOperation(service.VerificationOperation{Scope: service.VerificationScopeCanvasAgent, Context: common.RawMessage(invalid)})
		assert.ErrorIs(t, err, service.ErrVerificationContextInvalid)
	}
	result := call(list, true, true, "same-origin")
	require.Equal(t, 200, result.Code)
	assert.Contains(t, result.Body.String(), `"paidGeneration":true`)
	assert.NotContains(t, result.Body.String(), "Budget")
	assert.NotContains(t, result.Body.String(), "private")
	assert.Contains(t, result.Header().Get("Cache-Control"), "no-store")
	decision := call(`{"action":"allow","flow":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","subject":42,"duration":"1h","paidGeneration":false}`, true, true, "same-origin")
	require.Equal(t, http.StatusOK, decision.Code)
	assert.JSONEq(t, `{"success":true,"message":"","data":{"status":"decided","ticket":"`+ticket+`","canvas":"`+server.URL+`"}}`, decision.Body.String())
	assert.Equal(t, 503, call(`{"action":"revokeAll","subject":42}`, true, true, "").Code)
	assert.Equal(t, 3, calls, "don't follow redirects with a bridge credential")
}

func TestCanvasAgentsRecentLogin(t *testing.T) {
	user, previousSession := setupSecurityEnrollmentTest(t)
	const flow = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	calls := 0
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Cookie"))
		assert.Empty(t, r.Header.Get("X-Security-Proof"))
		var cmd agentCommand
		assert.NoError(t, common.DecodeJson(r.Body, &cmd))
		assert.Equal(t, flow, cmd.Flow)
		switch cmd.Action {
		case "preview":
			_, _ = w.Write([]byte(`{"code":0,"data":{"status":"pending","recentLogin":true}}`))
		case "result":
			_, _ = w.Write([]byte(`{"code":0,"data":{"status":"connected","grant":{"duration":"30d","paidGeneration":true,"refreshToken":"private"}}}`))
		case "allow":
			calls++
			assert.Equal(t, new(true), cmd.PaidGeneration)
			_, _ = w.Write([]byte(`{"code":0,"data":{"status":"decided","ticket":"` + strings.Repeat("d", 64) + `"}}`))
		}
	}))
	t.Cleanup(server.Close)
	previousClient, passwordEnabled := agentPortalClient, common.PasswordLoginEnabled
	common.PasswordLoginEnabled = true
	agentPortalClient = server.Client()
	t.Cleanup(func() { agentPortalClient, common.PasswordLoginEnabled = previousClient, passwordEnabled })
	t.Setenv("STOLAS_CANVAS_URL", server.URL)
	t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", strings.Repeat("s", 40))
	const browser = "stolas-login-test"
	router := gin.New()
	router.POST("/api/user/login", Login)
	login := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/api/user/login", strings.NewReader(`{"username":"enrollment-user","password":"enrollment-password"}`))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", browser)
	router.ServeHTTP(login, req)
	var bundle service.AuthBundle
	require.NoError(t, common.Unmarshal(decodeSecurityEnrollmentResponse(t, login).Data, &bundle))
	identity, err := service.ParseAccessToken(bundle.AccessToken)
	require.NoError(t, err)
	var attestation *http.Cookie
	var refresh string
	for _, cookie := range login.Result().Cookies() {
		switch cookie.Name {
		case "__Host-stolas-agent-login":
			attestation = cookie
		case service.RefreshCookieName:
			refresh = cookie.Value
		}
	}
	require.NotNil(t, attestation)
	assert.True(t, attestation.HttpOnly && attestation.Secure)
	assert.Equal(t, http.SameSiteStrictMode, attestation.SameSite)
	assert.Equal(t, 86_400, attestation.MaxAge)
	assert.NotContains(t, login.Body.String(), attestation.Value)
	now := time.Now()
	require.NoError(t, model.DB.Model(&model.UserSession{}).Where("sid = ?", identity.SessionID).Update("created_at", now.Add(-23*time.Hour-59*time.Minute).Unix()).Error)
	call := func(action string, session service.AuthIdentity, cookie *http.Cookie, ua, proof string) *httptest.ResponseRecorder {
		body, err := common.Marshal(agentCommand{Action: action, Subject: user.Id, Flow: flow, PaidGeneration: new(true), Duration: "30d"})
		require.NoError(t, err)
		return securityEnrollmentRequest(http.MethodPost, "/api/canvas/agents", string(body), proof, session, func(c *gin.Context) {
			c.Request.Header.Set("Sec-Fetch-Site", "same-origin")
			c.Request.Header.Set("X-Stolas-Portal", "1")
			c.Request.Header.Set("User-Agent", ua)
			if cookie != nil {
				c.Request.AddCookie(cookie)
			}
			CanvasAgents(c)
		})
	}
	assert.NotContains(t, call("preview", identity, nil, browser, "").Body.String(), "recentLogin", "the bridge cannot assert a recent login")
	assert.Contains(t, call("preview", identity, attestation, browser, "").Body.String(), `"recentLogin":true`)
	assert.Equal(t, 403, call("allow", previousSession, attestation, browser, "").Code)
	assert.Equal(t, 403, call("allow", identity, nil, browser, "").Code)
	assert.Equal(t, 403, call("allow", identity, attestation, "another-browser", "").Code)
	assert.Equal(t, 403, call("allow", identity, attestation, browser, "bad-proof").Code)
	forged := *attestation
	forged.Value += "1"
	assert.Equal(t, 403, call("allow", identity, &forged, browser, "").Code)
	assert.Zero(t, calls)
	result := call("allow", identity, attestation, browser, "")
	require.Equal(t, 200, result.Code, result.Body.String())
	var consumed int64
	require.NoError(t, model.DB.Model(&model.AuthFlow{}).Where("purpose = ? AND consumed_at IS NOT NULL", model.AuthFlowPurposeSecurityProof).Count(&consumed).Error)
	assert.EqualValues(t, 1, consumed)
	result = call("result", identity, attestation, browser, "")
	assert.Contains(t, result.Body.String(), `"duration":"30d"`)
	assert.NotContains(t, result.Body.String(), "private")
	// An enrolled second factor must never be downgraded to password.
	factor := &model.TwoFA{UserId: user.Id, IsEnabled: true, Secret: "JBSWY3DPEHPK3PXP"}
	require.NoError(t, model.DB.Create(factor).Error)
	assert.Equal(t, 403, call("allow", identity, attestation, browser, "").Code)
	challenge, err := service.StartLoginVerification(user, "password", nil)
	require.NoError(t, err)
	require.NotNil(t, challenge)
	code, err := totp.GenerateCode(factor.Secret, time.Now())
	require.NoError(t, err)
	input, err := common.Marshal(map[string]string{"flow_token": challenge.FlowToken, "code": code})
	require.NoError(t, err)
	verified := securityEnrollmentRequest(http.MethodPost, "/api/user/login/verify", string(input), "", service.AuthIdentity{}, func(c *gin.Context) {
		c.Request.Header.Set("User-Agent", browser)
		VerifyLogin(c)
	})
	var mfaBundle service.AuthBundle
	require.NoError(t, common.Unmarshal(decodeSecurityEnrollmentResponse(t, verified).Data, &mfaBundle))
	mfa, err := service.ParseAccessToken(mfaBundle.AccessToken)
	require.NoError(t, err)
	var mfaCookie *http.Cookie
	for _, cookie := range verified.Result().Cookies() {
		if cookie.Name == attestation.Name {
			mfaCookie = cookie
		}
	}
	require.NotNil(t, mfaCookie)
	assert.Equal(t, 200, call("allow", mfa, mfaCookie, browser, "").Code)
	_, err = model.RevokeUserSession(user.Id, mfa.SessionID, "logout")
	require.NoError(t, err)
	assert.Equal(t, 403, call("allow", mfa, mfaCookie, browser, "").Code)
	require.NoError(t, model.DB.Where("user_id = ?", user.Id).Delete(&model.TwoFA{}).Error)
	require.NoError(t, model.DB.Model(&model.UserSession{}).Where("sid = ?", identity.SessionID).Update("created_at", now.Add(-24*time.Hour).Unix()).Error)
	_, _, err = service.RefreshLoginSession(refresh, identity.SessionID, "192.0.2.1", browser)
	require.NoError(t, err)
	assert.Equal(t, 403, call("allow", identity, attestation, browser, "").Code, "refresh cannot extend verification")
	assert.Equal(t, 2, calls)
}

func canvasDatabase(t *testing.T, kind, dsn string) *gorm.DB {
	t.Helper()
	db, _ := newAuditTestDatabase(t, kind, dsn)
	db = db.Session(&gorm.Session{Logger: logger.Default.LogMode(logger.Silent)})
	previousDB, previousLogDB, previousRedis := model.DB, model.LOG_DB, common.RedisEnabled
	previousType := common.MainDatabaseType()
	model.DB, model.LOG_DB, common.RedisEnabled = db, db, false
	if kind == "mysql" {
		common.SetMainDatabaseType(common.DatabaseTypeMySQL)
	} else if kind == "postgres" {
		common.SetMainDatabaseType(common.DatabaseTypePostgreSQL)
	} else {
		common.SetMainDatabaseType(common.DatabaseTypeSQLite)
	}
	t.Cleanup(func() {
		connection, err := db.DB()
		if err == nil {
			_ = connection.Close()
		}
		model.DB, model.LOG_DB, common.RedisEnabled = previousDB, previousLogDB, previousRedis
		common.SetMainDatabaseType(previousType)
	})
	t.Setenv("STOLAS_CANVAS_URL", "https://canvas.stolas.cc")
	t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", "test-canvas-secret-with-at-least-32-characters")
	for range 2 {
		require.NoError(t, db.AutoMigrate(&model.User{}, &model.Token{}, &model.AuthFlow{}, &model.UserSession{}))
	}
	versionQuery := "SELECT version()"
	if kind == "sqlite" {
		versionQuery = "SELECT sqlite_version()"
	}
	var version string
	require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
	t.Logf("%s engine: %s", kind, version)
	return db
}

func TestCanvasModelCatalogDatabaseMatrix(t *testing.T) {
	require.NoError(t, i18n.Init())
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.Token{}))
			model.InvalidatePricingCache()
			t.Cleanup(model.InvalidatePricingCache)
			withSelfUseModeDisabled(t)
			const secret = "fixture-only-canvas-secret-at-least-32-characters"
			t.Setenv("STOLAS_CANVAS_URL", "https://canvas.stolas.cc")
			t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", secret)
			user := model.User{Username: "catalog-user", Group: "default", Status: common.UserStatusEnabled, AffCode: "catalog-user"}
			require.NoError(t, db.Create(&user).Error)
			var token *model.Token
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
				_, initialized, err := model.EnsureCanvasDefaultTokenWithTx(tx, user.Id)
				token = initialized
				return err
			}))
			other := model.Token{UserId: user.Id, Key: "nondefaultkey", Status: common.TokenStatusEnabled, ExpiredTime: -1, UnlimitedQuota: true}
			require.NoError(t, db.Create(&other).Error)
			require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"gpt-image-hidden":1,"gpt-image-1":1,"gpt-image-private":1,"catalog-video":1}`))
			common.OptionMap[model.ModelSquareDisplayOption] = `{"order":["jw-seedance-2-0-fast","gpt-image-1"],"models":{"gpt-image-1":{"highlight":true,"tags":["image-extra"]},"jw-seedance-2-0-fast":{"badge":"推荐","color":"violet","tags":["video-extra"]}}}`
			channels := []model.Channel{
				{Name: "not-public-channel", Key: "not-public-upstream-key", Type: constant.ChannelTypeTaskPlugin, Group: "default", Models: "jw-seedance-2-0-fast,ad-indextts-2,tt-suno-music,gt-seed-audio-1-5,mf-seed-audio-1-5,mw-seed-audio-1-5", Status: common.ChannelStatusEnabled},
				{Name: "backup", Key: "backup-key", Type: constant.ChannelTypeTaskPlugin, Group: "default", Models: "jw-seedance-2-0-fast", Status: common.ChannelStatusEnabled},
				{Name: "other group", Key: "other-key", Type: constant.ChannelTypeOpenAI, Group: "private", Models: "gpt-image-private", Status: common.ChannelStatusEnabled},
				{Name: "image", Key: "image-key", Type: constant.ChannelTypeOpenAI, Group: "default", Models: "gpt-image-1,gpt-image-unpriced,gpt-image-hidden,catalog-video,jw-seedance-2-0-fast,sd2-720p-per-video-2.9", Status: common.ChannelStatusEnabled},
			}
			for i := range 2 {
				channels[i].SetSetting(dto.ChannelSettings{TaskPluginKey: "lecapi"})
			}
			for i := range channels {
				require.NoError(t, channels[i].Insert())
			}
			metadata := []model.Model{
				{ModelName: "gpt-image-hidden", Status: 1},
				{ModelName: "gpt-image-1", Status: 1, Description: "Image generation model", Tags: "image,official"},
				{ModelName: "jw-seedance-2-0-fast", Status: 1, Description: "Video generation model; images: 最多 3", Tags: "video;cinematic"},
			}
			require.NoError(t, db.Create(&metadata).Error)
			require.NoError(t, db.Model(&metadata[0]).Update("status", 0).Error)
			engine := gin.New()
			engine.GET("/api/canvas/model-catalog", middleware.DisableCache(), middleware.TokenAuth(), CanvasModelCatalog)
			read := func(key, bridge string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(http.MethodGet, "/api/canvas/model-catalog", nil)
				req.Header.Set("Authorization", "Bearer sk-"+key)
				req.Header.Set("X-Stolas-Client-Secret", bridge)
				res := httptest.NewRecorder()
				engine.ServeHTTP(res, req)
				return res
			}
			for _, denied := range []*httptest.ResponseRecorder{read(token.Key, ""), read("invalid", secret), read(other.Key, secret)} {
				assert.Equal(t, http.StatusUnauthorized, denied.Code)
				assert.Contains(t, denied.Header().Get("Cache-Control"), "no-store")
				assert.NotContains(t, denied.Body.String(), "jw-seedance-2-0-fast")
			}
			catalog := func() []canvasCatalogModel {
				res := read(token.Key, secret)
				require.Equal(t, http.StatusOK, res.Code, res.Body.String())
				assert.Contains(t, res.Header().Get("Cache-Control"), "no-store")
				assert.NotContains(t, res.Body.String(), "not-public")
				assert.NotContains(t, res.Body.String(), "billing_expr")
				assert.NotContains(t, res.Body.String(), "plugin_key")
				var payload struct{ Data []canvasCatalogModel }
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &payload))
				return payload.Data
			}
			previousRatios := ratio_setting.GroupRatio2JSONString()
			previousAutoGroups := setting.AutoGroups2JsonString()
			require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(`{"default":1,"private":1}`))
			require.NoError(t, setting.UpdateAutoGroupsByJsonString(`["default"]`))
			t.Cleanup(func() {
				require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousRatios))
				require.NoError(t, setting.UpdateAutoGroupsByJsonString(previousAutoGroups))
			})
			require.False(t, service.GroupInUserUsableGroups(user.Group, "private"))
			require.NotContains(t, service.GetUserAutoGroup(user.Group), "private")
			engine.POST("/v1/images/generations", middleware.TokenAuth(), middleware.Distribute(), func(c *gin.Context) {
				assert.Empty(t, c.Request.Header.Get("X-Stolas-Client-Secret"))
				if maximum, ok := common.GetContextKeyType[int64](c, constant.ContextKeyCanvasMaxMicros); ok {
					c.JSON(http.StatusOK, gin.H{"max": maximum})
					return
				}
				c.JSON(http.StatusOK, gin.H{"group": common.GetContextKeyString(c, constant.ContextKeyAutoGroup)})
			})
			generate := func(key, bridge string) *httptest.ResponseRecorder {
				req := httptest.NewRequest(http.MethodPost, "/v1/images/generations", strings.NewReader(`{"model":"gpt-image-private","prompt":"fixture"}`))
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer sk-"+key)
				req.Header.Set("X-Stolas-Client-Secret", bridge)
				res := httptest.NewRecorder()
				engine.ServeHTTP(res, req)
				return res
			}
			assert.Equal(t, http.StatusUnauthorized, generate(token.Key, "").Code)
			assert.Equal(t, http.StatusUnauthorized, generate(token.Key, "wrong-bridge").Code)
			assert.NotEqual(t, http.StatusOK, generate(other.Key, secret).Code)
			privateModel := func(entry canvasCatalogModel) bool { return entry.ID == "gpt-image-private" }
			assert.False(t, slices.ContainsFunc(catalog(), privateModel))
			assert.Equal(t, http.StatusServiceUnavailable, generate(token.Key, secret).Code)
			require.NoError(t, setting.UpdateAutoGroupsByJsonString(`["private","default"]`))
			generated := generate(token.Key, secret)
			require.Equal(t, http.StatusOK, generated.Code, generated.Body.String())
			assert.JSONEq(t, `{"group":"private"}`, generated.Body.String())
			limited := generate(token.Key, "mcp1:125000:"+secret)
			require.Equal(t, http.StatusOK, limited.Code)
			assert.JSONEq(t, `{"max":125000}`, limited.Body.String())
			for _, invalid := range []string{"mcp1:125000:invalid", "mcp1:-1:" + secret, "mcp1:0:" + secret, "mcp1:1.5:" + secret, "mcp1:99999999999999999999:" + secret} {
				assert.Equal(t, http.StatusUnauthorized, generate(token.Key, invalid).Code)
			}
			assert.True(t, slices.ContainsFunc(catalog(), privateModel))
			require.NoError(t, setting.UpdateAutoGroupsByJsonString(`["default"]`))
			assert.False(t, slices.ContainsFunc(catalog(), privateModel))
			assert.Equal(t, http.StatusServiceUnavailable, generate(token.Key, secret).Code)
			require.NoError(t, ratio_setting.UpdateGroupRatioByJSONString(previousRatios))

			entries := catalog()
			require.Len(t, entries, 7)
			audioModels := []string{"ad-indextts-2", "gt-seed-audio-1-5", "mf-seed-audio-1-5", "mw-seed-audio-1-5", "tt-suno-music"}
			categories := model.GetModelSquareCategories(audioModels)
			for i, name := range audioModels {
				entry := entries[i+2]
				assert.Equal(t, name, entry.ID)
				assert.Equal(t, "audio", categories[name], name)
				assert.Equal(t, []string{"audio"}, entry.Capabilities, name)
				require.NotNil(t, entry.Price, name)
				assert.NotEmpty(t, entry.Price.Rates, name)
			}
			assert.Equal(t, 1, entries[2].Parameters["audios"].Min)
			assert.Equal(t, 1, entries[2].Parameters["audios"].Max)
			assert.True(t, entries[2].Parameters["reference_audio"].Required)
			assert.Equal(t, 1, entries[2].Parameters["emotion_audios"].Max)
			assert.Equal(t, "number", entries[2].AudioOptions["emo_happy"].Type)
			assert.Equal(t, false, entries[2].AudioOptions["emo_random"].Default)
			assert.Equal(t, []string{"text-reading", "omni-dubbing"}, entries[3].AudioOptions["scenario"].Values)
			assert.Contains(t, entries[4].AudioOptions["mode"].Values, "voice_translation")
			assert.Equal(t, "integer", entries[5].AudioOptions["duration"].Type)
			assert.Equal(t, []string{"inspiration", "lyrics", "sound_fx"}, entries[6].AudioOptions["composer_mode"].Values)
			assert.Contains(t, entries[6].AudioOptions["mv"].Values, "chirp-crow")
			require.NotNil(t, entries[6].AudioOptions["user_tempo"].Max)
			assert.Equal(t, 400.0, *entries[6].AudioOptions["user_tempo"].Max)
			assert.Equal(t, "boolean", entries[6].AudioOptions["user_loop"].Type)
			assert.Equal(t, "string", entries[6].AudioOptions["user_key"].Type)
			assert.Equal(t, 1, entries[3].Parameters["images"].Max)
			assert.Equal(t, 6, entries[3].Parameters["audios"].Max)
			assert.NotContains(t, entries[6].Parameters, "images")
			image, video := entries[0], entries[1]
			assert.Equal(t, "gpt-image-1", image.ID)
			assert.True(t, image.Featured)
			assert.Equal(t, "Image generation model", image.Description)
			assert.Empty(t, image.Tags)
			require.NotNil(t, image.Price)
			assert.Equal(t, []canvasPriceRate{{Unit: "request", Min: 1, Max: 1}}, image.Price.Rates)
			assert.Equal(t, "jw-seedance-2-0-fast", video.ID)
			assert.Equal(t, "Seedance 2.0 · Fast（JW）", video.DisplayName)
			assert.Equal(t, "Video generation model", video.Description)
			assert.Equal(t, []canvasCatalogTag{{Text: "推荐", Color: "purple"}}, video.Tags)
			assert.Equal(t, "seedance-2.0-fast", video.Family)
			assert.Equal(t, "ByteDance.Color", video.Icon)
			assert.Equal(t, []string{"video"}, video.Capabilities)
			assert.Equal(t, 9, video.Parameters["images"].Max)
			assert.Equal(t, []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"}, video.Parameters["aspect_ratio"].Values)
			assert.Equal(t, canvasMediaParameter{Min: 4, Max: 15, Default: "5"}, video.Parameters["duration"])
			require.NotNil(t, video.Price)
			assert.NotEmpty(t, video.Price.Rates)
			require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", channels[0].Id).Update("status", common.ChannelStatusManuallyDisabled).Error)
			assert.Equal(t, []canvasCatalogModel{image, video}, catalog(), "a backup route keeps the same published ID")
			require.NoError(t, db.Model(&model.Channel{}).Where("id = ?", channels[1].Id).Update("status", common.ChannelStatusManuallyDisabled).Error)
			assert.Equal(t, []canvasCatalogModel{image}, catalog(), "the last disabled route withdraws the model, even with warm pricing metadata")
			require.NoError(t, ratio_setting.UpdateModelPriceByJSONString(`{"gpt-image-1":1,"gemini-nano-banana-3":1,"gemini-3.1-flash-image-preview":1,"gemini-text":1,"image-alias":1,"gemini-nano-banana-2.1":1}`))
			geminiMapping := `{"image-alias":"gemini-3-pro-image-preview","gemini-nano-banana-3":"nano-banana-3"}`
			native := model.Channel{Name: "native", Key: "fixture", Type: constant.ChannelTypeGemini, Group: "default", Models: "gemini-nano-banana-3,gemini-3.1-flash-image-preview,gemini-text,image-alias", ModelMapping: &geminiMapping, Status: common.ChannelStatusEnabled}
			require.NoError(t, native.Insert())
			otherGroup := model.Channel{Name: "not visible", Key: "fixture", Type: constant.ChannelTypeGemini, Group: "private", Models: "gemini-nano-banana-2.1", Status: common.ChannelStatusEnabled}
			require.NoError(t, otherGroup.Insert())
			model.InvalidatePricingCache()
			var nativeIDs []string
			for _, item := range catalog() {
				if item.ID == image.ID {
					assert.Empty(t, item.ImageProtocols)
					continue
				}
				assert.Equal(t, []string{"image"}, item.Capabilities)
				assert.Equal(t, []string{"gemini"}, item.ImageProtocols)
				nativeIDs = append(nativeIDs, item.ID)
			}
			assert.ElementsMatch(t, []string{"gemini-nano-banana-3", "gemini-3.1-flash-image-preview", "image-alias"}, nativeIDs)
			require.NoError(t, db.Model(token).Updates(map[string]any{"model_limits_enabled": true, "model_limits": "jw-seedance-2-0-fast"}).Error)
			assert.Equal(t, []canvasCatalogModel{}, catalog(), "model limits can produce a successful empty result")
			require.NoError(t, db.Model(token).Update("expired_time", time.Now().Add(-time.Minute).Unix()).Error)
			assert.Equal(t, http.StatusUnauthorized, read(token.Key, secret).Code)

			// The public square must not promise plugin limits for the generic OpenAI route above.
			mapping := `{"square-wan":"aj-wan-3-0"}`
			square := model.Channel{Name: "square fixture", Key: "fixture", Type: constant.ChannelTypeNewAPI, Group: "default", Models: "square-wan,mg-seedance-2-5,sd2-720p-per-video-2.9,ms-minimax-h3,ms-minimax-h3-upscale,ap-minimax-h3,s9-image-2", ModelMapping: &mapping, Status: common.ChannelStatusEnabled}
			// Binding order is not execution order on the shared /v1/videos endpoint.
			square.SetSetting(dto.ChannelSettings{TaskExtendPluginKeys: []string{"yuanxiang", "lecapi"}})
			require.NoError(t, square.Insert())
			model.InitChannelCache()
			model.InvalidatePricingCache()
			var public struct {
				Data []struct {
					ModelName  string             `json:"model_name"`
					VideoSpecs []catalogVideoSpec `json:"video_specs"`
					ImageSpecs []catalogImageSpec `json:"image_specs"`
				}
			}
			modelManagementRequest(t, GetPricing, http.MethodGet, "/api/pricing", nil, &public)
			entriesByName := make(map[string][]catalogVideoSpec)
			var directImage []catalogImageSpec
			for _, entry := range public.Data {
				entriesByName[entry.ModelName] = entry.VideoSpecs
				if entry.ModelName == "s9-image-2" {
					directImage = entry.ImageSpecs
				}
			}
			require.Len(t, directImage, 4)
			require.Contains(t, entriesByName, "sd2-720p-per-video-2.9")
			assert.Empty(t, entriesByName["sd2-720p-per-video-2.9"])
			shared := entriesByName["mg-seedance-2-5"]
			require.Len(t, shared, 1, "the MG model has one fixed resolution")
			rates := map[string]float64{"720p": 4.6}
			for _, row := range shared {
				assert.Empty(t, row.Provider)
				require.Contains(t, rates, row.Resolution)
				assert.Equal(t, []canvasPriceAmount{{"request", rates[row.Resolution]}}, row.WithoutReference)
				assert.Equal(t, row.WithoutReference, row.WithReference)
				delete(rates, row.Resolution)
			}
			ms := entriesByName["ms-minimax-h3"]
			require.Len(t, ms, 5)
			for _, row := range ms {
				assert.Equal(t, 5, row.IncludedImages)
				assert.Contains(t, row.WithoutReference, canvasPriceAmount{"reference_image", 0.3})
				if row.Resolution == "480p" {
					assert.Empty(t, row.WithReference)
				}
				if row.Resolution == "768P" && row.DurationTier == "long" {
					assert.Equal(t, []canvasPriceAmount{{"second", 0.21}, {"reference_second", 0.51}, {"reference_image", 0.3}}, row.WithReference)
				}
				if row.Resolution == "2K" {
					assert.Equal(t, "short", row.DurationTier)
				}
			}
			require.Len(t, entriesByName["ms-minimax-h3-upscale"], 1)
			assert.True(t, entriesByName["ms-minimax-h3-upscale"][0].RequiresSourceTask)
			// Remove the generic relay; only the combined New API channel remains eligible.
			require.NoError(t, db.Model(&channels[3]).Update("status", common.ChannelStatusManuallyDisabled).Error)
			require.NoError(t, model.UpdateAbilityStatus(channels[3].Id, false))
			readSpecs := func(id string) []catalogVideoSpec {
				model.InitChannelCache()
				model.InvalidatePricingCache()
				public.Data = nil
				modelManagementRequest(t, GetPricing, http.MethodGet, "/api/pricing", nil, &public)
				for _, entry := range public.Data {
					if entry.ModelName == id {
						return entry.VideoSpecs
					}
				}
				return nil
			}
			sd2 := readSpecs("sd2-720p-per-video-2.9")
			require.Len(t, sd2, 1)
			assert.Empty(t, sd2[0].Provider)
			assert.Equal(t, []canvasPriceAmount{{"request", 2.9}}, sd2[0].WithoutReference)
			assert.Empty(t, sd2[0].WithReference)

			// Yuanxiang still serves its original entry. Enabling it must neither change
			// the other entry's price nor add reference video support to Yuanxiang.
			legacy := model.Channel{Name: "legacy provider", Key: "fixture", Type: constant.ChannelTypeNewAPI, Group: "default", Models: "seedance-2-0-per-request", Status: common.ChannelStatusEnabled}
			legacy.SetSetting(dto.ChannelSettings{TaskExtendPluginKeys: []string{"yuanxiang"}})
			require.NoError(t, legacy.Insert())
			assert.Equal(t, sd2, readSpecs("sd2-720p-per-video-2.9"))
			legacySpecs := readSpecs("seedance-2-0-per-request")
			require.Len(t, legacySpecs, 1)
			assert.Equal(t, []canvasPriceAmount{{"request", 2.9}}, legacySpecs[0].WithoutReference)
			assert.Empty(t, legacySpecs[0].WithReference)

			idx := slices.IndexFunc(entriesByName["square-wan"], func(spec catalogVideoSpec) bool { return spec.Preferred })
			require.NotEqual(t, -1, idx, "plugin model mapping carries its preferred resolution to /api/pricing")
			selected := entriesByName["square-wan"][idx]
			assert.Equal(t, "720p", selected.Resolution)
			assert.Equal(t, []canvasPriceAmount{{Unit: "second", Amount: 0.33}}, selected.WithoutReference)

		})
	}
}

func TestCanvasDocumentedAudioOptions(t *testing.T) {
	description := "scenario：语音场景，可选 text-reading（文本朗读） / omni-dubbing（多模态配音），默认 omni-dubbing；mode：处理模式，可选 voice_text / voice_translation / music / voice_video / sound_fx，默认 music；emo_happy：喜悦强度，数字类型，支持 0–1，默认 0；make_instrumental：纯音乐，布尔类型，默认 false"
	options := canvasDocumentedAudioOptions(description)
	require.Equal(t, []string{"text-reading", "omni-dubbing"}, options["scenario"].Values)
	assert.Equal(t, "omni-dubbing", options["scenario"].Default)
	assert.Equal(t, []string{"voice_text", "voice_translation", "music", "voice_video", "sound_fx"}, options["mode"].Values)
	assert.Equal(t, 0.0, *options["emo_happy"].Min)
	assert.Equal(t, 1.0, *options["emo_happy"].Max)
	assert.Equal(t, false, options["make_instrumental"].Default)
	assert.NotContains(t, options, "prompt")
}

func TestCanvasDocumentedAudioOptionsPublishDeclaredComposerMode(t *testing.T) {
	description := "gpt_description_prompt：音乐灵感描述，字符串类型，最多 500 个字符；prompt：提示词，字符串类型，最多 5000 个字符；task：音乐任务，可选 sound / mashup_condition / cover；mv：Suno 版本，可选 chirp-v4 / chirp-crow，默认 chirp-crow"
	options := canvasDocumentedAudioOptions(description)
	assert.Equal(t, []string{"inspiration", "lyrics", "sound_fx"}, options["composer_mode"].Values)
	assert.Equal(t, "inspiration", options["composer_mode"].Default)
	assert.Equal(t, "chirp-crow", options["mv"].Default)
	assert.NotContains(t, options, "task")
	assert.NotContains(t, options, "user_tempo")

	options = canvasDocumentedAudioOptions("emotion_control：情绪控制方式，字符串类型，默认 same_as_reference；reference_audio：音色参考音频，字符串类型，必填；emotion_audio：情绪参考音频，字符串类型")
	assert.Equal(t, "same_as_reference", options["emotion_control"].Default)
	assert.NotContains(t, options, "composer_mode")
}

func TestCanvasPublishedMediaPools(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.Token{}))
			model.InvalidatePricingCache()
			t.Cleanup(model.InvalidatePricingCache)
			withSelfUseModeDisabled(t)
			const secret = "fixture-only-canvas-secret-at-least-32-characters"
			t.Setenv("STOLAS_CANVAS_URL", "https://canvas.stolas.cc")
			t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", secret)
			user := model.User{Username: "pool-viewer", Group: "default", Status: common.UserStatusEnabled, AffCode: "pool-viewer"}
			require.NoError(t, db.Create(&user).Error)
			var token *model.Token
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
				_, created, err := model.EnsureCanvasDefaultTokenWithTx(tx, user.Id)
				token = created
				return err
			}))
			engine := gin.New()
			engine.GET("/api/canvas/model-catalog", middleware.TokenAuth(), CanvasModelCatalog)
			catalog := func() []canvasCatalogModel {
				req := httptest.NewRequest(http.MethodGet, "/api/canvas/model-catalog", nil)
				req.Header.Set("Authorization", "Bearer sk-"+token.Key)
				req.Header.Set("X-Stolas-Client-Secret", secret)
				res := httptest.NewRecorder()
				engine.ServeHTTP(res, req)
				require.Equal(t, http.StatusOK, res.Code)
				assert.NotContains(t, res.Body.String(), "not-public-")
				var payload struct{ Data []canvasCatalogModel }
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &payload))
				return payload.Data
			}
			// The square and the signed-in Canvas must agree even with mapped vendor IDs.
			const value, premium = "mg-seedance-2-5", "sd25-720p-per-video-5.5"
			require.NoError(t, db.Model(token).Updates(map[string]any{"model_limits_enabled": true, "model_limits": value + "," + premium}).Error)
			var mili *model.Channel
			for _, spec := range []struct{ plugin, id, target, group string }{
				{"lecapi", value, "", "default"}, {"miliapi", premium, "bd-seedance2.5", "default"},
				{"g7zy", premium, "seedance_v2.5_full", "private"},
			} {
				ch := &model.Channel{Name: "not-public-" + spec.plugin, Group: spec.group, Key: "fixture", Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled, Models: spec.id}
				if spec.target != "" {
					mapping, err := common.Marshal(map[string]string{spec.id: spec.target})
					require.NoError(t, err)
					ch.ModelMapping = common.GetPointer(string(mapping))
				}
				ch.SetSetting(dto.ChannelSettings{TaskPluginKey: spec.plugin})
				require.NoError(t, ch.Insert())
				if spec.plugin == "miliapi" && spec.id == premium {
					mili = ch
				}
			}
			model.InitChannelCache()
			model.InvalidatePricingCache()
			pools := catalog()
			require.Len(t, pools, 2)
			for _, id := range []string{value, premium} {
				idx := slices.IndexFunc(pools, func(entry canvasCatalogModel) bool { return entry.ID == id })
				require.GreaterOrEqual(t, idx, 0)
				entry := pools[idx]
				require.Equal(t, id, entry.ID)
				assert.True(t, entry.ParametersAuthoritative)
				assert.Equal(t, []string{"video"}, entry.Capabilities)
				assert.Equal(t, "720p", entry.Parameters["resolution"].Default)
				ratios := []string{"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}
				duration := canvasMediaParameter{Min: 5, Max: 30, Default: "5"}
				maxMedia := 50
				if id == premium {
					ratios = []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9", "auto"}
					duration = canvasMediaParameter{Min: 4, Max: 30, Default: "5"}
					maxMedia = 30
				}
				assert.Equal(t, ratios, entry.Parameters["aspect_ratio"].Values)
				assert.Equal(t, duration, entry.Parameters["duration"])
				assert.Equal(t, maxMedia, entry.Parameters["reference_media"].Max)
				assert.Equal(t, 30, entry.Parameters["images"].Max)
				assert.Equal(t, 10, entry.Parameters["videos"].Max)
				assert.Equal(t, 10, entry.Parameters["audios"].Max)
				assert.NotContains(t, entry.Parameters, "first_frame")
				require.NotNil(t, entry.Price)
				assert.Equal(t, []canvasPriceAmount{{Unit: "request", Amount: map[string]float64{value: 4.6, premium: 5.5}[id]}}, entry.Price.Estimate)
			}
			assert.Equal(t, 2, pools[slices.IndexFunc(pools, func(entry canvasCatalogModel) bool { return entry.ID == premium })].Parameters["reference_clips"].MinClipSeconds)
			require.NoError(t, db.Model(mili).Update("status", common.ChannelStatusManuallyDisabled).Error)
			pools = catalog()
			require.Len(t, pools, 1)
			assert.Equal(t, value, pools[0].ID)
			assert.Zero(t, pools[0].Parameters["reference_clips"].MinClipSeconds)
			assert.Equal(t, "720p", pools[0].Parameters["resolution"].Default)
			// The client keeps the official ID while this channel pins an Ark price offer.
			const flash = "doubao-seedance-2-5-flash-261115"
			mapped, err := common.Marshal(map[string]string{flash: flash + "-tier46"})
			require.NoError(t, err)
			ch := &model.Channel{Name: "not-public-ark", Group: "default", Key: "fixture", Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled, Models: flash, ModelMapping: common.GetPointer(string(mapped))}
			ch.SetSetting(dto.ChannelSettings{TaskPluginKey: "doubao"})
			require.NoError(t, ch.Insert())
			require.NoError(t, db.Model(token).Update("model_limits", flash).Error)
			model.InitChannelCache()
			model.InvalidatePricingCache()
			entries := catalog()
			require.Len(t, entries, 1)
			assert.Equal(t, flash, entries[0].ID)
			assert.Equal(t, []string{"720p"}, entries[0].Parameters["resolution"].Values)
			require.NotNil(t, entries[0].Price)
			engine.GET("/api/pricing", GetPricing)
			rec := httptest.NewRecorder()
			engine.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/pricing", nil))
			require.Equal(t, http.StatusOK, rec.Code)
			var square struct{ Data []catalogPricingModel }
			require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &square))
			idx := slices.IndexFunc(square.Data, func(p catalogPricingModel) bool { return p.ModelName == flash })
			require.GreaterOrEqual(t, idx, 0)
			row := square.Data[idx]
			assert.NotContains(t, rec.Body.String(), "-tier46")
			assert.Contains(t, row.SupportedEndpointTypes, constant.EndpointTypeArkVideo)
			assert.Contains(t, row.SupportedEndpointTypes, constant.EndpointTypeOpenAIVideo)
			assert.Contains(t, row.BillingExpr, "25.392")
			assert.Contains(t, row.BillingExpr, "15.456")
			assert.NotEmpty(t, row.VideoSpecs)
			assert.NotEmpty(t, row.Description)
			// An additional channel selling the unmapped model makes a single discounted quote incorrect.
			unbound := &model.Channel{Type: constant.ChannelTypeTaskPlugin}
			unbound.SetSetting(dto.ChannelSettings{TaskPluginKey: "doubao"})
			original := model.Pricing{ModelName: flash}
			assert.Equal(t, original, catalogReachablePricing(original, []*model.Channel{ch, unbound}, jsplugin.DefaultRegistry.Generation()))
		})
	}
}

func TestCanvasLecAPIDirectVideoRatios(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	assert.NotContains(t, plugin.Meta.Models, "seedance-2-5-per-token", "the only upstream for this legacy pool was retired")
	for _, tc := range []struct {
		name   string
		ratios []string
	}{
		{"mg-seedance-2-5", []string{"21:9", "16:9", "4:3", "1:1", "3:4", "9:16"}},
		{"mf-seedance-2-5-gz", []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}},
		{"mjs-seedance-2-0-full", []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}},
		{"mjs-seedance-2-0-fast", []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}},
		{"mjs-seedance-2-0-mini", []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}},
		{"ml-wan-3", []string{"16:9", "9:16", "1:1", "4:3", "3:4", "21:9"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			defaults, ok := plugin.Meta.DefaultsForModel(tc.name)
			require.True(t, ok)
			for _, lang := range []string{"en", "zh"} {
				params := canvasDocumentedParameters(defaults.Description[lang], "video", 0)
				assert.Equal(t, tc.ratios, params["aspect_ratio"].Values, lang)
				assert.Equal(t, "16:9", params["aspect_ratio"].Default, lang)
				assert.NotEmpty(t, params["resolution"].Values, lang)
				assert.Positive(t, params["duration"].Max, lang)
			}
		})
	}
}

func TestCanvasLecAPIImageReferenceLimits(t *testing.T) {
	generation := jsplugin.DefaultRegistry.Generation()
	plugin, ok := generation.Get("lecapi")
	require.True(t, ok)
	channel := &model.Channel{Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled}
	channel.SetSetting(dto.ChannelSettings{TaskPluginKey: "lecapi"})
	for _, tc := range []struct {
		model string
		max   int
	}{
		{"s9-image-2", 9},
		{"nw-image-2-5", 9},
		{"nw-image-2-6", 9},
		{"nw-nano-banana-2-1", 9},
		{"tinysnow-banana-3-1", 9},
		{"tinysnow-banana-3", 9},
		{"tinysnow-nano-banana-3", 9},
		{"ty-nano-banana-3", 9},
		{"ty-seedream-5-5", 8},
	} {
		t.Run(tc.model, func(t *testing.T) {
			defaults, ok := plugin.Meta.DefaultsForModel(tc.model)
			require.True(t, ok)
			for _, lang := range []string{"en", "zh"} {
				capabilities, params, _, _ := canvasMediaCapabilities(generation, tc.model, defaults.Description[lang], []*model.Channel{channel})
				require.Equal(t, []string{"image"}, capabilities)
				assert.Equal(t, tc.max, params["images"].Max, lang)
				if tc.model == "tinysnow-nano-banana-3" {
					assert.Contains(t, params["background"].Values, "auto", lang)
					assert.Contains(t, params["thinking_level"].Values, "high", lang)
				}
				if tc.model == "ty-nano-banana-3" {
					assert.NotContains(t, params, "background", lang)
					assert.NotContains(t, params, "thinking_level", lang)
				}
			}
		})
	}
	for _, tc := range []struct {
		model, description string
		max                int
	}{
		{"s9-image-2", "images: up to 2 items", 2},
		{"s9-image-2", "images: not supported by this model", 0},
		{"ty-seedream-5-5", "images: public HTTPS URLs", 1},
	} {
		_, params, _, _ := canvasMediaCapabilities(generation, tc.model, tc.description, []*model.Channel{channel})
		assert.Equal(t, tc.max, params["images"].Max, tc.model+": "+tc.description)
	}
}

func TestCanvasLayeredImageWireContract(t *testing.T) {
	const name = "tinysnow-nano-banana-3"
	plugin, ok := jsplugin.DefaultRegistry.Generation().Get("lecapi")
	require.True(t, ok)
	controls, _ := canvasRouteContract(plugin.Meta, name, name, "Custom display description", "image", &model.Channel{})
	assert.Contains(t, controls["background"].Values, "auto")
	assert.Contains(t, controls["thinking_level"].Values, "high")
	declared, ok := plugin.Meta.DefaultsForModel(name)
	require.True(t, ok)
	mapping := `{"tinysnow-nano-banana-3":"alias","alias":"lec-ty-nano-banana-3"}`
	controls, _ = canvasRouteContract(plugin.Meta, name, name, declared.Description["en"], "image", &model.Channel{ModelMapping: &mapping})
	assert.NotContains(t, controls, "background")
	assert.NotContains(t, controls, "thinking_level")
	for _, operation := range []string{"generate", "edit"} {
		t.Run(operation, func(t *testing.T) {
			path := "/v1/images/generations"
			body := map[string]any{
				"model": name, "prompt": "Three aligned layers", "aspect_ratio": "16:9",
				"resolution": "2K", "background": "auto", "thinking_level": "high",
			}
			if operation == "edit" {
				path = "/v1/images/edits"
				body["images"] = []any{"https://media.example/scene.png"}
			}
			binding, found := jsplugin.DefaultRegistry.Generation().LookupEndpoint(http.MethodPost, path, name)
			require.True(t, found)
			require.Equal(t, "openai_image", binding.Protocol)
			decoder := map[string]any{"operation": operation, "model": name, "body": map[string]any{"kind": "json", "value": body}}
			var intent struct{ RequestBody map[string]any }
			require.NoError(t, binding.Plugin.Engine.CallPathInto(t.Context(), &intent, "protocols", []string{binding.Protocol, "decodeRequest"}, decoder))
			var submit struct{ Body map[string]any }
			require.NoError(t, binding.Plugin.Engine.CallInto(t.Context(), &submit, "buildSubmitRequest", map[string]any{
				"model": name, "upstreamModel": name, "baseUrl": "https://vendor.example", "requestBody": intent.RequestBody,
			}))
			assert.Equal(t, "high", submit.Body["thinking_level"])
			assert.Equal(t, "auto", submit.Body["background"])
			assert.Equal(t, "2K", submit.Body["resolution"])
			assert.Equal(t, "16:9", submit.Body["aspect_ratio"])
			assert.Equal(t, body["images"], submit.Body["images"])
			assert.NotContains(t, submit.Body, "num_layers")
			assert.NotContains(t, submit.Body, "n")
		})
	}
}

func TestCanvasLecAPIVideoFramesFollowUpstreamModel(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	for _, name := range []string{"ap-muse-video-720-10s", "am-minimax-h3-official", "ml-wan-3", "ms-minimax-h3"} {
		_, frames := canvasPluginVideoContract(plugin.Meta, name, &model.Channel{})
		assert.Equal(t, 2, frames, name)
	}
	mapping := `{"custom":"route","route":"lec-ml-wan-3","ml-wan-3":"mg-seedance-2-5"}`
	channel := &model.Channel{ModelMapping: &mapping}
	_, frames := canvasPluginVideoContract(plugin.Meta, "custom", channel)
	assert.Equal(t, 2, frames)
	for _, name := range []string{"ml-wan-3", "seedance-2-5-01", "seedance-2-5-per-token"} {
		_, frames := canvasPluginVideoContract(plugin.Meta, name, channel)
		assert.Zero(t, frames, name)
	}
}

func TestCanvasModelCatalogPriceSummary(t *testing.T) {
	group := modelListGroups{userGroup: "default", ownerGroups: []string{"default"}}
	for _, tc := range []struct {
		name, expression string
		want             []canvasPriceRate
		varies           bool
	}{
		{"fixed", `tier("x", fixed(0.12)) * image_count`, []canvasPriceRate{{Unit: "image", Min: 0.12, Max: 0.12}}, false},
		{"second", `u("resolution") == "720p" ? tier("x", u("seconds") * 0.4) : tier("y", u("seconds") * 0.84)`, []canvasPriceRate{{Unit: "second", Min: 0.4, Max: 0.84}}, true},
		{"token", `tier("x", u("tokens") * 26.625 / 1000000)`, []canvasPriceRate{{Unit: "video_tokens", Min: 26.625, Max: 26.625}}, false},
		{"dynamic", `tier("x", u("seconds") * 0.4) * (hour("UTC") == 9 ? 2 : 1)`, nil, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := model.Pricing{EnableGroup: []string{"default"}, BillingExpr: tc.expression}
			if tc.name != "fixed" {
				item.BillingUsageSchema = map[string]jsplugin.UsageFieldSchema{"seconds": {Unit: "second"}, "tokens": {Unit: "token"}}
			}
			price := canvasPriceSummary(item, group, nil, nil, false, nil)
			require.NotNil(t, price)
			assert.Equal(t, tc.want, price.Rates)
			assert.Equal(t, tc.varies, price.Varies)
		})
	}
}

func TestCanvasCatalogOnlyQuotesWalletCost(t *testing.T) {
	groups := modelListGroups{userGroup: "default", ownerGroups: []string{"default"}}
	item := model.Pricing{EnableGroup: []string{"default"}, BillingExpr: `tier("request", fixed(0.006))`}
	quote := canvasPriceSummary(item, groups, nil, nil, false, nil)
	require.NotNil(t, quote)
	assert.Equal(t, []canvasPriceAmount{{Unit: "request", Amount: 0.006}}, quote.Estimate)
	data, err := common.Marshal(quote)
	require.NoError(t, err)
	assert.NotContains(t, string(data), "mcp_max_micros")
}

// A job queued before the upgrade must still honor its approved ceiling.
func TestCanvasLegacyMCPJobGuardsActualRoute(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	assert.Nil(t, service.CheckCanvasMCPBudget(c, nil, nil))
	common.SetContextKey(c, constant.ContextKeyCanvasMaxMicros, int64(125_000))
	assert.NotNil(t, service.CheckCanvasMCPBudget(c, nil, nil))
	expr := `tier("base", fixed(0.125))`
	snap := &billingexpr.BillingSnapshot{ExprString: expr, ExprHash: billingexpr.ExprHashString(expr), GroupRatio: 1, QuotaPerUnit: common.QuotaPerUnit}
	assert.Nil(t, service.CheckCanvasMCPBudget(c, snap, nil))
	snap.GroupRatio = 2
	assert.NotNil(t, service.CheckCanvasMCPBudget(c, snap, nil), "a higher priced retry must be rejected")
	snap.GroupRatio = 1
	snap.ExprString += ` * image_count`
	snap.ExprHash = billingexpr.ExprHashString(snap.ExprString)
	assert.Equal(t, int64(125_000*dto.MaxImageN), service.CanvasMCPMaxMicros(snap, nil))
	snap.ExprString = `tier("base", u("seconds") * 0.125)`
	snap.ExprHash = billingexpr.ExprHashString(snap.ExprString)
	snap.TaskUsageBilling = true
	schema := map[string]jsplugin.UsageFieldSchema{"seconds": {Unit: "second"}}
	assert.Equal(t, int64(450_000_000), service.CanvasMCPMaxMicros(snap, schema))
	snap.ExprString += ` * (hour("UTC") == 9 ? 2 : 1)`
	snap.ExprHash = billingexpr.ExprHashString(snap.ExprString)
	assert.Zero(t, service.CanvasMCPMaxMicros(snap, schema))
}

func TestCanvasModelCatalogCreditEstimateMetadata(t *testing.T) {
	settings := operation_setting.GetGeneralSetting()
	previous, previousRate := *settings, operation_setting.USDExchangeRate
	t.Cleanup(func() {
		*settings = previous
		operation_setting.USDExchangeRate = previousRate
	})
	operation_setting.USDExchangeRate = 7.3
	settings.CustomCurrencyExchangeRate = 2
	groups := modelListGroups{userGroup: "default", ownerGroups: []string{"default"}}
	item := model.Pricing{ModelName: "ap-muse-video-720-10s", ModelPrice: 0.6, QuotaType: 1, EnableGroup: []string{"default"}}
	for _, display := range []string{operation_setting.QuotaDisplayTypeUSD, operation_setting.QuotaDisplayTypeCNY, operation_setting.QuotaDisplayTypeCustom, operation_setting.QuotaDisplayTypeTokens} {
		settings.QuotaDisplayType = display
		price := canvasPriceSummary(item, groups, nil, nil, false, nil)
		require.NotNil(t, price)
		assert.Equal(t, []canvasPriceAmount{{Unit: "request", Amount: 0.6}}, price.Estimate, display)
	}
	assert.Equal(t, "Meta.Color", canvasModelIcon(canvasModelFamily(item.ModelName, "Muse Video · 720p", ""), "Video"))
}

func TestCanvasModelCatalogResolutionEstimate(t *testing.T) {
	groups := modelListGroups{userGroup: "default", ownerGroups: []string{"default"}}
	resolutions := []string{"480p", "720p"}
	schema := map[string]jsplugin.UsageFieldSchema{
		"resolution": {Enum: resolutions}, "video_input": {Enum: []string{"none", "video"}},
		"seconds": {Unit: "second"}, "requests": {Unit: "count"},
	}
	for _, tc := range []struct {
		name, expression string
		want             map[string][]canvasPriceAmount
	}{
		{"per second", `u("resolution") == "480p" ? tier("x", u("seconds") * 0.30) : tier("y", u("seconds") * 0.42)`, map[string][]canvasPriceAmount{
			"480p": {{Unit: "second", Amount: 0.30}}, "720p": {{Unit: "second", Amount: 0.42}},
		}},
		{"per request", `u("resolution") == "720p" ? tier("x", u("requests") * 6.6) : tier("y", u("requests") * 4.2)`, map[string][]canvasPriceAmount{
			"480p": {{Unit: "request", Amount: 4.2}}, "720p": {{Unit: "request", Amount: 6.6}},
		}},
		{"ambiguous only at 720p", `u("resolution") == "720p" && u("video_input") == "video" ? tier("x", u("seconds") * 0.42) : tier("y", u("seconds") * 0.30)`, map[string][]canvasPriceAmount{
			"480p": {{Unit: "second", Amount: 0.30}},
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := model.Pricing{EnableGroup: []string{"default"}, BillingExpr: tc.expression, BillingUsageSchema: schema}
			price := canvasPriceSummary(item, groups, nil, resolutions, true, nil)
			require.NotNil(t, price)
			assert.Empty(t, price.Estimate)
			assert.Equal(t, tc.want, price.EstimatesByResolution)
		})
	}
	t.Run("routes disagree", func(t *testing.T) {
		item := model.Pricing{EnableGroup: []string{"default"}, BillingPluginVariants: []model.PricingPluginVariant{
			{PluginKey: "one", BillingExpr: `tier("x", u("requests") * 4.2)`, BillingUsageSchema: schema},
			{PluginKey: "two", BillingExpr: `tier("x", u("requests") * 6.6)`, BillingUsageSchema: schema},
		}}
		price := canvasPriceSummary(item, groups, map[string]bool{"one": true, "two": true}, resolutions, true, nil)
		require.NotNil(t, price)
		assert.Empty(t, price.Estimate)
		assert.Empty(t, price.EstimatesByResolution)
	})
}

func TestCanvasVideoPriceEstimatesUseSelectedVideoInput(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	groups := modelListGroups{userGroup: "default", ownerGroups: []string{"default"}}
	ark, ok := jsplugin.DefaultRegistry.Get("doubao")
	require.True(t, ok)
	for _, tc := range []struct {
		name, resolution string
		plain, reference []canvasPriceAmount
		tokensPerSecond  int
	}{
		{"aj-wan-3-0", "720p", []canvasPriceAmount{{"second", 0.33}, {"reference_second", 0.33}}, nil, 0},
		{"mf-seedance-2-5-gz", "1080p", []canvasPriceAmount{{"second", 0.61}}, []canvasPriceAmount{{"second", 1.21}}, 0},
		{"ml-wan-3", "720p", []canvasPriceAmount{{"second", 0.29}}, nil, 0},
		{"doubao-seedance-2-5-260628", "1080p", []canvasPriceAmount{{"video_tokens", 77}}, []canvasPriceAmount{{"video_tokens", 46}}, 48_600},
	} {
		t.Run(tc.name, func(t *testing.T) {
			provider := plugin
			if tc.name == "doubao-seedance-2-5-260628" {
				provider = ark
			}
			defaults, ok := provider.Meta.DefaultsForModel(tc.name)
			require.True(t, ok)
			schema, _ := provider.Meta.UsageForModel(tc.name)
			item := model.Pricing{EnableGroup: []string{"default"}, BillingExpr: defaults.BillingExpr, BillingUsageSchema: schema}
			price := canvasPriceSummary(item, groups, nil, schema["resolution"].Enum, true, defaults.VideoTokenEstimate)
			if tc.reference == nil {
				assert.Equal(t, tc.plain, price.EstimatesByResolution[tc.resolution])
				return
			}
			quote := price.VideoEstimatesByResolution[tc.resolution]
			for _, check := range []struct{ got, want []canvasPriceAmount }{{quote.WithoutReference, tc.plain}, {quote.WithReference, tc.reference}} {
				require.Len(t, check.got, len(check.want))
				for i, amount := range check.want {
					assert.Equal(t, amount.Unit, check.got[i].Unit)
					assert.InDelta(t, amount.Amount, check.got[i].Amount, 1e-9)
				}
			}
			if tc.tokensPerSecond > 0 {
				require.NotNil(t, price.VideoTokenEstimate)
				assert.Equal(t, tc.tokensPerSecond, price.VideoTokenEstimate.TokensPerSecond[tc.resolution])
				assert.Equal(t, 4, price.VideoTokenEstimate.ReferenceExtraSeconds)
				assert.Equal(t, 100, price.VideoTokenEstimate.ReferencePercent)
			}
		})
	}
}

func TestCatalogVideoSpecsOnlyQuoteEffectivePrices(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	ark, ok := jsplugin.DefaultRegistry.Get("doubao")
	require.True(t, ok)
	g7, ok := jsplugin.DefaultRegistry.Get("g7zy")
	require.True(t, ok)
	for _, tc := range []struct {
		model, resolution, unit string
		price                   float64
	}{
		{"aj-wan-3-0", "720p", "second", 0.33},
		{"mf-seedance-2-5-gz", "1080p", "second", 0.61},
		{"mg-seedance-2-5", "720p", "request", 4.6},
		{"doubao-seedance-2-5-260628", "1080p", "video_tokens", 77},
		{"jw-seedance-2-0-fast", "720p", "request", 1.1},
		{"ms-minimax-h3-upscale", "2K", "second", 0.09},
		{"sd25-full-per-video", "720p", "request", 3.5},
		{"sd25-full-per-video", "1080p", "request", 5},
		{"sd25-full-per-video", "2k", "request", 6},
		{"sd25-full-per-video", "4k", "request", 7.5},
	} {
		provider := plugin
		switch tc.model {
		case "doubao-seedance-2-5-260628":
			provider = ark
		case "sd25-full-per-video":
			provider = g7
		}
		defaults, ok := provider.Meta.DefaultsForModel(tc.model)
		require.True(t, ok)
		schema, _ := provider.Meta.UsageForModel(tc.model)
		item := model.Pricing{VideoSpecs: defaults.VideoSpecs, BillingExpr: `tier("global", u("requests") * 99.0)`, BillingPluginVariants: []model.PricingPluginVariant{{BillingMode: "tiered_expr", BillingExpr: defaults.BillingExpr, BillingUsageSchema: schema}}}
		specs := catalogVideoSpecs(item)
		idx := slices.IndexFunc(specs, func(s catalogVideoSpec) bool { return s.Resolution == tc.resolution })
		require.NotEqual(t, -1, idx, "%s %s", tc.model, tc.resolution)
		spec := specs[idx]
		require.NotEmpty(t, spec.WithoutReference)
		assert.Equal(t, tc.unit, spec.WithoutReference[0].Unit)
		assert.InDelta(t, tc.price, spec.WithoutReference[0].Amount, 1e-9)
		if tc.model == "aj-wan-3-0" {
			assert.True(t, spec.Preferred)
			assert.Contains(t, spec.WithReference, canvasPriceAmount{Unit: "reference_second", Amount: 0.33})
		}
		if tc.model == "mf-seedance-2-5-gz" {
			assert.Equal(t, []canvasPriceAmount{{"second", 1.21}}, spec.WithReference)
		}
		item.BillingPluginVariants[0].BillingExpr = `tier("custom", u("seconds") * u("seconds"))`
		assert.Empty(t, catalogVideoSpecs(item), "never substitute the global price for an unquotable provider override")
	}
}

func TestMJAPIImageCanvasParameters(t *testing.T) {
	plugin, ok := jsplugin.DefaultRegistry.Get("mjapi")
	require.True(t, ok)
	for _, name := range []string{"gpt-image-2-per-image-0.02", "gpt-image-2.5", "gpt-image-2.6"} {
		for _, language := range []string{"en", "zh"} {
			t.Run(name+"/"+language, func(t *testing.T) {
				description := plugin.Meta.ModelDefaults[name].Description[language]
				params, _ := canvasRouteContract(plugin.Meta, name, name, description, "image", &model.Channel{})
				assert.Equal(t, []string{"1:1", "4:3", "3:4", "16:9", "9:16", "3:1", "1:3"}, params["aspect_ratio"].Values)
				assert.Equal(t, "1:1", params["aspect_ratio"].Default)
				assert.Equal(t, []string{"1K", "2K", "4K"}, params["resolution"].Values)
				assert.Equal(t, canvasMediaParameter{Min: 1, Max: 2, Default: "1"}, params["n"])
				assert.Equal(t, 10, params["images"].Max)
			})
		}
	}
}

func TestCatalogImageSpecsQuoteImageAndRequestPrices(t *testing.T) {
	source, err := builtinplugins.Source("lecapi")
	require.NoError(t, err)
	plugin, err := jsplugin.NewRegistry().RegisterFactory(source, jsplugin.Options{Key: "lecapi"})
	require.NoError(t, err)
	for _, tc := range []struct {
		name, res, size, action, unit string
		amount                        float64
		min, max, outputs             int
	}{
		{"s9-image-2", "1K", "", "", "image", 0.13, 0, -1, 10},
		{"nw-image-2", "4K", "", "", "request", 0.15, 0, -1, 0},
		{"ty-seedream-5-5", "2K", "", "", "request", 0.23, 0, 8, 0},
		{"sl-midjourney", "", "0.25", "imagine", "request", 0.55, 0, 10, 0},
		{"sl-midjourney", "", "0.25", "blend", "request", 0.58, 1, 10, 0},
	} {
		t.Run(tc.name+"/"+tc.res+tc.action, func(t *testing.T) {
			d, ok := plugin.Meta.DefaultsForModel(tc.name)
			require.True(t, ok)
			schema, _ := plugin.Meta.UsageForModel(tc.name)
			item := model.Pricing{ImageSpecs: d.ImageSpecs, BillingExpr: `u("requests")*99`, BillingPluginVariants: []model.PricingPluginVariant{{BillingExpr: d.BillingExpr, BillingUsageSchema: schema}}}
			rows := catalogImageSpecs(item)
			i := slices.IndexFunc(rows, func(s catalogImageSpec) bool {
				return s.Resolution == tc.res && s.ImageSize == tc.size && s.Action == tc.action
			})
			require.NotEqual(t, -1, i)
			row := rows[i]
			assert.Equal(t, canvasPriceAmount{Unit: tc.unit, Amount: tc.amount}, row.Rate)
			assert.Equal(t, tc.min, row.MinImages)
			assert.Equal(t, tc.outputs, row.MaxOutputs)
			if tc.max < 0 {
				assert.Nil(t, row.MaxImages)
			} else {
				require.NotNil(t, row.MaxImages)
				assert.Equal(t, tc.max, *row.MaxImages)
			}
			item.BillingPluginVariants[0].BillingExpr = `tier("override",u("requests")*1.25)`
			require.Equal(t, canvasPriceAmount{"request", 1.25}, catalogImageSpecs(item)[i].Rate)
			item.BillingPluginVariants[0].BillingExpr = `p * 2.0 + c * 5.0`
			assert.Empty(t, catalogImageSpecs(item), "token fees must not be presented as an image rate")
		})
	}
}

func TestCanvasModelFamilies(t *testing.T) {
	for _, tc := range []struct{ id, name, series, want string }{
		{"sd25f", "Seedance 2.5 Flash · 720p", "Seedance 2.5", "seedance-2.5-flash"},
		{"ap-seedance-2-0-ot-fast", "Seedance 2.0 Fast · Token", "Seedance 2.0", "seedance-2.0-fast"},
		{"seedance-2-0-mini-b1-480p", "", "", "seedance-2.0-mini"},
		{"aj-wan-3-0", "Wan 3.0", "", "wan3"},
		{"ms-minimax-h3", "MiniMax H3 · Generate", "", "MiniMax H3"},
		{"mf-magi-2", "Magi-2 · MF", "", "Magi-2"},
		{"mg-magi-2", "Magi-2", "", "Magi-2"},
		{"vm-magi2", "Magi-2 · VM", "", "Magi-2"},
		{"fh-magi2", "Magi-2 · FH", "", "Magi-2"},
		{"magi-2-per-second", "Magi-2 · 按秒", "", "Magi-2"},
		{"mf-magi-2", "Magi-2 · MF", "自定义系列", "自定义系列"},
		{"tk-magi-2-official", "", "", "Magi-2"},
		{"aj-happywan-preview", "HappyWan Preview（AJ）", "", "HappyWan"},
		{"gt-happywan", "HappyWan（官渠）", "", "HappyWan"},
		{"hj-happy-wan-30s", "", "", "HappyWan"},
		{"vtd-happy-horse-2-0", "", "", "HappyHorse"},
		{"ap-kling-4-5-preview", "Kling 4.5 Preview（AP）", "", "Kling"},
		{"custom-name", "Kling4.0（JL）", "", "Kling"},
		{"mw-vidu-q4-nopeak", "", "", "Vidu"},
		{"chan-vidu1.5", "", "", "Vidu"},
		{"nw-grok-video-1-5", "", "", "Grok"},
		{"am-pixverse-v7", "Kung Fu Santa（PixVerse V7）（AM）", "", "PixVerse"},
		{"mw-midjourney-8-2", "", "", "Midjourney"},
		{"mf-video-upscale", "", "", "画质与人脸工具"},
		{"ty-face-processing-1-0", "", "", "画质与人脸工具"},
		{"gt-kling-4-5-preview", "", "自定义系列", "自定义系列"},
		{"sparkling-video", "", "", ""},
		{"mf-gemini-omni", "Gemini Omni Flash", "", "Gemini Omni"},
		{"muse-zr-700", "Muse Video · Character", "", "Muse"},
		{"nw-image-2", "Image 2 · 画质可调", "", "gpt-image-2"},
		{"ac-seedream-5-0", "", "", "seedream"},
		{"tinysnow-banana-3", "Nano Banana Pro", "", "banana"},
		{"other-model", "", "自定义系列", "自定义系列"},
	} {
		t.Run(tc.id, func(t *testing.T) {
			assert.Equal(t, tc.want, canvasModelFamily(tc.id, tc.name, tc.series))
		})
	}
}

func canvasRequest(t *testing.T, handler gin.HandlerFunc, bearer string, input any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := common.Marshal(input)
	require.NoError(t, err)
	response := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(response)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/canvas", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request.Header.Set("Authorization", "Bearer "+bearer)
	handler(c)
	return response
}

func canvasUserSession(t *testing.T, db *gorm.DB) (*model.User, string) {
	t.Helper()
	user := &model.User{Username: "creator", Email: "creator@example.com", DisplayName: "Creator", Status: common.UserStatusEnabled, Role: common.RoleCommonUser, Group: "default", AuthVersion: 1, AffCode: "creator", Quota: 1234567, UsedQuota: 12345}
	require.NoError(t, db.Create(user).Error)
	session := model.UserSession{SID: "canvas-browser-session", UserID: user.Id, Version: 1, UserAuthVersion: 1, Status: model.UserSessionStatusActive, ExpiresAt: time.Now().Add(time.Hour).Unix()}
	require.NoError(t, db.Create(&session).Error)
	token, _, err := service.IssueAccessToken(service.AuthIdentity{UserID: user.Id, SessionID: session.SID, UserAuthVersion: 1, SessionVersion: 1})
	require.NoError(t, err)
	return user, token
}

func canvasAuthorizeCode(t *testing.T, bearer string) string {
	t.Helper()
	response := canvasRequest(t, CanvasAuthorize, bearer, map[string]any{
		"redirect_uri": "https://canvas.stolas.cc/api/auth/stolas/callback", "state": "browser-bound-state",
		"code_challenge": "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "code_challenge_method": "S256",
	})
	require.Equal(t, http.StatusOK, response.Code, response.Body.String())
	var result struct {
		Data struct {
			RedirectURL string `json:"redirect_url"`
		}
	}
	require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
	redirect, err := url.Parse(result.Data.RedirectURL)
	require.NoError(t, err)
	assert.Equal(t, "https", redirect.Scheme)
	assert.Equal(t, "canvas.stolas.cc", redirect.Host)
	assert.Equal(t, "/api/auth/stolas/callback", redirect.Path)
	assert.Equal(t, "browser-bound-state", redirect.Query().Get("state"))
	assert.Len(t, redirect.Query(), 2, "redirect contains only code and browser state")
	assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
	require.NotEmpty(t, redirect.Query().Get("code"))
	return redirect.Query().Get("code")
}

func canvasExchangeInput(code string) map[string]string {
	return map[string]string{"code": code, "code_verifier": "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk", "redirect_uri": "https://canvas.stolas.cc/api/auth/stolas/callback"}
}

func TestCanvasCreditMigrationDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip(dialect.env + " is not configured")
			}
			db := canvasDatabase(t, dialect.kind, dsn)
			owner := model.User{Username: "migration-owner", AffCode: "origin", Status: common.UserStatusEnabled, Quota: 20}
			other := model.User{Username: "migration-other", AffCode: "other", Status: common.UserStatusEnabled}
			require.NoError(t, db.Create(&owner).Error)
			require.NoError(t, db.Create(&other).Error)
			for range 2 {
				require.NoError(t, db.AutoMigrate(&model.CanvasCreditMigration{}))
			}
			oldRate, oldUnit := operation_setting.USDExchangeRate, common.QuotaPerUnit
			t.Cleanup(func() { operation_setting.USDExchangeRate, common.QuotaPerUnit = oldRate, oldUnit })
			operation_setting.USDExchangeRate, common.QuotaPerUnit = 7.3, 500000
			router := gin.New()
			router.POST("/api/canvas/credit-migration", CanvasCreditMigration)
			apply := func(input model.CanvasCreditMigration, wantStatus int) {
				t.Helper()
				body, err := common.Marshal(input)
				require.NoError(t, err)
				request := httptest.NewRequest(http.MethodPost, "/api/canvas/credit-migration", bytes.NewReader(body))
				request.Header.Set("Content-Type", "application/json")
				secret := os.Getenv("STOLAS_CANVAS_CLIENT_SECRET")
				request.Header.Set("Authorization", "Bearer "+secret)
				request.Header.Set("X-Stolas-Client-Secret", secret)
				response := httptest.NewRecorder()
				router.ServeHTTP(response, request)
				require.Equal(t, wantStatus, response.Code, response.Body.String())
			}
			request := model.CanvasCreditMigration{ID: strings.Repeat("a", 64), UserID: owner.Id, CNYMicros: 7_300_000}
			apply(request, http.StatusOK)
			operation_setting.USDExchangeRate = 9
			apply(request, http.StatusOK)
			request.UserID = other.Id
			apply(request, http.StatusConflict)
			require.NoError(t, db.First(&owner, owner.Id).Error)
			assert.Equal(t, 500020, owner.Quota)
			require.NoError(t, db.First(&other, other.Id).Error)
			assert.Zero(t, other.Quota)

			// A rejected credit cannot leave a receipt that would swallow delivery after the balance changes.
			request = model.CanvasCreditMigration{ID: strings.Repeat("b", 64), UserID: owner.Id, CNYMicros: 1}
			require.NoError(t, db.Model(&owner).UpdateColumn("quota", common.MaxWalletQuota).Error)
			apply(request, http.StatusConflict)
			require.NoError(t, db.First(&owner, owner.Id).Error)
			assert.Equal(t, common.MaxWalletQuota, owner.Quota)
			var receipt model.CanvasCreditMigration
			require.ErrorIs(t, db.First(&receipt, "id = ?", request.ID).Error, gorm.ErrRecordNotFound)
			require.NoError(t, db.Model(&owner).UpdateColumn("quota", common.MaxWalletQuota-1).Error)
			apply(request, http.StatusOK)
			apply(request, http.StatusOK)
			require.NoError(t, db.First(&owner, owner.Id).Error)
			assert.Equal(t, common.MaxWalletQuota, owner.Quota)
			require.NoError(t, db.First(&receipt, "id = ?", request.ID).Error)
			assert.Equal(t, 1, receipt.Quota)
		})
	}
}

func TestCanvasIdentityReadsCurrentRoleAndRequiresBridgeAndDefaultAssociation(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := canvasDatabase(t, dialect.kind, os.Getenv(dialect.env))
			user, _ := canvasUserSession(t, db)
			var token *model.Token
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error {
				_, initialized, err := model.EnsureCanvasDefaultTokenWithTx(tx, user.Id)
				token = initialized
				return err
			}))
			engine := gin.New()
			verifiedTokenID := token.Id
			engine.GET("/api/canvas/identity", func(c *gin.Context) {
				c.Set("id", user.Id)
				c.Set("token_id", verifiedTokenID)
				CanvasIdentity(c)
			})
			read := func(secret, key string) *httptest.ResponseRecorder {
				request := httptest.NewRequest(http.MethodGet, "/api/canvas/identity", nil)
				request.Header.Set("Authorization", "Bearer "+key)
				request.Header.Set("X-Stolas-Client-Secret", secret)
				response := httptest.NewRecorder()
				engine.ServeHTTP(response, request)
				return response
			}
			secret := os.Getenv("STOLAS_CANVAS_CLIENT_SECRET")
			assert.Equal(t, http.StatusUnauthorized, read("", "sk-"+token.Key).Code)
			verifiedTokenID = token.Id + 999
			assert.Equal(t, http.StatusUnauthorized, read(secret, "sk-"+token.Key).Code)
			verifiedTokenID = token.Id
			for _, role := range []int{common.RoleAdminUser, common.RoleRootUser, common.RoleCommonUser} {
				require.NoError(t, db.Model(&model.User{}).Where("id = ?", user.Id).Update("role", role).Error)
				response := read(secret, "sk-"+token.Key)
				require.Equal(t, http.StatusOK, response.Code, response.Body.String())
				var result struct {
					Data service.CanvasUser `json:"data"`
				}
				require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
				var fields struct {
					Data map[string]any `json:"data"`
				}
				require.NoError(t, common.Unmarshal(response.Body.Bytes(), &fields))
				assert.Len(t, fields.Data, 3, "identity exposes only id, status and role")
				assert.Equal(t, role, result.Data.Role)
				assert.Equal(t, user.Id, result.Data.ID)
				assert.NotContains(t, response.Body.String(), token.Key)
				assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			}
			require.NoError(t, db.Model(&model.Token{}).Where("id = ?", token.Id).Update("expired_time", time.Now().Add(-time.Minute).Unix()).Error)
			assert.Equal(t, http.StatusUnauthorized, read(secret, "sk-"+token.Key).Code)
			require.NoError(t, db.Model(&model.Token{}).Where("id = ?", token.Id).Update("expired_time", -1).Error)
			require.NoError(t, db.Model(&model.User{}).Where("id = ?", user.Id).Update("status", common.UserStatusDisabled).Error)
			assert.Contains(t, []int{http.StatusUnauthorized, http.StatusForbidden}, read(secret, "sk-"+token.Key).Code)
		})
	}
}

func TestCanvasAuthorizationSecurity(t *testing.T) {
	for _, tc := range []string{"success and replay", "wrong verifier", "wrong callback", "wrong client", "expired", "revoked session", "auth version changed", "disabled user", "revoked key", "deleted key", "cross user key", "PAT rejected", "disabled config"} {
		t.Run(tc, func(t *testing.T) {
			db := canvasDatabase(t, "sqlite", "")
			user, bearer := canvasUserSession(t, db)
			if tc == "PAT rejected" {
				response := canvasRequest(t, CanvasAuthorize, "management-pat", map[string]string{})
				assert.Equal(t, http.StatusUnauthorized, response.Code)
				return
			}
			if tc == "disabled config" {
				t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", "too-short")
				response := canvasRequest(t, CanvasAuthorize, bearer, map[string]string{})
				assert.Equal(t, http.StatusServiceUnavailable, response.Code)
				return
			}
			code := canvasAuthorizeCode(t, bearer)
			input, secret := canvasExchangeInput(code), os.Getenv("STOLAS_CANVAS_CLIENT_SECRET")
			switch tc {
			case "wrong verifier":
				input["code_verifier"] = strings.Repeat("x", 43)
			case "wrong callback":
				input["redirect_uri"] += "?evil=true"
			case "wrong client":
				secret = "wrong-client-secret"
			case "expired":
				require.NoError(t, db.Model(&model.AuthFlow{}).Where("user_id = ?", user.Id).Update("expires_at", time.Now().Add(-time.Minute)).Error)
			case "revoked session":
				require.NoError(t, db.Model(&model.UserSession{}).Where("user_id = ?", user.Id).Update("revoked_at", time.Now().Unix()).Error)
			case "auth version changed":
				require.NoError(t, db.Model(user).Update("auth_version", 2).Error)
			case "disabled user":
				require.NoError(t, db.Model(user).Update("status", common.UserStatusDisabled).Error)
			case "revoked key", "deleted key", "cross user key":
				require.NoError(t, db.Transaction(func(tx *gorm.DB) error { _, _, err := model.EnsureCanvasDefaultTokenWithTx(tx, user.Id); return err }))
				var token model.Token
				require.NoError(t, db.Where("user_id = ?", user.Id).First(&token).Error)
				if tc == "deleted key" {
					require.NoError(t, db.Delete(&token).Error)
				} else if tc == "cross user key" {
					require.NoError(t, db.Model(&token).Update("user_id", user.Id+100).Error)
				} else {
					require.NoError(t, db.Model(&token).Update("status", common.TokenStatusDisabled).Error)
				}
			}
			response := canvasRequest(t, CanvasExchange, secret, input)
			assert.Equal(t, "no-store", response.Header().Get("Cache-Control"))
			if tc != "success and replay" {
				assert.NotEqual(t, http.StatusOK, response.Code, response.Body.String())
				assert.NotContains(t, response.Body.String(), `"key":`)
				if tc == "wrong verifier" || tc == "wrong callback" || tc == "wrong client" {
					retry := canvasRequest(t, CanvasExchange, os.Getenv("STOLAS_CANVAS_CLIENT_SECRET"), canvasExchangeInput(code))
					assert.Equal(t, http.StatusOK, retry.Code, retry.Body.String())
				}
				return
			}
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())
			var result struct {
				Data struct {
					User struct {
						ID       int
						Username string
					}
					Token struct {
						ID  int
						Key string
					}
					Wallet struct {
						Quota        int
						UsedQuota    int     `json:"used_quota"`
						QuotaPerUnit float64 `json:"quota_per_unit"`
					}
				}
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
			assert.Equal(t, user.Id, result.Data.User.ID)
			assert.Equal(t, user.Username, result.Data.User.Username)
			assert.Equal(t, 1234567, result.Data.Wallet.Quota)
			assert.Equal(t, 12345, result.Data.Wallet.UsedQuota)
			assert.Positive(t, result.Data.Wallet.QuotaPerUnit)
			assert.True(t, strings.HasPrefix(result.Data.Token.Key, "sk-"))
			assert.NotContains(t, response.Body.String(), "password")
			assert.NotContains(t, response.Body.String(), "auth_version")
			replay := canvasRequest(t, CanvasExchange, secret, input)
			assert.NotEqual(t, http.StatusOK, replay.Code)
		})
	}
}

func TestCanvasExchangeDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := canvasDatabase(t, dialect.kind, os.Getenv(dialect.env))
			_, bearer := canvasUserSession(t, db)
			code := canvasAuthorizeCode(t, bearer)
			statuses := make(chan int, 2)
			var workers sync.WaitGroup
			for range 2 {
				workers.Go(func() {
					response := canvasRequest(t, CanvasExchange, os.Getenv("STOLAS_CANVAS_CLIENT_SECRET"), canvasExchangeInput(code))
					statuses <- response.Code
				})
			}
			workers.Wait()
			close(statuses)
			successes := 0
			for status := range statuses {
				if status == http.StatusOK {
					successes++
				}
			}
			assert.Equal(t, 1, successes, "authorization code must have exactly one successful consumer")
			var count int64
			require.NoError(t, db.Model(&model.Token{}).Count(&count).Error)
			assert.EqualValues(t, 1, count, "concurrent exchange cannot create duplicate defaults")
		})
	}
}

func TestCanvasCredentialManagement(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := canvasDatabase(t, dialect.kind, os.Getenv(dialect.env))
			user, bearer := canvasUserSession(t, db)
			exchange := func() *httptest.ResponseRecorder {
				return canvasRequest(t, CanvasExchange, os.Getenv("STOLAS_CANVAS_CLIENT_SECRET"), canvasExchangeInput(canvasAuthorizeCode(t, bearer)))
			}
			require.Equal(t, http.StatusOK, exchange().Code)
			var owner model.User
			require.NoError(t, db.First(&owner, user.Id).Error)
			require.NotNil(t, owner.DefaultTokenID)
			old, err := model.GetTokenById(*owner.DefaultTokenID)
			require.NoError(t, err)
			// Before dedicated keys had a prefix, only the persisted association identified them.
			old.Key = "legacycanvasmanagementkey"
			require.NoError(t, db.Model(old).Update("key", old.Key).Error)
			legacyRelay := gin.New()
			legacyRelay.GET("/v1/models", middleware.TokenAuth(), func(c *gin.Context) {
				c.Status(http.StatusNoContent)
			})
			useOld := func(bridge string) int {
				request := httptest.NewRequest(http.MethodGet, "/v1/models", nil)
				request.Header.Set("Authorization", "Bearer sk-"+old.Key)
				request.Header.Set("X-Stolas-Client-Secret", bridge)
				response := httptest.NewRecorder()
				legacyRelay.ServeHTTP(response, request)
				return response.Code
			}
			assert.Equal(t, http.StatusUnauthorized, useOld(""))
			assert.Equal(t, http.StatusNoContent, useOld(os.Getenv("STOLAS_CANVAS_CLIENT_SECRET")))

			ordinary := model.Token{UserId: user.Id, Name: old.Name, Key: "ordinary-management-key"}
			require.NoError(t, db.Create(&ordinary).Error)

			listed, err := model.GetAllUserTokens(user.Id, 0, 10)
			require.NoError(t, err)
			require.Len(t, listed, 1)
			assert.Equal(t, ordinary.Id, listed[0].Id)
			count, err := model.CountUserTokens(user.Id)
			require.NoError(t, err)
			assert.EqualValues(t, 1, count)
			found, total, err := model.SearchUserTokens(user.Id, old.Name, "", 0, 10)
			require.NoError(t, err)
			require.Len(t, found, 1)
			assert.Equal(t, ordinary.Id, found[0].Id)
			assert.EqualValues(t, 1, total)
			_, err = model.GetTokenByIds(old.Id, user.Id)
			assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
			keys, err := model.GetTokenKeysByIds([]int{old.Id, ordinary.Id}, user.Id)
			require.NoError(t, err)
			require.Len(t, keys, 1)
			assert.Equal(t, ordinary.Id, keys[0].Id)
			deleted, err := model.BatchDeleteTokens([]int{old.Id, ordinary.Id}, user.Id)
			require.NoError(t, err)
			assert.Equal(t, 1, deleted)
			require.Equal(t, http.StatusOK, exchange().Code)

			// Simulate a user who deleted the key while it was still user-visible.
			require.NoError(t, old.Delete())
			require.Equal(t, http.StatusForbidden, exchange().Code)
			passwordHash, err := common.Password2Hash("fixture-password")
			require.NoError(t, err)
			require.NoError(t, db.Model(user).Update("password", passwordHash).Error)
			require.NoError(t, db.AutoMigrate(&model.TwoFA{}, &model.PasskeyCredential{}, &model.AuditLog{}))
			identity, err := service.ParseAccessToken(bearer)
			require.NoError(t, err)
			engine := gin.New()
			engine.POST("/api/canvas/credential", middleware.UserAuth(), CanvasCredential)
			engine.DELETE("/api/canvas/credential", middleware.UserAuth(), CanvasCredential)
			manage := func(method, proof string) *httptest.ResponseRecorder {
				request := httptest.NewRequest(method, "/api/canvas/credential", nil)
				request.Header.Set("Authorization", "Bearer "+bearer)
				request.Header.Set("X-Security-Proof", proof)
				response := httptest.NewRecorder()
				engine.ServeHTTP(response, request)
				return response
			}
			proof := func(scope string) string {
				binding, err := service.BindVerificationOperation(service.VerificationOperation{Scope: scope})
				require.NoError(t, err)
				verified, err := service.CompleteSecurityVerification(identity, binding, service.VerificationMethodPassword)
				require.NoError(t, err)
				return verified.ProofToken
			}
			assert.Equal(t, http.StatusForbidden, manage(http.MethodPost, "").Code)
			agentOp := service.VerificationOperation{Scope: service.VerificationScopeCanvasAgent, Context: common.RawMessage(`{"target":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","duration":"30d","paidGeneration":false,"live":false,"drama":false}`)}
			binding, err := service.BindVerificationOperation(agentOp)
			require.NoError(t, err)
			verified, err := service.CompleteSecurityVerification(identity, binding, service.VerificationMethodPassword)
			require.NoError(t, err)
			changed := agentOp
			changed.Context = common.RawMessage(strings.Replace(string(agentOp.Context), `"paidGeneration":false`, `"paidGeneration":true`, 1))
			_, err = service.ConsumeOperationProof(verified.ProofToken, identity, changed)
			require.Error(t, err)
			_, err = service.ConsumeOperationProof(verified.ProofToken, identity, agentOp)
			require.NoError(t, err)
			_, err = service.ConsumeOperationProof(verified.ProofToken, identity, agentOp)
			require.Error(t, err, "a proof is single-use")
			recoverProof := proof(service.VerificationScopeCanvasRecover)
			assert.Equal(t, http.StatusForbidden, manage(http.MethodDelete, recoverProof).Code)
			recovered := manage(http.MethodPost, recoverProof)
			require.Equal(t, http.StatusOK, recovered.Code, recovered.Body.String())
			assert.NotContains(t, recovered.Body.String(), `"key":`)
			assert.Equal(t, http.StatusForbidden, manage(http.MethodPost, recoverProof).Code)
			response := exchange()
			require.Equal(t, http.StatusOK, response.Code, response.Body.String())
			var result struct{ Data service.CanvasExchangeData }
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
			assert.NotEqual(t, old.Id, result.Data.Token.ID)
			assert.NotEqual(t, "sk-"+old.Key, result.Data.Token.Key)
			revoked := manage(http.MethodDelete, proof(service.VerificationScopeCanvasRevoke))
			require.Equal(t, http.StatusOK, revoked.Code, revoked.Body.String())
			assert.Equal(t, http.StatusForbidden, exchange().Code)
			_, err = model.ValidateUserToken(strings.TrimPrefix(result.Data.Token.Key, "sk-"))
			assert.Error(t, err)

		})
	}
}

func TestCanvasRegistrationInitializesDefaultToken(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := canvasDatabase(t, dialect.kind, os.Getenv(dialect.env))
			user := model.User{Username: "new-creator", DisplayName: "Creator", Status: common.UserStatusEnabled, Role: common.RoleCommonUser}
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error { return user.InsertWithTx(tx, 0) }))
			var tokens []model.Token
			require.NoError(t, db.Where("user_id = ?", user.Id).Find(&tokens).Error)
			require.Len(t, tokens, 1, "registration must create its default model credential atomically")
			assert.True(t, tokens[0].UnlimitedQuota)
			assert.True(t, tokens[0].AllowUserQuotaQuery)
			assert.Equal(t, "auto", tokens[0].Group)
			assert.False(t, tokens[0].ModelLimitsEnabled)
			assert.Equal(t, int64(-1), tokens[0].ExpiredTime)
		})
	}
}

func TestCanvasDefaultTokenLifecycle(t *testing.T) {
	db := canvasDatabase(t, "sqlite", "")
	previousMode := gin.Mode()
	gin.SetMode(gin.TestMode)
	t.Cleanup(func() { gin.SetMode(previousMode) })
	t.Run("password registration is atomic and does not duplicate legacy initialization", func(t *testing.T) {
		previousGenerate, previousEmail, previousRegister, previousPassword := constant.GenerateDefaultToken, common.EmailVerificationEnabled, common.RegisterEnabled, common.PasswordRegisterEnabled
		constant.GenerateDefaultToken, common.EmailVerificationEnabled, common.RegisterEnabled, common.PasswordRegisterEnabled = true, false, true, true
		t.Cleanup(func() {
			constant.GenerateDefaultToken, common.EmailVerificationEnabled, common.RegisterEnabled, common.PasswordRegisterEnabled = previousGenerate, previousEmail, previousRegister, previousPassword
		})
		response := canvasRequest(t, Register, "", map[string]string{"username": "password-creator", "password": "secure-test-password"})
		require.Equal(t, http.StatusOK, response.Code)
		var result struct{ Success bool }
		require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
		require.True(t, result.Success, response.Body.String())
		var user model.User
		require.NoError(t, db.Where("username = ?", "password-creator").First(&user).Error)
		require.NotNil(t, user.DefaultTokenID)
		var count int64
		require.NoError(t, db.Model(&model.Token{}).Where("user_id = ?", user.Id).Count(&count).Error)
		assert.EqualValues(t, 1, count)
	})
	t.Run("token initialization failure rolls registration back", func(t *testing.T) {
		require.NoError(t, db.Callback().Create().Before("gorm:create").Register("canvas_test_token_failure", func(tx *gorm.DB) {
			if tx.Statement.Table == "tokens" {
				tx.AddError(errors.New("test token persistence failure"))
			}
		}))
		t.Cleanup(func() { require.NoError(t, db.Callback().Create().Remove("canvas_test_token_failure")) })
		for _, transactional := range []bool{false, true} {
			user := model.User{Username: "rollback-creator", Status: common.UserStatusEnabled, Role: common.RoleCommonUser}
			var err error
			if transactional {
				err = db.Transaction(func(tx *gorm.DB) error { return user.InsertWithTx(tx, 0) })
			} else {
				err = user.Insert(0)
			}
			require.Error(t, err)
			var count int64
			require.NoError(t, db.Model(&model.User{}).Where("username = ?", "rollback-creator").Count(&count).Error)
			assert.Zero(t, count)
		}
	})
	t.Run("OAuth registration initializes the associated credential", func(t *testing.T) {
		previousRegister := common.RegisterEnabled
		common.RegisterEnabled = true
		t.Cleanup(func() { common.RegisterEnabled = previousRegister })
		response := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(response)
		c.Request = httptest.NewRequest(http.MethodGet, "/api/oauth/test", nil)
		user, _, err := findOrCreateOAuthUser(c, &authFlowTestOAuthProvider{}, &oauth.OAuthUser{ProviderUserID: "oauth-creator", Username: "oauth-creator", DisplayName: "OAuth Creator"}, &oauth.OAuthToken{}, "")
		require.NoError(t, err)
		require.NotNil(t, user.DefaultTokenID)
		var token model.Token
		require.NoError(t, db.Where("id = ? AND user_id = ?", *user.DefaultTokenID, user.Id).First(&token).Error)
		assert.True(t, token.UnlimitedQuota)
		assert.True(t, token.AllowUserQuotaQuery)
	})
	t.Run("incomplete config leaves registration unchanged", func(t *testing.T) {
		t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", "")
		user := model.User{Username: "ordinary-user", Status: common.UserStatusEnabled, Role: common.RoleCommonUser}
		require.NoError(t, db.Transaction(func(tx *gorm.DB) error { return user.InsertWithTx(tx, 0) }))
		var count int64
		require.NoError(t, db.Model(&model.Token{}).Where("user_id = ?", user.Id).Count(&count).Error)
		assert.Zero(t, count)
		assert.Nil(t, user.DefaultTokenID)
	})
}

func TestCanvasAuthorizeRejectsInvalidClientParameters(t *testing.T) {
	db := canvasDatabase(t, "sqlite", "")
	_, bearer := canvasUserSession(t, db)
	for _, tc := range []struct{ name, field, value string }{
		{"plain PKCE", "code_challenge_method", "plain"},
		{"wrong challenge length", "code_challenge", "abcd"},
		{"missing state", "state", ""},
		{"cross origin redirect", "redirect_uri", "https://evil.example/api/auth/stolas/callback"},
		{"callback query", "redirect_uri", "https://canvas.stolas.cc/api/auth/stolas/callback?next=evil"},
		{"callback fragment", "redirect_uri", "https://canvas.stolas.cc/api/auth/stolas/callback#evil"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := map[string]string{"redirect_uri": "https://canvas.stolas.cc/api/auth/stolas/callback", "state": "browser-bound-state", "code_challenge": "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", "code_challenge_method": "S256"}
			input[tc.field] = tc.value
			response := canvasRequest(t, CanvasAuthorize, bearer, input)
			assert.Equal(t, http.StatusBadRequest, response.Code)
		})
	}
	var count int64
	require.NoError(t, db.Model(&model.AuthFlow{}).Count(&count).Error)
	assert.Zero(t, count, "invalid requests must not create redeemable authorizations")
}

func TestCanvasAuthorizeOnlyAcceptsDashboardBearer(t *testing.T) {
	db := canvasDatabase(t, "sqlite", "")
	require.NoError(t, db.AutoMigrate(&model.UserAccessToken{}, &model.AuditLog{}))
	user, bearer := canvasUserSession(t, db)
	pat, _ := createScopedAccessToken(t, user.Id, 0, "api_key:reveal")
	router := gin.New()
	router.POST("/api/canvas/authorize", middleware.UserAuth(), CanvasAuthorize)
	input := `{"redirect_uri":"https://canvas.stolas.cc/api/auth/stolas/callback","state":"browser-bound-state","code_challenge":"E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM","code_challenge_method":"S256"}`
	for _, tc := range []struct {
		name, authorization string
		want                int
	}{
		{"dashboard bearer", "Bearer " + bearer, http.StatusOK},
		{"valid management PAT", "Bearer " + pat, http.StatusForbidden},
		{"cookie only", "", http.StatusUnauthorized},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodPost, "/api/canvas/authorize", strings.NewReader(input))
			request.Header.Set("Content-Type", "application/json")
			request.Header.Set("Authorization", tc.authorization)
			request.AddCookie(&http.Cookie{Name: service.RefreshCookieName, Value: "canvas-browser-session.cookie"})
			response := httptest.NewRecorder()
			router.ServeHTTP(response, request)
			assert.Equal(t, tc.want, response.Code, response.Body.String())
		})
	}
	var flow model.AuthFlow
	require.NoError(t, db.Where("purpose = ?", model.AuthFlowPurposeCanvas).First(&flow).Error)
	assert.WithinDuration(t, time.Now().Add(time.Minute), flow.ExpiresAt, 5*time.Second, "authorization must expire after one minute")
}

func TestCanvasDefaultCredentialNeverAppearsInSQLLogs(t *testing.T) {
	db := canvasDatabase(t, "sqlite", "")
	user := model.User{Username: "logging-creator", AffCode: "logging", Status: common.UserStatusEnabled}
	require.NoError(t, db.Create(&user).Error)
	var output bytes.Buffer
	verbose := db.Session(&gorm.Session{Logger: logger.New(log.New(&output, "", 0), logger.Config{LogLevel: logger.Info})})
	var token *model.Token
	require.NoError(t, verbose.Transaction(func(tx *gorm.DB) error {
		var err error
		_, token, err = model.EnsureCanvasDefaultTokenWithTx(tx, user.Id)
		return err
	}))
	require.NotNil(t, token)
	assert.NotContains(t, output.String(), token.Key, "credential creation must suppress plaintext SQL parameters even in debug mode")
}

func TestCanvasConfigurationPublicStatus(t *testing.T) {
	for _, tc := range []struct {
		name, origin, secret string
		enabled              bool
		wantOrigin           string
	}{
		{"configured", "https://canvas.stolas.cc/", strings.Repeat("s", 32), true, "https://canvas.stolas.cc"},
		{"missing secret", "https://canvas.stolas.cc", "", false, ""},
		{"short secret", "https://canvas.stolas.cc", "short", false, ""},
		{"http", "http://canvas.stolas.cc", strings.Repeat("s", 32), false, ""},
		{"userinfo", "https://evil@canvas.stolas.cc", strings.Repeat("s", 32), false, ""},
		{"path", "https://canvas.stolas.cc/path", strings.Repeat("s", 32), false, ""},
		{"query", "https://canvas.stolas.cc?x=y", strings.Repeat("s", 32), false, ""},
		{"fragment", "https://canvas.stolas.cc#", strings.Repeat("s", 32), false, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("STOLAS_CANVAS_URL", tc.origin)
			t.Setenv("STOLAS_CANVAS_CLIENT_SECRET", tc.secret)
			response := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(response)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/status", nil)
			GetStatus(c)
			var result struct {
				Data struct {
					Enabled bool   `json:"canvas_enabled"`
					URL     string `json:"canvas_url"`
				}
			}
			require.NoError(t, common.Unmarshal(response.Body.Bytes(), &result))
			assert.Equal(t, tc.enabled, result.Data.Enabled)
			assert.Equal(t, tc.wantOrigin, result.Data.URL)
			if tc.secret != "" {
				assert.NotContains(t, response.Body.String(), tc.secret)
			}
		})
	}
}

func TestCanvasDefaultTokenMigrationDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db, _ := newAuditTestDatabase(t, dialect.kind, os.Getenv(dialect.env))
			connection, err := db.DB()
			require.NoError(t, err)
			t.Cleanup(func() { _ = connection.Close() })
			require.NoError(t, db.AutoMigrate(&releasedAuditUser{}, &model.Token{}))
			// rc.50 adds this persisted field to the rc.33 user fixture above;
			// its remaining differences are validation or ignored Go-only fields.
			require.NoError(t, db.Migrator().AddColumn(&model.User{}, "AccessTokenCreatedAt"))
			legacy := releasedAuditUser{Username: "legacy-creator", DisplayName: "Legacy", AffCode: "legacy", Status: common.UserStatusEnabled, AuthVersion: 1, Group: "default"}
			require.NoError(t, db.Create(&legacy).Error)
			existing := model.Token{UserId: legacy.Id, Key: "legacy-model-key", Name: "Stolas default", UnlimitedQuota: false, RemainQuota: 321, ModelLimitsEnabled: true, ModelLimits: "one-model", ExpiredTime: -1}
			require.NoError(t, db.Create(&existing).Error)
			for range 2 {
				require.NoError(t, db.AutoMigrate(&model.User{}, &model.Token{}))
			}
			var upgraded model.User
			require.NoError(t, db.First(&upgraded, legacy.Id).Error)
			assert.Nil(t, upgraded.DefaultTokenID, "old tokens are never guessed from names or ordering")
			previousDB, previousType := model.DB, common.MainDatabaseType()
			model.DB = db
			if dialect.kind == "mysql" {
				common.SetMainDatabaseType(common.DatabaseTypeMySQL)
			} else if dialect.kind == "postgres" {
				common.SetMainDatabaseType(common.DatabaseTypePostgreSQL)
			} else {
				common.SetMainDatabaseType(common.DatabaseTypeSQLite)
			}
			t.Cleanup(func() { model.DB = previousDB; common.SetMainDatabaseType(previousType) })
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error { _, _, err := model.EnsureCanvasDefaultTokenWithTx(tx, legacy.Id); return err }))
			require.NoError(t, db.First(&upgraded, legacy.Id).Error)
			require.NotNil(t, upgraded.DefaultTokenID)
			assert.NotEqual(t, existing.Id, *upgraded.DefaultTokenID)
			var preserved model.Token
			require.NoError(t, db.First(&preserved, existing.Id).Error)
			assert.Equal(t, "legacy-model-key", preserved.Key)
			assert.Equal(t, 321, preserved.RemainQuota)
			assert.True(t, preserved.ModelLimitsEnabled)
			assert.False(t, preserved.AllowUserQuotaQuery)
			assert.False(t, preserved.UnlimitedQuota)
			require.NoError(t, db.Transaction(func(tx *gorm.DB) error { _, _, err := model.EnsureCanvasDefaultTokenWithTx(tx, legacy.Id); return err }))
			var count int64
			require.NoError(t, db.Model(&model.Token{}).Count(&count).Error)
			assert.EqualValues(t, 2, count)
			duplicateToken := model.Token{UserId: legacy.Id, Key: existing.Key}
			assert.Error(t, db.Session(&gorm.Session{Logger: logger.Discard}).Create(&duplicateToken).Error, "migration must preserve model-key uniqueness")
			duplicateAssociation := model.User{Username: "duplicate-assoc", AffCode: "duplicate-assoc", DefaultTokenID: upgraded.DefaultTokenID}
			assert.Error(t, db.Session(&gorm.Session{Logger: logger.Discard}).Create(&duplicateAssociation).Error, "one default credential cannot be associated with two users")
		})
	}
}
