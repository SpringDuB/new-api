package controller

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	perfmetrics "github.com/QuantumNous/new-api/pkg/perf_metrics"
	"github.com/QuantumNous/new-api/plugins"
	"github.com/QuantumNous/new-api/relay"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/setting"
	"github.com/QuantumNous/new-api/setting/billing_setting"
	"github.com/QuantumNous/new-api/setting/config"
	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func setupTaskPluginControllerTest(t *testing.T) {
	t.Helper()
	originalDB := model.DB
	database, err := gorm.Open(sqlite.Open(":memory:"), &gorm.Config{})
	require.NoError(t, err)
	require.NoError(t, database.AutoMigrate(&model.TaskPlugin{}, &model.Channel{}, &model.Ability{}, &model.Task{}, &model.Option{}))
	model.DB = database
	t.Cleanup(func() { model.DB = originalDB })
}

const lifecyclePluginSource = `
export const meta = {apiVersion: 1, key: "lifecycle-only", name: "Lifecycle", version: "1.0.0", author: {name: "Test"}, models: ["doc"], fetchMode: "per_task"};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`

func taskPluginControllerTestSource(key, version string) string {
	return fmt.Sprintf(`
export const meta = {apiVersion: 1, key: %q, name: "Test", version: %q, author: {name: "Test"}, models: ["doc-1"], fetchMode: "per_task"};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`, key, version)
}

func taskPluginControllerChannelSource(key, version string, channelType int) string {
	return fmt.Sprintf(`
export const meta = {apiVersion: 1, key: %q, name: "Test", version: %q, author: {name: "Test"}, channelTypes: [%d], models: ["doc-1"], fetchMode: "per_task"};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`, key, version, channelType)
}

func cleanupTaskPluginControllerRuntime(t *testing.T, key string) {
	t.Helper()
	t.Cleanup(func() {
		jsplugin.DefaultRegistry.Unregister(key)
		taskPluginSyncState.Lock()
		delete(taskPluginSyncState.hashes, key)
		delete(taskPluginSyncState.errors, key)
		taskPluginSyncState.Unlock()
	})
}

func TestDeleteThirdPartyPluginReportsAssociatedChannelsAndInFlightTasks(t *testing.T) {
	setupTaskPluginControllerTest(t)
	loaded, err := jsplugin.DefaultRegistry.Register(lifecyclePluginSource, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("lifecycle-only") })
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: loaded.Meta.Key, APIVersion: 1, Version: "1", Source: lifecyclePluginSource, SourceHash: "hash", Enabled: true}))
	baseURL := "https://example.com"
	setting := `{"task_plugin_key":"lifecycle-only"}`
	channel := model.Channel{Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled, Name: "linked", Models: "doc", Group: "default", BaseURL: &baseURL, Setting: &setting}
	require.NoError(t, channel.Insert())
	require.NoError(t, model.DB.Create(&model.Task{Platform: "lifecycle-only", Status: model.TaskStatusInProgress}).Error)

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: "lifecycle-only"}, {Key: "version", Value: "1"}}
	context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/lifecycle-only/versions/1", nil)
	DeleteTaskPluginVersion(context)

	assert.Contains(t, recorder.Body.String(), `"name":"linked"`)
	assert.Contains(t, recorder.Body.String(), `"in_flight_count":1`)
}

func TestDisableThirdPartyPluginSupportsCascadeAndForce(t *testing.T) {
	setupTaskPluginControllerTest(t)
	loaded, err := jsplugin.DefaultRegistry.Register(lifecyclePluginSource, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("lifecycle-only") })
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: loaded.Meta.Key, APIVersion: 1, Version: "1", Source: lifecyclePluginSource, SourceHash: "hash", Enabled: true}))
	baseURL := "https://example.com"
	setting := `{"task_plugin_key":"lifecycle-only"}`
	channel := model.Channel{Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled, Name: "linked", Models: "doc", Group: "default", BaseURL: &baseURL, Setting: &setting}
	require.NoError(t, channel.Insert())
	gatewaySetting := `{"task_extend_plugin_keys":["lifecycle-only","other"]}`
	gateway := model.Channel{Type: constant.ChannelTypeNewAPI, Status: common.ChannelStatusEnabled, Name: "gateway", Models: "doc,gpt", Group: "default", BaseURL: &baseURL, Setting: &gatewaySetting}
	require.NoError(t, gateway.Insert())
	require.NoError(t, model.DB.Create(&model.Task{Platform: "lifecycle-only", Status: model.TaskStatusSubmitted}).Error)

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: "lifecycle-only"}}
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task/lifecycle-only/status?cascade=true&force=true", strings.NewReader(`{"enabled":false}`))
	context.Request.Header.Set("Content-Type", "application/json")
	SetTaskPluginStatus(context)

	assert.Contains(t, recorder.Body.String(), `"success":true`)
	assert.Contains(t, recorder.Body.String(), `"disabled_channels":1`)
	assert.Contains(t, recorder.Body.String(), `"unbound_channels":1`)
	updated, err := model.GetChannelById(channel.Id, true)
	require.NoError(t, err)
	assert.Equal(t, common.ChannelStatusManuallyDisabled, updated.Status)
	updatedGateway, err := model.GetChannelById(gateway.Id, true)
	require.NoError(t, err)
	assert.Equal(t, common.ChannelStatusEnabled, updatedGateway.Status, "a gateway channel keeps serving its other traffic")
	assert.Equal(t, []string{"other"}, updatedGateway.GetSetting().TaskExtendPluginKeys, "only the disabled plugin is unbound")
}

// klingFactoryVersion returns the version declared in the embedded kling factory
// manifest so tests do not hardcode a value that moves with every plugin release.
func klingFactoryVersion(t *testing.T) string {
	t.Helper()
	factorySource, err := plugins.Source("kling")
	require.NoError(t, err)
	match := regexp.MustCompile(`version:\s*"([^"]+)"`).FindStringSubmatch(factorySource)
	require.Len(t, match, 2, "kling factory manifest must declare a version")
	return match[1]
}

func setupTaskPluginFactoryDisableTest(t *testing.T) {
	t.Helper()
	setupTaskPluginControllerTest(t)
	originalMap := common.OptionMap
	common.OptionMapRWMutex.Lock()
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		jsplugin.DefaultRegistry.SetDisabledFactoryKeys(nil)
		common.OptionMapRWMutex.Lock()
		common.OptionMap = originalMap
		common.OptionMapRWMutex.Unlock()
	})
}

func postTaskPluginStatus(t *testing.T, key, query, body string) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: key}}
	path := "/api/plugin/task/" + key + "/status"
	if query != "" {
		path += "?" + query
	}
	context.Request = httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	context.Request.Header.Set("Content-Type", "application/json")
	SetTaskPluginStatus(context)
	return recorder
}

func listTaskPluginItem(t *testing.T, key string) taskPluginListItem {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task", nil)
	ListTaskPlugins(context)
	var response struct {
		Success bool                 `json:"success"`
		Data    []taskPluginListItem `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	for _, item := range response.Data {
		if item.Meta.Key == key {
			return item
		}
	}
	t.Fatalf("task plugin %q not found", key)
	return taskPluginListItem{}
}

func taskPluginOptionsHasKey(t *testing.T, key string) bool {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/task_plugin_options", nil)
	GetTaskPluginOptions(context)
	var response struct {
		Success bool `json:"success"`
		Data    []struct {
			Key string `json:"key"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	for _, option := range response.Data {
		if option.Key == key {
			return true
		}
	}
	return false
}

func TestDisableFactoryPluginPersistsOptionAndHidesFromBindOptions(t *testing.T) {
	setupTaskPluginFactoryDisableTest(t)
	const key = "kling"

	recorder := postTaskPluginStatus(t, key, "", `{"enabled":false}`)
	assert.Contains(t, recorder.Body.String(), `"success":true`)
	assert.Equal(t, []string{key}, setting.GetTaskPluginDisabledFactoryKeys())
	var stored model.Option
	require.NoError(t, model.DB.Where("key = ?", setting.TaskPluginDisabledFactoryKeysKey).First(&stored).Error)
	assert.Equal(t, `["kling"]`, stored.Value)

	item := listTaskPluginItem(t, key)
	assert.Equal(t, "factory", item.Source)
	assert.False(t, item.Enabled)
	assert.Equal(t, "disabled", item.RuntimeStatus)
	assert.False(t, taskPluginOptionsHasKey(t, key))
	_, ok := jsplugin.DefaultRegistry.Get(key)
	assert.False(t, ok)

	recorder = postTaskPluginStatus(t, key, "", `{"enabled":true}`)
	assert.Contains(t, recorder.Body.String(), `"success":true`)
	assert.Empty(t, setting.GetTaskPluginDisabledFactoryKeys())
	item = listTaskPluginItem(t, key)
	assert.True(t, item.Enabled)
	assert.Equal(t, "registered", item.RuntimeStatus)
	assert.True(t, taskPluginOptionsHasKey(t, key))
	_, ok = jsplugin.DefaultRegistry.Get(key)
	assert.True(t, ok)
}

func TestDisableFactoryPluginRespectsInUseGuard(t *testing.T) {
	setupTaskPluginFactoryDisableTest(t)
	const key = "kling"
	baseURL := "https://example.com"
	channelSetting := `{"task_plugin_key":"kling"}`
	channel := model.Channel{Type: constant.ChannelTypeTaskPlugin, Status: common.ChannelStatusEnabled, Name: "linked-factory", Models: "doc", Group: "default", BaseURL: &baseURL, Setting: &channelSetting}
	require.NoError(t, channel.Insert())

	recorder := postTaskPluginStatus(t, key, "", `{"enabled":false}`)
	assert.Contains(t, recorder.Body.String(), `"success":false`)
	assert.Contains(t, recorder.Body.String(), "task plugin is still in use")
	assert.Empty(t, setting.GetTaskPluginDisabledFactoryKeys())
	_, ok := jsplugin.DefaultRegistry.Get(key)
	assert.True(t, ok)
}

func TestDisableFactoryOverrideRowSuppressesBothLayers(t *testing.T) {
	setupTaskPluginFactoryDisableTest(t)
	factorySource, err := plugins.Source("kling")
	require.NoError(t, err)
	factoryVersion := klingFactoryVersion(t)
	overrideSource := strings.Replace(factorySource, `version: "`+factoryVersion+`"`, `version: "`+factoryVersion+`-test-factory-status"`, 1)
	require.NotEqual(t, factorySource, overrideSource, "factory version marker must be found in kling source")
	loaded, err := jsplugin.DefaultRegistry.Register(overrideSource, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("kling") })
	plugin := model.TaskPlugin{
		Key: "kling", APIVersion: loaded.Meta.APIVersion, Version: loaded.Meta.Version,
		Source: model.LongText(overrideSource), SourceHash: "test-hash", Enabled: true,
	}
	require.NoError(t, model.SaveTaskPlugin(&plugin))
	require.NoError(t, syncTaskPluginsOnce())

	recorder := postTaskPluginStatus(t, "kling", "", `{"enabled":false}`)
	assert.Contains(t, recorder.Body.String(), `"success":true`)
	assert.Equal(t, []string{"kling"}, setting.GetTaskPluginDisabledFactoryKeys())
	row, err := model.GetTaskPluginVersion("kling", "")
	require.NoError(t, err)
	assert.False(t, row.Enabled)
	item := listTaskPluginItem(t, "kling")
	assert.Equal(t, "override_over_factory", item.Source)
	assert.False(t, item.Enabled)
	assert.Equal(t, "disabled", item.RuntimeStatus)
	assert.False(t, taskPluginOptionsHasKey(t, "kling"))
	_, ok := jsplugin.DefaultRegistry.Get("kling")
	assert.False(t, ok, "factory built-in must not keep serving after the plugin is switched off")

	recorder = postTaskPluginStatus(t, "kling", "", `{"enabled":true}`)
	assert.Contains(t, recorder.Body.String(), `"success":true`)
	assert.Empty(t, setting.GetTaskPluginDisabledFactoryKeys())
	row, err = model.GetTaskPluginVersion("kling", "")
	require.NoError(t, err)
	assert.True(t, row.Enabled)
	got, ok := jsplugin.DefaultRegistry.Get("kling")
	require.True(t, ok)
	assert.Equal(t, loaded.Meta.Version, got.Meta.Version)
	assert.Equal(t, "registered", listTaskPluginItem(t, "kling").RuntimeStatus)

	// Regression: with every kling layer off, a plugin whose model differs from
	// a built-in kling model only by case must upload without a routing conflict.
	recorder = postTaskPluginStatus(t, "kling", "", `{"enabled":false}`)
	require.Contains(t, recorder.Body.String(), `"success":true`)
	cleanupTaskPluginControllerRuntime(t, "kling-shadow")
	const shadowSource = `
export const meta = {apiVersion: 1, key: "kling-shadow", name: "Shadow", version: "1.0.0", author: {name: "Test"}, models: ["KLING-V1"], fetchMode: "per_task"};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`
	body, err := common.Marshal(map[string]any{"source": shadowSource})
	require.NoError(t, err)
	uploadRecorder := httptest.NewRecorder()
	uploadContext, _ := gin.CreateTestContext(uploadRecorder)
	uploadContext.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
	uploadContext.Request.Header.Set("Content-Type", "application/json")
	UploadTaskPlugin(uploadContext)
	assert.Contains(t, uploadRecorder.Body.String(), `"success":true`)
	_, ok = jsplugin.DefaultRegistry.Get("kling-shadow")
	assert.True(t, ok)
}

// The shipped alibaba plugin is already larger than a MySQL TEXT column
// (64 KiB), so storing it through the model path the upload endpoint uses and
// reading it back unchanged proves the source and icon columns are not
// truncated. Set TEST_TASK_DB_DIALECT plus TEST_MYSQL_DSN or TEST_POSTGRES_DSN
// to run the same contract against a real MySQL or PostgreSQL server.
func TestTaskPluginSourceAboveMySQLTextLimitRoundTrips(t *testing.T) {
	database, _ := openTaskDialectDatabase(t, &model.TaskPlugin{})
	originalDB := model.DB
	model.DB = database
	t.Cleanup(func() { model.DB = originalDB })

	source, err := plugins.Source("alibaba")
	require.NoError(t, err)
	require.Greater(t, len(source), 65535, "fixture must exceed the MySQL TEXT limit")
	icon := "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(strings.Repeat(`<svg xmlns="http://www.w3.org/2000/svg"></svg>`, 2048)))
	require.Greater(t, len(icon), 65535, "icon fixture must exceed the MySQL TEXT limit")

	plugin := model.TaskPlugin{Key: "alibaba", APIVersion: 1, Version: "roundtrip", Source: model.LongText(source), SourceHash: "hash", Enabled: true}
	require.NoError(t, model.SaveTaskPlugin(&plugin))
	// Re-saving the same version attaches the icon through the update path.
	withIcon := model.TaskPlugin{Key: "alibaba", APIVersion: 1, Version: "roundtrip", Source: model.LongText(source), SourceHash: "hash", Icon: model.LongText(icon), Enabled: true}
	require.NoError(t, model.SaveTaskPlugin(&withIcon))

	stored, err := model.GetTaskPluginVersion("alibaba", "roundtrip")
	require.NoError(t, err)
	assert.Equal(t, source, string(stored.Source))
	assert.Equal(t, icon, string(stored.Icon))

	// The 30-second sync poll must not pull these payloads; it reads hashes
	// and fetches source only for rows it has to recompile.
	snapshot, err := model.GetTaskPluginSyncSnapshot()
	require.NoError(t, err)
	require.Len(t, snapshot.Plugins, 1)
	assert.Equal(t, stored.Id, snapshot.Plugins[0].Id)
	assert.Equal(t, "hash", snapshot.Plugins[0].SourceHash)
	assert.Empty(t, snapshot.Plugins[0].Source)
	assert.Empty(t, snapshot.Plugins[0].Icon)
	loaded, err := model.GetTaskPluginSource(snapshot.Plugins[0].Id)
	require.NoError(t, err)
	assert.Equal(t, source, string(loaded))
}

func TestUploadTaskPluginAcceptsSourcesUpToEightMiB(t *testing.T) {
	setupTaskPluginControllerTest(t)
	cleanupTaskPluginControllerRuntime(t, "large-source")
	upload := func(source string) *httptest.ResponseRecorder {
		body, err := common.Marshal(map[string]any{"source": source})
		require.NoError(t, err)
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", bytes.NewReader(body))
		context.Request.Header.Set("Content-Type", "application/json")
		UploadTaskPlugin(context)
		return recorder
	}

	// A trailing comment pads a valid plugin past the former 1 MiB cap.
	accepted := taskPluginControllerTestSource("large-source", "1.0.0") + "// " + strings.Repeat("x", 2<<20) + "\n"
	recorder := upload(accepted)
	require.Contains(t, recorder.Body.String(), `"success":true`)
	stored, err := model.GetTaskPluginVersion("large-source", "1.0.0")
	require.NoError(t, err)
	assert.Equal(t, accepted, string(stored.Source))

	rejected := upload(accepted + strings.Repeat("x", 6<<20))
	assert.Contains(t, rejected.Body.String(), `"success":false`)
	assert.Contains(t, rejected.Body.String(), "plugin source exceeds 8 MiB")
	_, err = model.GetTaskPluginVersion("large-source", "2.0.0")
	assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
}

func TestListTaskPluginsIncludesFactoryWithoutDatabaseRows(t *testing.T) {
	setupTaskPluginControllerTest(t)
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task", nil)

	ListTaskPlugins(context)

	var response struct {
		Success bool                 `json:"success"`
		Data    []taskPluginListItem `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	var factoryItem *taskPluginListItem
	for i := range response.Data {
		if response.Data[i].Meta.Key == "kling" {
			factoryItem = &response.Data[i]
			break
		}
	}
	require.NotNil(t, factoryItem)
	assert.Equal(t, "factory", factoryItem.Source)
	assert.Equal(t, "registered", factoryItem.RuntimeStatus)
	assert.NotEmpty(t, factoryItem.SourceHash)
}

func TestMasterSwitchEmptiesOptionsAndKeepsList(t *testing.T) {
	setupTaskPluginControllerTest(t)
	originalEnabled := constant.TaskPluginEnabled
	jsplugin.DefaultRegistry.SetEnabled(false)
	t.Cleanup(func() {
		constant.TaskPluginEnabled = originalEnabled
		jsplugin.DefaultRegistry.SetEnabled(originalEnabled)
	})

	assert.False(t, taskPluginOptionsHasKey(t, "kling"))
	item := listTaskPluginItem(t, "kling")
	assert.Equal(t, "factory", item.Source)
	assert.Equal(t, "kling", item.Meta.Key)
}

func TestGetTaskPluginOptionsIncludesDescriptionUsageSchemaIconBaseURLAndChannelTypes(t *testing.T) {
	setupTaskPluginControllerTest(t)
	const key = "usage-options-probe"
	source := `
export const meta = {
  apiVersion: 1, key: "usage-options-probe", name: "Usage Options", version: "1.0.0", author: {name: "Test"},
  description: {en: "Video generation via the vendor API", zh: "通过厂商接口生成视频"},
  icon: "text:UO", baseUrl: "http://localhost:9000/",
  channelTypes: [1990, 1991],
  upstreams: ["vendor", "new_api"],
  models: ["usage-options-model"], fetchMode: "per_task",
  usageSchema: {seconds: {type: "number", unit: "second", description: "Video generation unit price"}},
  usageProfiles: [{models:["usage-options-model"],schema:{image_count:{type:"number",unit:"count"}}}]
};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`
	_, err := jsplugin.DefaultRegistry.Register(source, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister(key) })

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/task_plugin_options", nil)

	GetTaskPluginOptions(context)

	var response struct {
		Success bool `json:"success"`
		Data    []struct {
			Key           string                               `json:"key"`
			Description   jsplugin.LocalizedText               `json:"description"`
			Icon          string                               `json:"icon"`
			BaseURL       string                               `json:"baseUrl"`
			ChannelTypes  []int                                `json:"channelTypes"`
			Upstreams     []string                             `json:"upstreams"`
			UsageSchema   map[string]jsplugin.UsageFieldSchema `json:"usageSchema"`
			UsageProfiles []jsplugin.UsageProfile              `json:"usageProfiles"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	for _, option := range response.Data {
		if option.Key != key {
			continue
		}
		assert.Equal(t, jsplugin.LocalizedText{"en": "Video generation via the vendor API", "zh": "通过厂商接口生成视频"}, option.Description)
		assert.Equal(t, "second", option.UsageSchema["seconds"].Unit)
		assert.Equal(t, "Video generation unit price", option.UsageSchema["seconds"].Description["en"])
		require.Len(t, option.UsageProfiles, 1)
		assert.Equal(t, []string{"usage-options-model"}, option.UsageProfiles[0].Models)
		assert.Equal(t, "count", option.UsageProfiles[0].Schema["image_count"].Unit)
		assert.Equal(t, "text:UO", option.Icon)
		assert.Equal(t, []int{1990, 1991}, option.ChannelTypes)
		assert.Equal(t, []string{"vendor", "new_api"}, option.Upstreams, "the New API channel form lists only plugins declaring new_api")
		assert.Equal(t, "http://localhost:9000", option.BaseURL, "the drawer prefills the normalized plugin default")
		return
	}
	t.Fatal("task plugin option not found")
}

func TestDeleteActiveOverrideFallsBackToFactoryAndDeletesRecord(t *testing.T) {
	setupTaskPluginControllerTest(t)
	factorySource, err := plugins.Source("kling")
	require.NoError(t, err)
	factoryVersion := klingFactoryVersion(t)
	overrideSource := strings.Replace(factorySource, `version: "`+factoryVersion+`"`, `version: "`+factoryVersion+`-test-override"`, 1)
	require.NotEqual(t, factorySource, overrideSource, "factory version marker must be found in kling source")
	loaded, err := jsplugin.DefaultRegistry.Register(overrideSource, jsplugin.Options{Key: "kling", Version: "test-override"})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("kling") })
	plugin := model.TaskPlugin{
		Key: "kling", APIVersion: loaded.Meta.APIVersion, Version: loaded.Meta.Version,
		Source: model.LongText(overrideSource), SourceHash: "test-hash", Enabled: true,
	}
	require.NoError(t, model.SaveTaskPlugin(&plugin))
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: "kling"}, {Key: "version", Value: loaded.Meta.Version}}
	context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/kling/versions/"+loaded.Meta.Version, nil)

	DeleteTaskPluginVersion(context)

	assert.Contains(t, recorder.Body.String(), `"success":true`)
	versions, err := model.ListTaskPluginVersions("kling")
	require.NoError(t, err)
	assert.Empty(t, versions)
	runtimePlugin, ok := jsplugin.DefaultRegistry.Get("kling")
	require.True(t, ok)
	assert.NotEqual(t, loaded.Meta.Version, runtimePlugin.Meta.Version)
}

func TestDeleteActiveTaskPluginPromotesEnabledVersionInRuntime(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "delete-promote-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	v1Source := taskPluginControllerTestSource(key, "1.0.0")
	v2Source := taskPluginControllerTestSource(key, "2.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "1.0.0", Source: model.LongText(v1Source), SourceHash: "hash-v1", Enabled: true,
	}))
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "2.0.0", Source: model.LongText(v2Source), SourceHash: "hash-v2", Enabled: true,
	}))
	_, err := jsplugin.DefaultRegistry.Register(v1Source, jsplugin.Options{Key: key, Version: "1.0.0"})
	require.NoError(t, err)
	taskPluginSyncState.Lock()
	taskPluginSyncState.hashes[key] = "hash-v1"
	taskPluginSyncState.errors[key] = "stale compile error"
	taskPluginSyncState.Unlock()

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: key}, {Key: "version", Value: "1.0.0"}}
	context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/"+key+"/versions/1.0.0", nil)
	DeleteTaskPluginVersion(context)

	assert.Contains(t, recorder.Body.String(), `"success":true`)
	active, err := model.GetTaskPluginVersion(key, "")
	require.NoError(t, err)
	assert.Equal(t, "2.0.0", active.Version)
	runtimePlugin, ok := jsplugin.DefaultRegistry.Get(key)
	require.True(t, ok)
	assert.Equal(t, "2.0.0", runtimePlugin.Meta.Version)
	taskPluginSyncState.Lock()
	syncedHash := taskPluginSyncState.hashes[key]
	_, hasSyncError := taskPluginSyncState.errors[key]
	taskPluginSyncState.Unlock()
	assert.Equal(t, "hash-v2", syncedHash)
	assert.False(t, hasSyncError)
}

func TestUploadTaskPluginRefreshesRuntimeSyncState(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "upload-sync-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	source := taskPluginControllerTestSource(key, "1.0.0")
	taskPluginSyncState.Lock()
	taskPluginSyncState.hashes[key] = "stale-hash"
	taskPluginSyncState.errors[key] = "stale compile error"
	taskPluginSyncState.Unlock()
	body, err := common.Marshal(map[string]any{"source": source})
	require.NoError(t, err)

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
	context.Request.Header.Set("Content-Type", "application/json")
	UploadTaskPlugin(context)

	assert.Contains(t, recorder.Body.String(), `"success":true`)
	stored, err := model.GetTaskPluginVersion(key, "")
	require.NoError(t, err)
	taskPluginSyncState.Lock()
	syncedHash := taskPluginSyncState.hashes[key]
	_, hasSyncError := taskPluginSyncState.errors[key]
	taskPluginSyncState.Unlock()
	assert.Equal(t, stored.SourceHash, syncedHash)
	assert.False(t, hasSyncError)
}

func TestActivateTaskPluginRefreshesRuntimeSyncState(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "activate-sync-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	v1Source := taskPluginControllerTestSource(key, "1.0.0")
	v2Source := taskPluginControllerTestSource(key, "2.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "1.0.0", Source: model.LongText(v1Source), SourceHash: "hash-v1", Enabled: true,
	}))
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "2.0.0", Source: model.LongText(v2Source), SourceHash: "hash-v2", Enabled: true,
	}))
	_, err := jsplugin.DefaultRegistry.Register(v1Source, jsplugin.Options{Key: key, Version: "1.0.0"})
	require.NoError(t, err)
	taskPluginSyncState.Lock()
	taskPluginSyncState.hashes[key] = "hash-v1"
	taskPluginSyncState.errors[key] = "stale compile error"
	taskPluginSyncState.Unlock()

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: key}}
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task/"+key+"/activate", strings.NewReader(`{"version":"2.0.0"}`))
	context.Request.Header.Set("Content-Type", "application/json")
	ActivateTaskPlugin(context)

	assert.Contains(t, recorder.Body.String(), `"success":true`)
	runtimePlugin, ok := jsplugin.DefaultRegistry.Get(key)
	require.True(t, ok)
	assert.Equal(t, "2.0.0", runtimePlugin.Meta.Version)
	taskPluginSyncState.Lock()
	syncedHash := taskPluginSyncState.hashes[key]
	_, hasSyncError := taskPluginSyncState.errors[key]
	taskPluginSyncState.Unlock()
	assert.Equal(t, "hash-v2", syncedHash)
	assert.False(t, hasSyncError)
}

// Every change that puts a version into service answers with the prices the
// serving plugin cannot charge, read after the registry sync.
func TestTaskPluginChangesReportPricingIssuesOfServingPlugin(t *testing.T) {
	setupTaskPluginControllerTest(t)
	// Pricing reads need the production key-column quoting.
	previousLogDB := model.LOG_DB
	t.Cleanup(func() { model.LOG_DB = previousLogDB })
	t.Setenv("LOG_SQL_DSN", "")
	require.NoError(t, model.InitLogDB())
	key := "pricing-notice-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	upload := func(version string) string {
		body, err := common.Marshal(map[string]any{"source": taskPluginControllerTestSource(key, version)})
		require.NoError(t, err)
		return string(body)
	}
	unpriced := []model.ModelPricingIssue{{ModelName: "doc-1", PluginKey: key, PluginName: "Test", Reason: model.ModelPricingIssueUnconfigured}}
	statusPath := "/api/plugin/task/" + key + "/status"
	for _, step := range []struct {
		name, method, path, body string
		params                   gin.Params
		handler                  gin.HandlerFunc
		want                     []model.ModelPricingIssue
	}{
		{"first upload serves", http.MethodPost, "/api/plugin/task", upload("1.0.0"), nil, UploadTaskPlugin, unpriced},
		{"later upload waits for activation", http.MethodPost, "/api/plugin/task", upload("2.0.0"), nil, UploadTaskPlugin, nil},
		{"activation", http.MethodPost, "/api/plugin/task/" + key + "/activate", `{"version":"2.0.0"}`, gin.Params{{Key: "key", Value: key}}, ActivateTaskPlugin, unpriced},
		{"switching off", http.MethodPost, statusPath, `{"enabled":false}`, gin.Params{{Key: "key", Value: key}}, SetTaskPluginStatus, nil},
		{"switching on", http.MethodPost, statusPath, `{"enabled":true}`, gin.Params{{Key: "key", Value: key}}, SetTaskPluginStatus, unpriced},
		{"deleting the active version promotes another", http.MethodDelete, "/api/plugin/task/" + key + "/versions/2.0.0", "", gin.Params{{Key: "key", Value: key}, {Key: "version", Value: "2.0.0"}}, DeleteTaskPluginVersion, unpriced},
	} {
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Params = step.params
		context.Request = httptest.NewRequest(step.method, step.path, strings.NewReader(step.body))
		context.Request.Header.Set("Content-Type", "application/json")
		step.handler(context)

		var response struct {
			Success bool   `json:"success"`
			Message string `json:"message"`
			Data    struct {
				PricingIssues []model.ModelPricingIssue `json:"pricing_issues"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), step.name)
		require.True(t, response.Success, "%s: %s", step.name, response.Message)
		assert.Equal(t, step.want, response.Data.PricingIssues, step.name)
	}
	active, err := model.GetTaskPluginVersion(key, "")
	require.NoError(t, err)
	assert.Equal(t, "1.0.0", active.Version)
}

// A plugin switched off keeps its saved prices for when it is switched back
// on, whether its override row is stored disabled or its built-in sits in the
// disabled set: prices for models its installed version declares are not
// issues, and none of its models counts as unpriced. Prices turn stale once the
// installed version stops declaring the model or the plugin is gone.
func TestSwitchedOffPluginPricesAreNotPricingIssues(t *testing.T) {
	setupTaskPluginFactoryDisableTest(t)
	// Pricing reads need the production key-column quoting.
	previousLogDB := model.LOG_DB
	t.Cleanup(func() { model.LOG_DB = previousLogDB })
	t.Setenv("LOG_SQL_DSN", "")
	require.NoError(t, model.InitLogDB())
	savedConfig := config.GlobalConfig.ExportAllConfigs()
	t.Cleanup(func() { require.NoError(t, config.GlobalConfig.LoadFromDB(savedConfig)) })
	key := "pricing-off-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	body, err := common.Marshal(map[string]any{"source": taskPluginControllerTestSource(key, "1.0.0")})
	require.NoError(t, err)
	upload := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(upload)
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
	context.Request.Header.Set("Content-Type", "application/json")
	UploadTaskPlugin(context)
	require.Contains(t, upload.Body.String(), `"success":true`)
	var kling jsplugin.Meta
	for _, meta := range jsplugin.DefaultRegistry.Snapshot().Factory {
		if meta.Key == "kling" {
			kling = meta
		}
	}
	require.NotEmpty(t, kling.Models)
	prices, err := common.Marshal(map[string]string{
		key + "::doc-1":              `tier("base", u("units") * 0.1)`,
		key + "::retired-model":      `tier("base", u("units") * 0.1)`,
		"kling::" + kling.Models[0]:  `tier("base", u("units") * 0.1)`,
		"kling::kling-retired-model": `tier("base", u("units") * 0.1)`,
	})
	require.NoError(t, err)
	require.NoError(t, model.DB.Save(&model.Option{Key: billing_setting.PluginBillingExprOption, Value: string(prices)}).Error)
	require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billing_setting.PluginBillingExprOption: string(prices)}))
	readIssues := func() []model.ModelPricingIssue {
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Request = httptest.NewRequest(http.MethodGet, "/api/option/model_pricing/issues", nil)
		GetModelPricingIssues(context)
		var response struct {
			Success bool                      `json:"success"`
			Data    []model.ModelPricingIssue `json:"data"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		require.True(t, response.Success)
		return slices.DeleteFunc(response.Data, func(issue model.ModelPricingIssue) bool {
			return issue.PluginKey != key && issue.PluginKey != "kling"
		})
	}
	unpricedKling := func(issue model.ModelPricingIssue) bool {
		return issue.PluginKey == "kling" && issue.Reason == model.ModelPricingIssueUnconfigured
	}
	if len(kling.Models) > 1 {
		require.True(t, slices.ContainsFunc(readIssues(), unpricedKling), "a serving built-in reports its unpriced models")
	}

	for _, plugin := range []string{key, "kling"} {
		require.Contains(t, postTaskPluginStatus(t, plugin, "", `{"enabled":false}`).Body.String(), `"success":true`)
	}
	row, err := model.GetTaskPluginVersion(key, "")
	require.NoError(t, err)
	require.False(t, row.Enabled)
	require.Equal(t, []string{"kling"}, setting.GetTaskPluginDisabledFactoryKeys())
	_, serving := jsplugin.DefaultRegistry.Get("kling")
	require.False(t, serving)
	// A plugin missing from the live generation is named by its key.
	stale := func(name, plugin string) model.ModelPricingIssue {
		return model.ModelPricingIssue{ModelName: name, PluginKey: plugin, PluginName: plugin, Reason: model.ModelPricingIssueStale}
	}
	assert.Equal(t, []model.ModelPricingIssue{stale("kling-retired-model", "kling"), stale("retired-model", key)}, readIssues())

	remove := httptest.NewRecorder()
	context, _ = gin.CreateTestContext(remove)
	context.Params = gin.Params{{Key: "key", Value: key}, {Key: "version", Value: "1.0.0"}}
	context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/"+key+"/versions/1.0.0", nil)
	DeleteTaskPluginVersion(context)
	require.Contains(t, remove.Body.String(), `"success":true`)
	assert.Equal(t, []model.ModelPricingIssue{stale("doc-1", key), stale("kling-retired-model", "kling"), stale("retired-model", key)}, readIssues())
}

func TestSyncTaskPluginsPublishesOneGenerationForWholeBatch(t *testing.T) {
	setupTaskPluginControllerTest(t)
	firstKey := "batch-sync-first"
	secondKey := "batch-sync-second"
	cleanupTaskPluginControllerRuntime(t, firstKey)
	cleanupTaskPluginControllerRuntime(t, secondKey)
	firstSource := taskPluginControllerTestSource(firstKey, "1.0.0")
	secondSource := taskPluginControllerTestSource(secondKey, "1.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: firstKey, APIVersion: 1, Version: "1.0.0", Source: model.LongText(firstSource), SourceHash: "first-hash", Enabled: true,
	}))
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: secondKey, APIVersion: 1, Version: "1.0.0", Source: model.LongText(secondSource), SourceHash: "second-hash", Enabled: true,
	}))
	before := jsplugin.DefaultRegistry.Generation().Number

	SyncTaskPluginsOnce()

	assert.Equal(t, before+1, jsplugin.DefaultRegistry.Generation().Number)
	_, firstRegistered := jsplugin.DefaultRegistry.Get(firstKey)
	_, secondRegistered := jsplugin.DefaultRegistry.Get(secondKey)
	assert.True(t, firstRegistered)
	assert.True(t, secondRegistered)

	published := jsplugin.DefaultRegistry.Generation()
	SyncTaskPluginsOnce()
	assert.Same(t, published, jsplugin.DefaultRegistry.Generation())
}

func TestTaskPluginRuntimeExposesDatabaseRevisionAheadOfLocalGeneration(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "runtime-revision-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	taskPluginSyncState.Lock()
	previousRebuild := taskPluginSyncState.lastRebuild
	taskPluginSyncState.Unlock()
	t.Cleanup(func() {
		taskPluginSyncState.Lock()
		taskPluginSyncState.lastRebuild = previousRebuild
		taskPluginSyncState.Unlock()
	})

	v1Source := taskPluginControllerTestSource(key, "1.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "1.0.0",
		Source: model.LongText(v1Source), SourceHash: "runtime-v1", Enabled: true,
	}))
	require.NoError(t, syncTaskPluginsOnce())
	localGeneration := jsplugin.DefaultRegistry.Generation().Number
	taskPluginSyncState.Lock()
	syncedRevision := taskPluginSyncState.lastRebuild.DatabaseRevision
	taskPluginSyncState.Unlock()

	v2Source := taskPluginControllerTestSource(key, "2.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "2.0.0",
		Source: model.LongText(v2Source), SourceHash: "runtime-v2", Enabled: true,
	}))
	require.NoError(t, model.ActivateTaskPlugin(key, "2.0.0"))

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/runtime/status", nil)
	GetTaskPluginRuntime(context)

	var response struct {
		Success bool                    `json:"success"`
		Data    taskPluginRuntimeStatus `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, localGeneration, response.Data.CurrentGeneration)
	assert.NotZero(t, response.Data.GenerationPublishedAt)
	assert.NotEqual(t, syncedRevision, response.Data.DatabaseRevision)
	assert.Equal(t, "success", response.Data.LastRebuild.Status)
	assert.Equal(t, syncedRevision, response.Data.LastRebuild.DatabaseRevision)
	assert.Empty(t, response.Data.PluginErrors)

	active, ok := jsplugin.DefaultRegistry.Get(key)
	require.True(t, ok)
	assert.Equal(t, "1.0.0", active.Meta.Version)
}

func TestTaskPluginRuntimeReportsPluginLevelCompileErrors(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "runtime-error-probe"
	cleanupTaskPluginControllerRuntime(t, key)
	taskPluginSyncState.Lock()
	previousRebuild := taskPluginSyncState.lastRebuild
	taskPluginSyncState.Unlock()
	t.Cleanup(func() {
		taskPluginSyncState.Lock()
		taskPluginSyncState.lastRebuild = previousRebuild
		taskPluginSyncState.Unlock()
	})
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "1.0.0",
		Source: "export const meta = {", SourceHash: "broken-source", Enabled: true,
	}))
	require.NoError(t, syncTaskPluginsOnce())

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/runtime/status", nil)
	GetTaskPluginRuntime(context)

	var response struct {
		Success bool                    `json:"success"`
		Data    taskPluginRuntimeStatus `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, "partial", response.Data.LastRebuild.Status)
	assert.Equal(t, response.Data.DatabaseRevision, response.Data.LastRebuild.DatabaseRevision)
	assert.GreaterOrEqual(t, response.Data.LastRebuild.PluginErrorCount, 1)
	assert.NotEmpty(t, response.Data.PluginErrors[key])
	_, registered := jsplugin.DefaultRegistry.Get(key)
	assert.False(t, registered)
}

func TestTaskPluginRuntimeSurvivesDatabaseSyncFailure(t *testing.T) {
	setupTaskPluginControllerTest(t)
	key := "runtime-database-failure"
	cleanupTaskPluginControllerRuntime(t, key)
	taskPluginSyncState.Lock()
	previousRebuild := taskPluginSyncState.lastRebuild
	taskPluginSyncState.Unlock()
	t.Cleanup(func() {
		taskPluginSyncState.Lock()
		taskPluginSyncState.lastRebuild = previousRebuild
		taskPluginSyncState.Unlock()
	})

	source := taskPluginControllerTestSource(key, "1.0.0")
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: key, APIVersion: 1, Version: "1.0.0",
		Source: model.LongText(source), SourceHash: "runtime-database-v1", Enabled: true,
	}))
	require.NoError(t, syncTaskPluginsOnce())
	generation := jsplugin.DefaultRegistry.Generation().Number
	taskPluginSyncState.Lock()
	syncedRevision := taskPluginSyncState.lastRebuild.DatabaseRevision
	taskPluginSyncState.Unlock()

	sqlDatabase, err := model.DB.DB()
	require.NoError(t, err)
	require.NoError(t, sqlDatabase.Close())
	require.Error(t, syncTaskPluginsOnce())

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/runtime/status", nil)
	GetTaskPluginRuntime(context)

	var response struct {
		Success bool                    `json:"success"`
		Data    taskPluginRuntimeStatus `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, generation, response.Data.CurrentGeneration)
	assert.Equal(t, syncedRevision, response.Data.DatabaseRevision)
	assert.Equal(t, "database snapshot unavailable", response.Data.DatabaseError)
	assert.Equal(t, "failed", response.Data.LastRebuild.Status)
	assert.Equal(t, syncedRevision, response.Data.LastRebuild.DatabaseRevision)
	assert.Contains(t, response.Data.LastRebuild.Error, "sync task plugins")
}

func TestSyncTaskPluginsCachesRejectedDesiredSourceWithoutLosingIncumbent(t *testing.T) {
	setupTaskPluginControllerTest(t)
	pluginKey := "sync-retained-plugin"
	ownerKey := "sync-retained-owner"
	cleanupTaskPluginControllerRuntime(t, pluginKey)
	cleanupTaskPluginControllerRuntime(t, ownerKey)
	v1Source := taskPluginControllerChannelSource(pluginKey, "1.0.0", 9001)
	v2Source := taskPluginControllerChannelSource(pluginKey, "2.0.0", 9002)
	ownerSource := taskPluginControllerChannelSource(ownerKey, "1.0.0", 9002)
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: pluginKey, APIVersion: 1, Version: "1.0.0", Source: model.LongText(v1Source), SourceHash: "retained-v1", Enabled: true,
	}))
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: ownerKey, APIVersion: 1, Version: "1.0.0", Source: model.LongText(ownerSource), SourceHash: "owner-v1", Enabled: true,
	}))
	require.NoError(t, syncTaskPluginsOnce())

	incumbent, ok := jsplugin.DefaultRegistry.Get(pluginKey)
	require.True(t, ok)
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: pluginKey, APIVersion: 1, Version: "2.0.0", Source: model.LongText(v2Source), SourceHash: "retained-v2", Enabled: true,
	}))
	require.NoError(t, model.ActivateTaskPlugin(pluginKey, "2.0.0"))

	require.NoError(t, syncTaskPluginsOnce())
	rejectedGeneration := jsplugin.DefaultRegistry.Generation()
	for range 2 {
		require.NoError(t, syncTaskPluginsOnce())
		active, found := jsplugin.DefaultRegistry.Get(pluginKey)
		require.True(t, found)
		assert.Same(t, incumbent, active)
		assert.Equal(t, "2.0.0", jsplugin.DefaultRegistry.OverridePlugins()[pluginKey].Meta.Version)
		assert.Same(t, incumbent, jsplugin.DefaultRegistry.ActiveOverridePlugins()[pluginKey])
		assert.Contains(t, jsplugin.DefaultRegistry.RoutingErrors()[pluginKey], "channelType 9002 conflicts")
		taskPluginSyncState.Lock()
		assert.Equal(t, "retained-v2", taskPluginSyncState.hashes[pluginKey])
		taskPluginSyncState.Unlock()
		assert.Same(t, rejectedGeneration, jsplugin.DefaultRegistry.Generation())
	}

	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{
		Key: ownerKey, APIVersion: 1, Version: "2.0.0",
		Source: model.LongText(taskPluginControllerChannelSource(ownerKey, "2.0.0", 9003)), SourceHash: "owner-v2", Enabled: true,
	}))
	require.NoError(t, model.ActivateTaskPlugin(ownerKey, "2.0.0"))
	require.NoError(t, syncTaskPluginsOnce())
	active, ok := jsplugin.DefaultRegistry.Get(pluginKey)
	require.True(t, ok)
	assert.Equal(t, "2.0.0", active.Meta.Version)
	assert.NotContains(t, jsplugin.DefaultRegistry.RoutingErrors(), pluginKey)
}

const dryRunPluginSource = `
export const meta = {apiVersion: 1, key: "dryrun-probe", name: "DryRun", version: "1.0.0", author: {name: "Test"}, models: ["doc-1"], fetchMode: "per_task"};
export function buildSubmitRequest(payload) {
	if (!payload || !payload.model) { throw new Error("model required"); }
	return {model: payload.model};
}
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
export const native = { info: function(ctx, task) { return "task:" + task.id; } };
`

func runTaskPluginDryRun(t *testing.T, body string) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: "dryrun-probe"}}
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task/dryrun-probe/dryrun", strings.NewReader(body))
	context.Request.Header.Set("Content-Type", "application/json")
	DryRunTaskPlugin(context)
	return recorder
}

func TestDryRunTaskPluginExecutesHookAndRendererMember(t *testing.T) {
	setupTaskPluginControllerTest(t)
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: "dryrun-probe", APIVersion: 1, Version: "1.0.0", Source: dryRunPluginSource, SourceHash: "hash", Enabled: true}))

	hookRecorder := runTaskPluginDryRun(t, `{"hook":"buildSubmitRequest","args":[{"model":"doc-1"}]}`)
	assert.Contains(t, hookRecorder.Body.String(), `"success":true`)
	assert.Contains(t, hookRecorder.Body.String(), `"model":"doc-1"`)

	memberRecorder := runTaskPluginDryRun(t, `{"hook":"native","member":"info","args":[{}, {"id":"t-1"}]}`)
	assert.Contains(t, memberRecorder.Body.String(), `"success":true`)
	assert.Contains(t, memberRecorder.Body.String(), "task:t-1")
}

func TestDryRunTaskPluginReportsUnknownHook(t *testing.T) {
	setupTaskPluginControllerTest(t)
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: "dryrun-probe", APIVersion: 1, Version: "1.0.0", Source: dryRunPluginSource, SourceHash: "hash", Enabled: true}))

	recorder := runTaskPluginDryRun(t, `{"hook":"missingHook"}`)

	assert.Contains(t, recorder.Body.String(), `"success":false`)
	assert.Contains(t, recorder.Body.String(), `plugin export \"missingHook\" not found`)
}

func TestDryRunTaskPluginSurfacesBadArgumentErrors(t *testing.T) {
	setupTaskPluginControllerTest(t)
	require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: "dryrun-probe", APIVersion: 1, Version: "1.0.0", Source: dryRunPluginSource, SourceHash: "hash", Enabled: true}))

	malformedRecorder := runTaskPluginDryRun(t, `{"hook":"buildSubmitRequest","args":[{`)
	assert.Contains(t, malformedRecorder.Body.String(), `"success":false`)

	rejectedRecorder := runTaskPluginDryRun(t, `{"hook":"buildSubmitRequest","args":[{}]}`)
	assert.Contains(t, rejectedRecorder.Body.String(), `"success":false`)
	assert.Contains(t, rejectedRecorder.Body.String(), "model required")
}

func TestUploadTaskPluginPreflightConflict(t *testing.T) {
	setupTaskPluginControllerTest(t)
	enabledFalse := false
	tests := []struct {
		name        string
		key         string
		enabled     *bool
		force       bool
		wantSuccess bool
		wantError   string
	}{
		{
			name:      "enabled conflict rejected",
			key:       "preflight-reject",
			wantError: "channelType 50 conflicts",
		},
		{
			name:      "force does not bypass a conflict",
			key:       "preflight-force",
			force:     true,
			wantError: "channelType 50 conflicts",
		},
		{
			name:        "disabled skips preflight",
			key:         "preflight-disabled",
			enabled:     &enabledFalse,
			wantSuccess: true,
		},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			cleanupTaskPluginControllerRuntime(t, testCase.key)
			source := taskPluginControllerChannelSource(testCase.key, "1.0.0", 50)
			payload := map[string]any{"source": source}
			if testCase.enabled != nil {
				payload["enabled"] = *testCase.enabled
			}
			if testCase.force {
				payload["force"] = true
			}
			body, err := common.Marshal(payload)
			require.NoError(t, err)
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
			context.Request.Header.Set("Content-Type", "application/json")

			UploadTaskPlugin(context)

			if testCase.wantSuccess {
				assert.Contains(t, recorder.Body.String(), `"success":true`)
				stored, err := model.GetTaskPluginVersion(testCase.key, "")
				require.NoError(t, err)
				assert.False(t, stored.Enabled)
				return
			}
			assert.Contains(t, recorder.Body.String(), `"success":false`)
			assert.Contains(t, recorder.Body.String(), testCase.wantError)
			assert.Contains(t, recorder.Body.String(), "kling")
			var count int64
			require.NoError(t, model.DB.Model(&model.TaskPlugin{}).Where("key = ?", testCase.key).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func taskPluginControllerRouteSource(key, version, routePath string) string {
	return fmt.Sprintf(`
export const meta = {apiVersion: 1, key: %q, name: "Test", version: %q, author: {name: "Test"}, models: ["doc-1"], fetchMode: "per_task",
	routes: [{method: "POST", path: %q, type: "submit", decode: "createJob", render: "jobCreated"}]};
export const native = {
	createJob(ctx) { return {kind: "submit", model: ctx.body.value.model, requestBody: ctx.body.value}; },
	jobCreated(ctx, task) { return {id: task.task_id}; },
};
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`, key, version, routePath)
}

func postTaskPluginUpload(t *testing.T, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	body, err := common.Marshal(payload)
	require.NoError(t, err)
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
	context.Request.Header.Set("Content-Type", "application/json")
	UploadTaskPlugin(context)
	return recorder
}

func deleteTaskPluginVersionRequest(t *testing.T, key, version string) *httptest.ResponseRecorder {
	t.Helper()
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: key}, {Key: "version", Value: version}}
	context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/"+key+"/versions/"+version, nil)
	DeleteTaskPluginVersion(context)
	return recorder
}

// The plugin list and detail name the declared routes the gateway leaves to
// the /{key} address, for the version that serves.
func TestTaskPluginListAndDetailReportSkippedRoutes(t *testing.T) {
	setupTaskPluginControllerTest(t)
	cleanupTaskPluginControllerRuntime(t, "skipped-probe")
	// Stands in for the router, which skips a third-party plugin's routes
	// under the host's namespaces.
	require.NoError(t, jsplugin.DefaultRegistry.SetGenerationPreparer(func(candidate, _ *jsplugin.RoutingGeneration) (jsplugin.PreparedRoutingGeneration, error) {
		var skipped []jsplugin.SkippedRoute
		if plugin, ok := candidate.Get("skipped-probe"); ok {
			skipped = append(skipped, jsplugin.SkippedRoute{PluginKey: "skipped-probe", Route: plugin.Meta.Routes[0], Reason: "host_namespace"})
		}
		return jsplugin.PreparedRoutingGeneration{Generation: candidate.WithSkippedRoutes(skipped)}, nil
	}))
	t.Cleanup(func() { require.NoError(t, jsplugin.DefaultRegistry.SetGenerationPreparer(nil)) })
	require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerRouteSource("skipped-probe", "1.0.0", "/v1/videos/probe")}).Body.String(), `"success":true`)

	assert.Equal(t, []string{"POST /v1/videos/probe"}, listTaskPluginItem(t, "skipped-probe").SkippedRoutes)
	assert.Equal(t, []string{}, listTaskPluginItem(t, "doubao").SkippedRoutes)
	for key, want := range map[string][]string{"skipped-probe": {"POST /v1/videos/probe"}, "doubao": {}} {
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Params = gin.Params{{Key: "key", Value: key}}
		context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/"+key, nil)
		GetTaskPlugin(context)
		var response struct {
			Data taskPluginDetail `json:"data"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		assert.Equal(t, want, response.Data.SkippedRoutes, key)
	}
}

// With two enabled plugins whose routing conflicts, the restart order would
// pick the one that serves. Every path that puts a plugin into service refuses
// a conflict and changes nothing.
func TestTaskPluginSwitchOnPathsRejectRoutingConflicts(t *testing.T) {
	t.Run("switching on a stored plugin", func(t *testing.T) {
		setupTaskPluginControllerTest(t)
		cleanupTaskPluginControllerRuntime(t, "conflict-zeta")
		cleanupTaskPluginControllerRuntime(t, "conflict-alpha")
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("conflict-zeta", "1.0.0", 990)}).Body.String(), `"success":true`)
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("conflict-alpha", "1.0.0", 990), "enabled": false}).Body.String(), `"success":true`)

		recorder := postTaskPluginStatus(t, "conflict-alpha", "", `{"enabled":true}`)
		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "channelType 990 conflicts")
		assert.Contains(t, recorder.Body.String(), "conflict-zeta")
		stored, err := model.GetTaskPluginVersion("conflict-alpha", "")
		require.NoError(t, err)
		assert.False(t, stored.Enabled)

		require.Contains(t, postTaskPluginStatus(t, "conflict-zeta", "", `{"enabled":false}`).Body.String(), `"success":true`)
		assert.Contains(t, postTaskPluginStatus(t, "conflict-alpha", "", `{"enabled":true}`).Body.String(), `"success":true`)
		serving, ok := jsplugin.DefaultRegistry.GetByChannelType(990)
		require.True(t, ok)
		assert.Equal(t, "conflict-alpha", serving.Meta.Key)
	})

	t.Run("switching on a factory built-in", func(t *testing.T) {
		setupTaskPluginFactoryDisableTest(t)
		cleanupTaskPluginControllerRuntime(t, "kling-rival")
		require.Contains(t, postTaskPluginStatus(t, "kling", "", `{"enabled":false}`).Body.String(), `"success":true`)
		// With the built-in off, another plugin may take its channel type.
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("kling-rival", "1.0.0", 50)}).Body.String(), `"success":true`)

		recorder := postTaskPluginStatus(t, "kling", "", `{"enabled":true}`)
		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "channelType 50 conflicts")
		assert.Equal(t, []string{"kling"}, setting.GetTaskPluginDisabledFactoryKeys())
		_, ok := jsplugin.DefaultRegistry.Get("kling")
		assert.False(t, ok)

		require.Contains(t, postTaskPluginStatus(t, "kling-rival", "", `{"enabled":false}`).Body.String(), `"success":true`)
		assert.Contains(t, postTaskPluginStatus(t, "kling", "", `{"enabled":true}`).Body.String(), `"success":true`)
		_, ok = jsplugin.DefaultRegistry.Get("kling")
		assert.True(t, ok)
	})

	t.Run("activating a version", func(t *testing.T) {
		setupTaskPluginControllerTest(t)
		cleanupTaskPluginControllerRuntime(t, "activate-conflict")
		cleanupTaskPluginControllerRuntime(t, "activate-rival")
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("activate-rival", "1.0.0", 991)}).Body.String(), `"success":true`)
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerTestSource("activate-conflict", "1.0.0")}).Body.String(), `"success":true`)
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("activate-conflict", "2.0.0", 991), "enabled": false}).Body.String(), `"success":true`)

		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Params = gin.Params{{Key: "key", Value: "activate-conflict"}}
		context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task/activate-conflict/activate", strings.NewReader(`{"version":"2.0.0"}`))
		context.Request.Header.Set("Content-Type", "application/json")
		ActivateTaskPlugin(context)

		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "activate-rival")
		active, err := model.GetTaskPluginVersion("activate-conflict", "")
		require.NoError(t, err)
		assert.Equal(t, "1.0.0", active.Version)
		runtimePlugin, ok := jsplugin.DefaultRegistry.Get("activate-conflict")
		require.True(t, ok)
		assert.Equal(t, "1.0.0", runtimePlugin.Meta.Version)
	})

	t.Run("deleting the active version promotes a conflicting one", func(t *testing.T) {
		setupTaskPluginControllerTest(t)
		cleanupTaskPluginControllerRuntime(t, "delete-conflict")
		cleanupTaskPluginControllerRuntime(t, "delete-rival")
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerTestSource("delete-conflict", "1.0.0")}).Body.String(), `"success":true`)
		// Stored switched on before the rival existed, so its own check passed.
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("delete-conflict", "2.0.0", 992)}).Body.String(), `"success":true`)
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("delete-rival", "1.0.0", 992)}).Body.String(), `"success":true`)

		recorder := deleteTaskPluginVersionRequest(t, "delete-conflict", "1.0.0")
		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "delete-rival")
		active, err := model.GetTaskPluginVersion("delete-conflict", "")
		require.NoError(t, err)
		assert.Equal(t, "1.0.0", active.Version)

		// Deleting a version that promotes nothing is unaffected.
		assert.Contains(t, deleteTaskPluginVersionRequest(t, "delete-conflict", "2.0.0").Body.String(), `"success":true`)
		versions, err := model.ListTaskPluginVersions("delete-conflict")
		require.NoError(t, err)
		require.Len(t, versions, 1)
		assert.Equal(t, "1.0.0", versions[0].Version)
	})

	t.Run("deleting or switching off the active version hands back a conflicting built-in", func(t *testing.T) {
		setupTaskPluginFactoryDisableTest(t)
		cleanupTaskPluginControllerRuntime(t, "kling")
		cleanupTaskPluginControllerRuntime(t, "kling-rival")
		const overrideVersion = "9.9.9-no-channel-type"
		overrideSource := taskPluginControllerTestSource("kling", overrideVersion)
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": overrideSource}).Body.String(), `"success":true`)
		// The override serving kling does not claim channel type 50, so the rival may.
		require.Contains(t, postTaskPluginUpload(t, map[string]any{"source": taskPluginControllerChannelSource("kling-rival", "1.0.0", 50)}).Body.String(), `"success":true`)

		recorder := deleteTaskPluginVersionRequest(t, "kling", overrideVersion)
		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "channelType 50 conflicts")
		recorder = postTaskPluginUpload(t, map[string]any{"source": overrideSource, "enabled": false})
		assert.Contains(t, recorder.Body.String(), `"success":false`)
		assert.Contains(t, recorder.Body.String(), "channelType 50 conflicts")

		active, err := model.GetTaskPluginVersion("kling", "")
		require.NoError(t, err)
		assert.True(t, active.Enabled)
		runtimePlugin, ok := jsplugin.DefaultRegistry.Get("kling")
		require.True(t, ok)
		assert.Equal(t, overrideVersion, runtimePlugin.Meta.Version)
	})
}

func TestUploadTaskPluginReportsUnknownMetaField(t *testing.T) {
	body, err := common.Marshal(map[string]any{
		"source": `export const meta = { futureField: true };`,
	})
	require.NoError(t, err)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", bytes.NewReader(body))
	c.Request.Header.Set("Content-Type", "application/json")
	c.Request.Header.Set("Accept-Language", "zh-CN")
	UploadTaskPlugin(c)
	require.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success       bool           `json:"success"`
		Message       string         `json:"message"`
		MessageKey    string         `json:"message_key"`
		MessageParams map[string]any `json:"message_params"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.False(t, response.Success)
	assert.Equal(t, `Plugin metadata contains an unknown field "futureField". If this plugin was downloaded from the official marketplace, it may require a newer version of new-api. Try updating new-api and installing the plugin again.`, response.Message)
	assert.Equal(t, `Plugin metadata contains an unknown field "{{field}}". If this plugin was downloaded from the official marketplace, it may require a newer version of new-api. Try updating new-api and installing the plugin again.`, response.MessageKey)
	assert.Equal(t, map[string]any{"field": "futureField"}, response.MessageParams)
}

func TestUploadTaskPluginRejectsMetaViolatingV1Schema(t *testing.T) {
	setupTaskPluginControllerTest(t)
	cases := []struct {
		name          string
		meta          string
		expectedError string
	}{
		{
			name:          "key with uppercase characters",
			meta:          `{apiVersion: 1, key: "Bad-Key", name: "Bad", version: "1.0.0", author: {name: "Test"}, models: ["doc-1"], fetchMode: "per_task"}`,
			expectedError: "plugin meta key must match",
		},
		{
			name:          "version that is not semver",
			meta:          `{apiVersion: 1, key: "bad-plugin", name: "Bad", version: "one", author: {name: "Test"}, models: ["doc-1"], fetchMode: "per_task"}`,
			expectedError: "plugin meta version must be semver",
		},
		{
			name:          "unsupported fetch mode",
			meta:          `{apiVersion: 1, key: "bad-plugin", name: "Bad", version: "1.0.0", author: {name: "Test"}, models: ["doc-1"], fetchMode: "sometimes"}`,
			expectedError: "plugin meta fetchMode must be per_task or batch",
		},
		{
			name:          "empty model list",
			meta:          `{apiVersion: 1, key: "bad-plugin", name: "Bad", version: "1.0.0", author: {name: "Test"}, models: [], fetchMode: "per_task"}`,
			expectedError: "plugin meta models must contain at least one model",
		},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			source := "export const meta = " + testCase.meta + `;
export function buildSubmitRequest() { return {}; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`
			body, err := common.Marshal(map[string]any{"source": source})
			require.NoError(t, err)
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
			context.Request.Header.Set("Content-Type", "application/json")

			UploadTaskPlugin(context)

			assert.Contains(t, recorder.Body.String(), `"success":false`)
			assert.Contains(t, recorder.Body.String(), testCase.expectedError)
			var count int64
			require.NoError(t, model.DB.Model(&model.TaskPlugin{}).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func TestDeletePureFactoryPluginIsRejected(t *testing.T) {
	for _, query := range []string{"", "?force=true"} {
		t.Run(query, func(t *testing.T) {
			setupTaskPluginControllerTest(t)
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Params = gin.Params{{Key: "key", Value: "kling"}, {Key: "version", Value: "1.0.0"}}
			context.Request = httptest.NewRequest(http.MethodDelete, "/api/plugin/task/kling/versions/1.0.0"+query, nil)

			DeleteTaskPluginVersion(context)

			assert.Contains(t, recorder.Body.String(), `"success":false`)
			assert.Contains(t, recorder.Body.String(), "factory plugins cannot be deleted")
			_, ok := jsplugin.DefaultRegistry.Get("kling")
			assert.True(t, ok)
		})
	}
}

func TestUploadTaskPluginSourceSha256(t *testing.T) {
	setupTaskPluginControllerTest(t)
	tests := []struct {
		name        string
		key         string
		withHash    bool
		hash        string
		wantSuccess bool
		wantError   string
	}{
		{
			name:        "matching hash succeeds",
			key:         "sha256-match",
			withHash:    true,
			wantSuccess: true,
		},
		{
			name:      "mismatching hash rejected",
			key:       "sha256-mismatch",
			withHash:  true,
			hash:      "deadbeef",
			wantError: "plugin source sha256 mismatch",
		},
		{
			name:        "absent field unchanged",
			key:         "sha256-absent",
			wantSuccess: true,
		},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			cleanupTaskPluginControllerRuntime(t, testCase.key)
			source := taskPluginControllerTestSource(testCase.key, "1.0.0")
			payload := map[string]any{"source": source}
			if testCase.withHash {
				hash := testCase.hash
				if hash == "" {
					hash = "  " + strings.ToUpper(fmt.Sprintf("%x", sha256.Sum256([]byte(source)))) + "  "
				}
				payload["sourceSha256"] = hash
			}
			body, err := common.Marshal(payload)
			require.NoError(t, err)
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", strings.NewReader(string(body)))
			context.Request.Header.Set("Content-Type", "application/json")

			UploadTaskPlugin(context)

			if testCase.wantSuccess {
				assert.Contains(t, recorder.Body.String(), `"success":true`)
				_, err = model.GetTaskPluginVersion(testCase.key, "")
				require.NoError(t, err)
				return
			}
			assert.Contains(t, recorder.Body.String(), `"success":false`)
			assert.Contains(t, recorder.Body.String(), testCase.wantError)
			var count int64
			require.NoError(t, model.DB.Model(&model.TaskPlugin{}).Where("key = ?", testCase.key).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func setupTaskPluginMarketplaceSourcesTest(t *testing.T) {
	t.Helper()
	setupTaskPluginControllerTest(t)
	originalMap := common.OptionMap
	common.OptionMapRWMutex.Lock()
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = originalMap
		common.OptionMapRWMutex.Unlock()
	})
}

func TestGetTaskPluginMarketplaceSourcesDefaultWhenUnset(t *testing.T) {
	setupTaskPluginMarketplaceSourcesTest(t)
	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/marketplace/sources", nil)

	GetTaskPluginMarketplaceSources(context)

	var response struct {
		Success bool                                  `json:"success"`
		Data    []setting.TaskPluginMarketplaceSource `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	require.Equal(t, []setting.TaskPluginMarketplaceSource{
		{Name: "Official", IndexURL: "https://www.newapi.ai/api/v1/plugins/index.json"},
		{Name: "GitHub", IndexURL: "https://raw.githubusercontent.com/QuantumNous/new-api-plugins/main/index.json"},
	}, response.Data)
	var count int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where("key = ?", setting.TaskPluginMarketplaceSourcesKey).Count(&count).Error)
	assert.Zero(t, count)
}

func TestUpdateTaskPluginMarketplaceSourcesRoundTrip(t *testing.T) {
	setupTaskPluginMarketplaceSourcesTest(t)
	payload := []setting.TaskPluginMarketplaceSource{
		{Name: "Mirror", IndexURL: "https://example.com/plugins/index.json"},
		{Name: "Official", IndexURL: "https://www.newapi.ai/api/v1/plugins/index.json"},
	}
	body, err := common.Marshal(payload)
	require.NoError(t, err)
	putRecorder := httptest.NewRecorder()
	putContext, _ := gin.CreateTestContext(putRecorder)
	putContext.Request = httptest.NewRequest(http.MethodPut, "/api/plugin/task/marketplace/sources", strings.NewReader(string(body)))
	putContext.Request.Header.Set("Content-Type", "application/json")

	UpdateTaskPluginMarketplaceSources(putContext)

	assert.Contains(t, putRecorder.Body.String(), `"success":true`)

	getRecorder := httptest.NewRecorder()
	getContext, _ := gin.CreateTestContext(getRecorder)
	getContext.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/marketplace/sources", nil)
	GetTaskPluginMarketplaceSources(getContext)

	var response struct {
		Success bool                                  `json:"success"`
		Data    []setting.TaskPluginMarketplaceSource `json:"data"`
	}
	require.NoError(t, common.Unmarshal(getRecorder.Body.Bytes(), &response))
	require.True(t, response.Success)
	assert.Equal(t, payload, response.Data)
}

func TestUpdateTaskPluginMarketplaceSourcesValidation(t *testing.T) {
	setupTaskPluginMarketplaceSourcesTest(t)
	tests := []struct {
		name    string
		body    string
		wantErr string
	}{
		{
			name:    "empty name",
			body:    `[{"name":"","index_url":"https://example.com/index.json"}]`,
			wantErr: "marketplace source name is required",
		},
		{
			name:    "invalid URL",
			body:    `[{"name":"Local","index_url":"not-a-url"}]`,
			wantErr: "marketplace source index_url must be an absolute http(s) URL",
		},
	}
	for _, testCase := range tests {
		t.Run(testCase.name, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Request = httptest.NewRequest(http.MethodPut, "/api/plugin/task/marketplace/sources", strings.NewReader(testCase.body))
			context.Request.Header.Set("Content-Type", "application/json")

			UpdateTaskPluginMarketplaceSources(context)

			assert.Contains(t, recorder.Body.String(), `"success":false`)
			assert.Contains(t, recorder.Body.String(), testCase.wantErr)
			assert.Empty(t, common.OptionMap[setting.TaskPluginMarketplaceSourcesKey])
			var count int64
			require.NoError(t, model.DB.Model(&model.Option{}).Where("key = ?", setting.TaskPluginMarketplaceSourcesKey).Count(&count).Error)
			assert.Zero(t, count)
		})
	}
}

func TestTaskPluginDisplayOrderAndMetadata(t *testing.T) {
	setupTaskPluginControllerTest(t)
	const website = "https://example.com/plugins"
	keys := []string{"display-low", "display-zero", "display-beta", "display-alpha"}
	priorities := []int{-10, 0, 50, 50}
	for i, key := range keys {
		source := strings.Replace(taskPluginControllerTestSource(key, "1.0.0"), "apiVersion: 1,", fmt.Sprintf("apiVersion: 1, sortPriority: %d, website: %q,", priorities[i], website), 1)
		_, err := jsplugin.DefaultRegistry.Register(source, jsplugin.Options{})
		require.NoError(t, err)
		cleanupTaskPluginControllerRuntime(t, key)
		require.NoError(t, model.SaveTaskPlugin(&model.TaskPlugin{Key: key, Version: "1.0.0", APIVersion: 1, Source: model.LongText(source), Enabled: true}))
	}
	for _, endpoint := range []string{"list", "options"} {
		t.Run(endpoint, func(t *testing.T) {
			recorder := httptest.NewRecorder()
			context, _ := gin.CreateTestContext(recorder)
			context.Request = httptest.NewRequest(http.MethodGet, "/", nil)
			var metas []jsplugin.Meta
			if endpoint == "list" {
				ListTaskPlugins(context)
				var response struct {
					Success bool
					Data    []taskPluginListItem
				}
				require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
				require.True(t, response.Success)
				for _, item := range response.Data {
					metas = append(metas, item.Meta)
				}
			} else {
				GetTaskPluginOptions(context)
				var response struct {
					Success bool
					Data    []jsplugin.Meta
				}
				require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
				require.True(t, response.Success)
				metas = response.Data
			}
			var ordered []string
			for _, meta := range metas {
				if strings.HasPrefix(meta.Key, "display-") {
					ordered = append(ordered, meta.Key)
					assert.Equal(t, website, meta.Website)
				}
			}
			assert.Equal(t, []string{"display-alpha", "display-beta", "display-zero", "display-low"}, ordered)
		})
	}
}

func TestUploadTaskPluginStoresSidecarIconAndServesIt(t *testing.T) {
	setupTaskPluginControllerTest(t)
	const key = "icon-sidecar"
	source := taskPluginControllerTestSource(key, "1.0.0")
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister(key) })
	svgIcon := "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><circle cx="4" cy="4" r="4"/></svg>`))
	upload := func(icon string) *httptest.ResponseRecorder {
		body, err := common.Marshal(map[string]any{"source": source, "icon": icon})
		require.NoError(t, err)
		recorder := httptest.NewRecorder()
		context, _ := gin.CreateTestContext(recorder)
		context.Request = httptest.NewRequest(http.MethodPost, "/api/plugin/task", bytes.NewReader(body))
		context.Request.Header.Set("Content-Type", "application/json")
		UploadTaskPlugin(context)
		return recorder
	}

	rejected := upload("data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>`)))
	assert.Contains(t, rejected.Body.String(), `"success":false`)
	assert.Contains(t, rejected.Body.String(), "script")
	_, err := model.GetTaskPluginVersion(key, "1.0.0")
	require.ErrorIs(t, err, gorm.ErrRecordNotFound, "a rejected icon must not store the plugin")

	accepted := upload(svgIcon)
	require.Contains(t, accepted.Body.String(), `"success":true`)
	assert.Contains(t, accepted.Body.String(), `"has_icon":true`)
	assert.NotContains(t, accepted.Body.String(), "base64,", "icon bytes never travel inside detail JSON")
	stored, err := model.GetTaskPluginVersion(key, "1.0.0")
	require.NoError(t, err)
	assert.Equal(t, svgIcon, string(stored.Icon))

	item := listTaskPluginItem(t, key)
	assert.True(t, item.HasIcon)

	recorder := httptest.NewRecorder()
	context, _ := gin.CreateTestContext(recorder)
	context.Params = gin.Params{{Key: "key", Value: key}}
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/"+key+"/icon", nil)
	GetTaskPluginIcon(context)
	require.Equal(t, http.StatusOK, recorder.Code)
	assert.Equal(t, "image/svg+xml", recorder.Header().Get("Content-Type"))
	assert.Equal(t, "nosniff", recorder.Header().Get("X-Content-Type-Options"))
	assert.Contains(t, recorder.Body.String(), "<circle")

	missing := httptest.NewRecorder()
	context, _ = gin.CreateTestContext(missing)
	context.Params = gin.Params{{Key: "key", Value: "no-such-plugin"}}
	context.Request = httptest.NewRequest(http.MethodGet, "/api/plugin/task/no-such-plugin/icon", nil)
	GetTaskPluginIcon(context)
	assert.Equal(t, http.StatusNotFound, missing.Code)
}

func TestUpstreamOfferPublicationDatabaseMatrix(t *testing.T) {
	const key, oldID, newID = "zenveo", "sd25-720p-per-video-5.5", "sd25-720p-per-video-5.6"
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}, &model.Channel{}, &model.Ability{}, &model.Option{}, &model.Log{}))
			cleanupTaskPluginControllerRuntime(t, key)
			type reply struct {
				Success bool
				Message string
				Data    taskOfferPreview
			}
			router := gin.New()
			router.POST("/offers/:key", UpdateTaskOffer)
			post := func(revision string, edit model.TaskOfferEdit, confirm string) reply {
				data, err := common.Marshal(gin.H{"revision": revision, "offer": edit, "confirmation": confirm})
				require.NoError(t, err)
				req := httptest.NewRequest(http.MethodPost, "/offers/"+key, bytes.NewReader(data))
				req.Header.Set("Content-Type", "application/json")
				res := httptest.NewRecorder()
				router.ServeHTTP(res, req)
				require.Equal(t, http.StatusOK, res.Code)
				var r reply
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &r))
				return r
			}
			state, err := activeTaskOffers(t.Context(), key)
			require.NoError(t, err)
			require.Len(t, state.Offers, 4)
			ch := model.Channel{Name: "Test promotions", Key: "fixture", Type: constant.ChannelTypeTaskPlugin, Models: oldID, Group: "default,vip", Setting: common.GetPointer(`{"task_plugin_key":"zenveo"}`)}
			require.NoError(t, ch.Insert())
			other := model.Channel{Name: "Other provider", Key: "fixture", BaseURL: common.GetPointer("https://other.example"), UsedQuota: 42, Type: constant.ChannelTypeTaskPlugin, Models: oldID, Setting: common.GetPointer(`{"task_plugin_key":"miliapi"}`)}
			require.NoError(t, other.Insert())
			edited := state.Offers[0].TaskOfferEdit
			edited.SaleFen = common.GetPointer(560)
			r := post(state.Revision, edited, "")
			require.True(t, r.Success, r.Message)
			require.Equal(t, newID, r.Data.Next.Model)
			require.Equal(t, []model.OfferChannelChange{{ID: ch.Id, Name: ch.Name, Add: []string{newID}}}, r.Data.Channels)
			var versions int64
			require.NoError(t, db.Model(&model.TaskPlugin{}).Count(&versions).Error)
			assert.Zero(t, versions)
			// A channel can become unreadable after preview, including one bound to another plugin.
			batchPreview, release, offers, err := prepareTaskOffers(t.Context(), key, state, []model.TaskOfferEdit{edited})
			require.NoError(t, err)
			validSetting := *other.Setting
			brokenSetting := `{"task_plugin_key":"miliapi","task_extend_plugin_keys":false}`
			require.NoError(t, db.Model(&other).Update("setting", brokenSetting).Error)
			before, err := model.GetChannelById(other.Id, true)
			require.NoError(t, err)
			badPreview := post(state.Revision, edited, "")
			require.False(t, badPreview.Success)
			channelNumber := fmt.Sprintf("#%d", other.Id)
			assert.Contains(t, badPreview.Message, channelNumber)
			factory := &model.TaskPlugin{Key: key, APIVersion: 1, Version: state.Version, Source: model.LongText(state.Source), SourceHash: state.Revision, Active: true, Enabled: true}
			err = model.PublishTaskOffer(release, state.ActiveHash, factory, state.Offers, offers, batchPreview.Offers, batchPreview.Channels)
			require.ErrorContains(t, err, channelNumber)
			var projection model.Channel
			require.NoError(t, db.Select("id", "setting").First(&projection, other.Id).Error)
			assert.Empty(t, projection.GetSetting().TaskPluginBindings())
			after, err := model.GetChannelById(other.Id, true)
			require.NoError(t, err)
			assert.Equal(t, before, after)
			bound, err := model.GetChannelById(ch.Id, true)
			require.NoError(t, err)
			assert.Equal(t, oldID, bound.Models)
			var newAbilities int64
			require.NoError(t, db.Model(&model.Ability{}).Where("model = ?", newID).Count(&newAbilities).Error)
			assert.Zero(t, newAbilities)
			require.NoError(t, db.Model(&model.TaskPlugin{}).Count(&versions).Error)
			assert.Zero(t, versions)
			require.NoError(t, db.Model(&other).Update("setting", validSetting).Error)
			// An intervening manual channel edit invalidates the confirmation without changing the plugin.
			require.NoError(t, db.Model(&ch).Update("model_mapping", `{"`+oldID+`":"`+edited.Wire+`"}`).Error)
			assert.False(t, post(state.Revision, edited, r.Data.Confirmation).Success)
			require.NoError(t, db.Model(&ch).Update("model_mapping", nil).Error)
			r = post(state.Revision, edited, r.Data.Confirmation)
			require.True(t, r.Success, r.Message)
			active, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			assert.Equal(t, `tier("720p", u("requests") * 5.6)`, active.Meta.ModelDefaults[newID].BillingExpr)
			for _, pair := range [][2]string{{oldID, state.Offers[3].Wire}, {newID, edited.Wire}} {
				var built struct{ Body struct{ Model string } }
				ctx := map[string]any{"baseUrl": "https://example.test", "model": pair[0], "requestBody": map[string]any{"prompt": "preview"}, "publicTaskId": "fixture"}
				require.NoError(t, active.Engine.CallInto(t.Context(), &built, "buildSubmitRequest", ctx))
				assert.Equal(t, pair[1], built.Body.Model)
			}
			persisted, err := model.GetChannelById(ch.Id, true)
			require.NoError(t, err)
			assert.Equal(t, []string{oldID, newID}, persisted.GetModels())
			assert.Equal(t, "fixture", persisted.Key)
			assert.Equal(t, "default,vip", persisted.Group)
			var abilities []model.Ability
			require.NoError(t, db.Where("channel_id = ? AND model = ?", ch.Id, newID).Find(&abilities).Error)
			assert.Len(t, abilities, 2)
			unaffected, err := model.GetChannelById(other.Id, false)
			require.NoError(t, err)
			assert.Equal(t, oldID, unaffected.Models)
			assert.False(t, post(state.Revision, edited, r.Data.Confirmation).Success)
			state, err = activeTaskOffers(t.Context(), key)
			require.NoError(t, err)
			// Retiring the last member of just one price pool removes only that pool.
			retire := edited
			retire.Enabled = false
			r = post(state.Revision, retire, "")
			require.True(t, r.Success, r.Message)
			require.Len(t, r.Data.Channels, 1)
			assert.Equal(t, []string{newID}, r.Data.Channels[0].Remove)
			r = post(state.Revision, retire, r.Data.Confirmation)
			require.True(t, r.Success, r.Message)
			state, err = activeTaskOffers(t.Context(), key)
			require.NoError(t, err)
			template := state.Offers[1].Wire
			clone := model.TaskOfferEdit{Wire: "new-promotion", Resolution: "720p", Template: template, CostFen: common.GetPointer(280), Enabled: true}
			r = post(state.Revision, clone, "")
			require.True(t, r.Success, r.Message)
			assert.Equal(t, "sd25-720p-per-video-4", r.Data.Next.Model)
			clone.SaleFen = common.GetPointer(270)
			assert.False(t, post(state.Revision, clone, "").Success)

			// Two newly discovered SKUs share a public price channel and are published together.
			const first, second, perSecond, short = "new-seedance2.5-A", "new-seedance2.5-B", "new-seedance2.5-seconds", "new-seedance2.5-short"
			var cents atomic.Int64
			cents.Store(450)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				assert.Equal(t, http.MethodGet, req.Method)
				assert.Empty(t, req.Header.Get("Authorization"))
				assert.Empty(t, req.Header.Get("Cookie"))
				response := gin.H{"success": true, "data": gin.H{"usd_exchange_rate": 7.3}}
				if req.URL.Path == "/api/pricing" {
					rows := []gin.H{}
					for _, name := range []string{template, retire.Wire, first, second, perSecond, short} {
						unit, tags, price := "video_count", "30图10音10视/720P/5-30秒/全天打", 4.5
						switch name {
						case first:
							price = float64(cents.Load()) / 100
						case perSecond:
							unit = "seconds"
						case short:
							tags = "30图10音10视/720P/5-15秒/全天打"
						}
						rows = append(rows, gin.H{"model_name": name, "tags": tags, "enable_groups": []string{"default"}, "supported_endpoint_types": []string{"openai-video"}, "billing_expr": fmt.Sprintf(`tier("base", u("%s") * (%.2f / 7.3))`, unit, price), "billing_usage_schema": gin.H{unit: gin.H{"type": "number", "unit": "count"}}})
					}
					response = gin.H{"success": true, "group_ratio": gin.H{"default": 1}, "data": rows}
				} else {
					assert.Equal(t, "/api/status", req.URL.Path)
				}
				data, e := common.Marshal(response)
				assert.NoError(t, e)
				_, _ = w.Write(data)
			}))
			t.Cleanup(server.Close)
			origin := offerCatalogOrigins[key]
			offerCatalogOrigins[key] = server.URL
			t.Cleanup(func() { offerCatalogOrigins[key] = origin })
			router.GET("/offers/:key", GetTaskOffers)
			listing := httptest.NewRecorder()
			router.ServeHTTP(listing, httptest.NewRequest(http.MethodGet, "/offers/"+key+"?discover=true", nil))
			var found struct {
				Success bool
				Data    taskOfferCatalog
			}
			require.NoError(t, common.Unmarshal(listing.Body.Bytes(), &found))
			require.True(t, found.Success, listing.Body.String())
			require.Len(t, found.Data.Candidates, 2)
			assert.ElementsMatch(t, []string{short, perSecond}, found.Data.Unmatched)
			imports := []taskOfferImport{}
			for i, candidate := range found.Data.Candidates {
				assert.Equal(t, []string{first, second}[i], candidate.Wire)
				require.Equal(t, []string{template}, candidate.Templates)
				require.Equal(t, common.GetPointer(450), candidate.CostFen)
				imports = append(imports, taskOfferImport{TaskOfferEdit: model.TaskOfferEdit{Wire: candidate.Wire, Template: template, Resolution: "720p", Enabled: true, CostFen: candidate.CostFen}, Quote: candidate.Quote})
			}
			batch := func(entries []taskOfferImport, confirmation string) (bool, taskOfferBatch, string) {
				t.Helper()
				data, e := common.Marshal(gin.H{"revision": state.Revision, "imports": entries, "confirmation": confirmation})
				require.NoError(t, e)
				req := httptest.NewRequest(http.MethodPost, "/offers/"+key, bytes.NewReader(data))
				req.Header.Set("Content-Type", "application/json")
				res := httptest.NewRecorder()
				router.ServeHTTP(res, req)
				require.Equal(t, http.StatusOK, res.Code)
				var reply struct {
					Success bool
					Data    taskOfferBatch
					Message string
				}
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &reply))
				return reply.Success, reply.Data, reply.Message
			}
			ok, _, _ = batch([]taskOfferImport{imports[0], imports[0]}, "")
			assert.False(t, ok)
			invalid := imports[0]
			invalid.Template = retire.Wire
			ok, _, _ = batch([]taskOfferImport{invalid}, "")
			assert.False(t, ok)
			ok, preview, msg := batch(imports, "")
			require.True(t, ok, msg)
			require.Len(t, preview.Offers, 2)
			const public = "sd25-720p-per-video-5.5"
			assert.Equal(t, public, preview.Offers[0].Model)
			assert.Equal(t, public, preview.Offers[1].Model)
			require.Empty(t, preview.Channels)
			require.NoError(t, db.Model(&model.TaskPlugin{}).Count(&versions).Error)
			cents.Store(460)
			ok, _, msg = batch(imports, preview.Confirmation)
			assert.False(t, ok)
			assert.Contains(t, msg, "Refresh the catalog")
			var count int64
			require.NoError(t, db.Model(&model.TaskPlugin{}).Count(&count).Error)
			assert.Equal(t, versions, count)
			cents.Store(450)
			ok, _, msg = batch(imports, preview.Confirmation)
			require.True(t, ok, msg)
			require.NoError(t, db.Model(&model.TaskPlugin{}).Count(&count).Error)
			assert.Equal(t, versions+1, count)
			persisted, err = model.GetChannelById(ch.Id, false)
			require.NoError(t, err)
			assert.Equal(t, []string{public}, persisted.GetModels())
			unaffected, err = model.GetChannelById(other.Id, false)
			require.NoError(t, err)
			assert.Equal(t, oldID, unaffected.Models)
			active, ok = jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			for _, entry := range imports {
				var built struct{ Body struct{ Model string } }
				require.NoError(t, active.Engine.CallInto(t.Context(), &built, "buildSubmitRequest", gin.H{"baseUrl": "https://example.test", "model": public, "upstreamModel": entry.Wire, "publicTaskId": "fixture", "requestBody": gin.H{"prompt": "preview"}}))
				assert.Equal(t, entry.Wire, built.Body.Model)
			}
			state, err = activeTaskOffers(t.Context(), key)
			require.NoError(t, err)
			updated, err := discoverTaskOffers(t.Context(), key, state)
			require.NoError(t, err)
			assert.Empty(t, updated.Candidates)

		})
	}
}

func TestTaskOfferClonesKeepProviderRequestProfile(t *testing.T) {
	db := modelManagementDB(t, "sqlite", "")
	require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}, &model.Channel{}, &model.Option{}))
	for _, tc := range []struct{ key, template, public string }{
		{"g7zy", "seedance_v2.5_full", "sd25-flash-720p-per-video-6.5"},
		{"mjapi", "", "sd25-720p-per-video-6.5"},
	} {
		t.Run(strings.TrimSuffix(tc.key+"/"+tc.template, "/"), func(t *testing.T) {
			const wire = "test-new-upstream-model"
			state, err := activeTaskOffers(t.Context(), tc.key)
			require.NoError(t, err)
			index := slices.IndexFunc(state.Offers, func(offer model.TaskPriceOffer) bool {
				return offer.Resolution == "720p" && (tc.template == "" || offer.Wire == tc.template)
			})
			require.NotEqual(t, -1, index)
			original := state.Offers[index]
			require.True(t, original.CanClone)
			edit := model.TaskOfferEdit{Wire: wire, Resolution: original.Resolution, Template: original.Wire, CostFen: common.GetPointer(610), SaleFen: common.GetPointer(650), Enabled: true}
			_, err = validateTaskOffer(state, edit, false)
			require.NoError(t, err)
			originalEdit := original.TaskOfferEdit
			originalEdit.SaleFen = common.GetPointer(600)
			preview, release, _, err := prepareTaskOffers(t.Context(), tc.key, state, []model.TaskOfferEdit{edit, originalEdit})
			require.NoError(t, err)
			require.Len(t, preview.Offers, 2)
			assert.Equal(t, tc.public, preview.Offers[0].Model)
			assert.Equal(t, original.Wire, preview.Offers[0].Template)
			assert.False(t, preview.Offers[0].CanClone)

			plugin, err := jsplugin.CompilePlugin(string(release.Source), jsplugin.Options{Key: tc.key, Version: release.Version})
			require.NoError(t, err)
			request := map[string]any{"prompt": "coast at dawn", "seconds": 5, "resolution": "720p", "aspect_ratio": "16:9"}
			driver := map[string]any{"model": preview.Offers[1].Model, "requestBody": request, "baseUrl": "https://channel.example", "apiKey": "fixture", "publicTaskId": "task_fixture"}
			var originalSubmit, clonedSubmit struct {
				URL  string
				Body map[string]any
			}
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &originalSubmit, "buildSubmitRequest", driver))
			assert.Equal(t, original.Wire, originalSubmit.Body["model"])
			driver["model"] = tc.public
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &clonedSubmit, "buildSubmitRequest", driver))
			assert.Equal(t, wire, clonedSubmit.Body["model"])
			originalSubmit.Body["model"] = wire
			assert.Equal(t, originalSubmit, clonedSubmit)

			driver["upstreamModel"] = wire
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &clonedSubmit, "buildSubmitRequest", driver))
			assert.Equal(t, wire, clonedSubmit.Body["model"])
			driver["upstreamModel"] = original.Wire
			assert.Error(t, plugin.Engine.CallInto(t.Context(), &clonedSubmit, "buildSubmitRequest", driver))
		})
	}
}

func TestUpstreamOfferCatalogCapabilityProfiles(t *testing.T) {
	for _, tc := range []struct {
		name, key, fields string
		cost              int
		eligible          bool
	}{
		{"ling flat 720p", "ling-light", `"video_pricing":{"pricing_mode":"per_resolution","min_duration_seconds":4,"max_duration_seconds":30,"default_duration_seconds":5,"discount":"1","rules":[{"resolution":"720p","price":"3.30"}]}`, 330, true},
		{"ling per second", "ling-light", `"video_pricing":{"pricing_mode":"per_second","min_duration_seconds":4,"max_duration_seconds":30,"default_duration_seconds":5,"discount":"1","rules":[{"resolution":"720p","price":"0.2"}]}`, 0, false},
		{"mili flat with capabilities", "miliapi", `"display_capabilities":{"kind":"video","resolutions":["720p"],"min_seconds":4,"max_seconds":30,"images":30},"billing_expr":"tier(\"base\", u(\"videos\") * (3 / 7.3))","billing_usage_schema":{"videos":{"unit":"count"}}`, 300, true},
		{"mili missing limits", "miliapi", `"display_capabilities":{"kind":"video","resolutions":["720p"]},"billing_expr":"tier(\"base\", u(\"videos\") * (3 / 7.3))","billing_usage_schema":{"videos":{"unit":"count"}}`, 0, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var row upstreamOfferRow
			require.NoError(t, common.UnmarshalJsonStr(`{"model_name":"new-sd25","enable_groups":["default"],"supported_endpoint_types":["openai-video"],`+tc.fields+`}`, &row))
			profile, cost := row.offerProfile(tc.key, 7.3, 1)
			assert.Equal(t, tc.eligible, profile.Capabilities != "")
			if tc.eligible {
				require.Equal(t, common.GetPointer(tc.cost), cost)
				_, missing := row.offerProfile(tc.key, 0, 0)
				assert.Nil(t, missing)
			} else {
				assert.Nil(t, cost)
			}
		})
	}
}

func TestTaskModelConfigPublicationDatabaseMatrix(t *testing.T) {
	const key, tableID, routeID, publicModel = "lecapi", "models", "lec-console-qn-2-5", "console-seedance-2-5"
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}, &model.Log{}))
			cleanupTaskPluginControllerRuntime(t, key)

			state, err := activeTaskModelConfig(t.Context(), key)
			require.NoError(t, err)
			routeTableIndex := slices.IndexFunc(state.Tables, func(table taskModelConfigTable) bool { return table.ID == tableID })
			require.NotEqual(t, -1, routeTableIndex)
			const template = "lec-qora-seedance-2-5-flash"
			var profile map[string]any
			require.NoError(t, common.Unmarshal(state.Tables[routeTableIndex].Rows[template], &profile))
			delete(profile, "retired")
			delete(profile, "privateRoute")

			profile["capabilityTemplate"] = template
			profile["billing"] = gin.H{"billing_unit": "second", "resolution_prices": gin.H{"480p": 0.17, "1080p": 0.21}}
			profile["parameters"].(map[string]any)["duration"].(map[string]any)["max"] = 12

			channel := model.Channel{
				Name:    "All LecAPI models",
				Key:     "fixture",
				Type:    constant.ChannelTypeTaskPlugin,
				Models:  strings.Join(state.Meta.Models, ","),
				Group:   "default",
				Status:  common.ChannelStatusEnabled,
				Setting: common.GetPointer(`{"task_plugin_key":"lecapi"}`),
			}
			require.NoError(t, channel.Insert())

			router := gin.New()
			router.POST("/model-config/:key", UpdateTaskModelConfig)
			type reply struct {
				Success bool
				Message string
				Data    taskModelConfigPreview
			}
			post := func(payload gin.H) reply {
				t.Helper()
				data, marshalErr := common.Marshal(payload)
				require.NoError(t, marshalErr)
				req := httptest.NewRequest(http.MethodPost, "/model-config/"+key, bytes.NewReader(data))
				req.Header.Set("Content-Type", "application/json")
				res := httptest.NewRecorder()
				router.ServeHTTP(res, req)
				require.Equal(t, http.StatusOK, res.Code)
				var response reply
				require.NoError(t, common.Unmarshal(res.Body.Bytes(), &response))
				return response
			}

			edits := []gin.H{{"table": tableID, "id": routeID, "value": profile}}
			draft := gin.H{"revision": state.Revision, "edits": edits}
			preview := post(draft)
			require.True(t, preview.Success, preview.Message)
			assert.Equal(t, []string{publicModel}, preview.Data.Added)
			assert.Equal(t, []model.OfferChannelChange{{ID: channel.Id, Name: channel.Name, Add: []string{publicModel}}}, preview.Data.Channels)
			_, err = model.GetTaskPluginVersion(key, "")
			require.ErrorIs(t, err, gorm.ErrRecordNotFound, "preview must not publish a plugin version")

			draft["confirmation"] = preview.Data.Confirmation
			published := post(draft)
			require.True(t, published.Success, published.Message)
			persisted, err := model.GetTaskPluginVersion(key, "")
			require.NoError(t, err)
			assert.Equal(t, preview.Data.Version, persisted.Version)
			updatedChannel, err := model.GetChannelById(channel.Id, false)
			require.NoError(t, err)
			assert.Contains(t, updatedChannel.GetModels(), publicModel)

			active, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			require.Contains(t, active.Meta.Models, publicModel)
			expression := active.Meta.ModelDefaults[publicModel].BillingExpr
			assert.Contains(t, expression, `tier("480p", u("seconds") * 0.18)`)
			assert.Contains(t, expression, `tier("1080p", u("seconds") * 0.22)`)
			ctx := gin.H{"model": publicModel, "baseUrl": "https://example.test", "requestBody": gin.H{"prompt": "boat", "duration": 7, "resolution": "1080p"}}
			var submitted struct {
				Body struct {
					Model, Resolution string
					Duration          int
				}
			}
			require.NoError(t, active.Engine.CallInto(t.Context(), &submitted, "buildSubmitRequest", ctx))
			assert.Equal(t, routeID, submitted.Body.Model)
			assert.Equal(t, 7, submitted.Body.Duration)
			assert.Equal(t, "1080p", submitted.Body.Resolution)
			ctx["requestBody"] = gin.H{"prompt": "boat", "duration": 13}
			_, err = active.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
			require.Error(t, err)
			assert.False(t, post(draft).Success, "stale drafts cannot overwrite a published version")
			var routes model.TaskModelRoutes
			require.NoError(t, active.Engine.CallInto(t.Context(), &routes, "listConfiguredModelRoutes"))
			assert.Equal(t, []string{routeID}, routes[publicModel])
		})
	}
}

func TestCustomTaskModelConfigPublicationDatabaseMatrix(t *testing.T) {
	const key, original, retired, newModel = "fixture-model-editor", "fixture-original-video", "fixture-retired-video", "vendor/video-v2"
	const source = `
const book = /*@model-config*/{"version":"","tables":{}}/*@end-model-config*/;
const rows = {
  "fixture-original-video": { wire: "private/original", rate: 1, max: 5 },
  "fixture-retired-video": { wire: "private/retired", rate: 1, max: 5 },
  ...book.tables.videos,
};
const models = Object.keys(rows).filter(model => !rows[model].retired);
export const meta = {
  apiVersion: 1, key: "fixture-model-editor", name: "Fixture video editor", author: { name: "Test" },
  version: book.version || "1.0.0", models, fetchMode: "per_task", channelTypes: [40],
  modelDefaults: Object.fromEntries(models.map(model => [model, { billingExpr: 'u("seconds") * ' + rows[model].rate }])),
  usageSchema: { seconds: { type: "number", unit: "second", description: { en: "Video generation unit price", zh: "视频生成单价" } } },
};
export function listModelConfiguration() { return [{ id: "videos", kind: "videoModels", retire: true, rows, changed: Object.keys(book.tables.videos ?? {}) }]; }
export function listConfiguredModelRoutes() {
  return { ...Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, [row.wire]])), "fixture-internal-video": ["private/internal"] };
}
export function listPricingOffers() { return []; }
export function buildSubmitRequest(ctx) {
  const row = rows[ctx.model];
  const duration = ctx.requestBody.duration;
  if (!Number.isSafeInteger(duration) || duration < 1 || duration > row.max) throw new Error("Unsupported duration");
  return { url: ctx.baseUrl + "/v1/videos", body: { model: row.wire, duration } };
}
export function extractUsage(ctx) { return { seconds: buildSubmitRequest(ctx).body.duration }; }
export function parseSubmitResponse() { return {}; }
export function buildQueryRequest() { return {}; }
export function parseTaskResult() { return {}; }
`
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}, &model.Log{}))
			cleanupTaskPluginControllerRuntime(t, key)
			router := gin.New()
			router.POST("/plugins", UploadTaskPlugin)
			router.GET("/plugins/:key/model-config", GetTaskModelConfig)
			router.POST("/plugins/:key/model-config", UpdateTaskModelConfig)
			router.GET("/plugins/:key/upstream-models/:id", FetchTaskModelCatalog)
			type reply struct {
				Success bool
				Message string
				Data    common.RawMessage
			}
			request := func(method, path string, payload any) reply {
				t.Helper()
				data, err := common.Marshal(payload)
				require.NoError(t, err)
				req := httptest.NewRequest(method, path, bytes.NewReader(data))
				req.Header.Set("Content-Type", "application/json")
				rec := httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				require.Equal(t, http.StatusOK, rec.Code)
				var response reply
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
				require.True(t, response.Success, response.Message)
				return response
			}
			request(http.MethodPost, "/plugins", gin.H{"source": source})

			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				assert.Equal(t, "/v1/models", r.URL.Path)
				_, _ = fmt.Fprint(w, `{"data":[{"id":"vendor/video-v2"}]}`)
			}))
			defer upstream.Close()
			bound := model.Channel{Name: "Custom plugin", Key: "fixture", Type: constant.ChannelTypeTaskPlugin, Models: original + "," + retired, Group: "default", Status: common.ChannelStatusEnabled,
				Setting: common.GetPointer(`{"task_plugin_key":"fixture-model-editor"}`), BaseURL: common.GetPointer(upstream.URL)}
			native := model.Channel{Name: "Legacy provider", Key: "fixture", Type: constant.ChannelTypeSiliconFlow, Models: original + "," + retired + ",unrelated-text", Group: "default", Status: common.ChannelStatusEnabled}
			unrelated := model.Channel{Name: "Other legacy models", Key: "fixture", Type: constant.ChannelTypeSiliconFlow, Models: "unrelated-text", Group: "default", Status: common.ChannelStatusEnabled}
			require.NoError(t, bound.Insert())
			require.NoError(t, native.Insert())
			require.NoError(t, unrelated.Insert())

			path := "/plugins/" + key
			var ids []string
			require.NoError(t, common.Unmarshal(request(http.MethodGet, fmt.Sprintf("%s/upstream-models/%d", path, bound.Id), nil).Data, &ids))
			require.Equal(t, []string{newModel}, ids)
			var state taskModelConfigState
			require.NoError(t, common.Unmarshal(request(http.MethodGet, path+"/model-config", nil).Data, &state))
			assert.False(t, state.Offers, "a pricing export without an offer book must not block model configuration")
			assert.NotContains(t, state.Routes, "fixture-internal-video")
			assert.Equal(t, []string{"private/original"}, state.Routes[original])
			draft := gin.H{"revision": state.Revision, "edits": []gin.H{
				{"table": "videos", "id": ids[0], "value": gin.H{"wire": ids[0], "rate": 0.84, "max": 9}},
				{"table": "videos", "id": retired, "value": gin.H{"wire": "private/retired", "rate": 1, "max": 5, "retired": true}},
			}}
			var preview taskModelConfigPreview
			require.NoError(t, common.Unmarshal(request(http.MethodPost, path+"/model-config", draft).Data, &preview))
			assert.Equal(t, []string{newModel}, preview.Added)
			assert.Equal(t, []string{retired}, preview.Removed)
			assert.Equal(t, []model.OfferChannelChange{
				{ID: bound.Id, Name: bound.Name, Add: []string{newModel}, Remove: []string{retired}},
				{ID: native.Id, Name: native.Name, Add: []string{newModel}, Remove: []string{retired}},
			}, preview.Channels)
			before, err := model.GetTaskPluginVersion(key, "")
			require.NoError(t, err)
			assert.Equal(t, "1.0.0", before.Version)
			draft["confirmation"] = preview.Confirmation
			request(http.MethodPost, path+"/model-config", draft)
			plugin, ok := jsplugin.DefaultRegistry.Get(key)
			require.True(t, ok)
			assert.Equal(t, preview.Version, plugin.Meta.Version)
			assert.NotContains(t, plugin.Meta.Models, retired)
			for _, channel := range []model.Channel{bound, native} {
				var abilities []string
				require.NoError(t, db.Model(&model.Ability{}).Where("channel_id = ? AND enabled = ?", channel.Id, true).Pluck("model", &abilities).Error)
				assert.Contains(t, abilities, newModel)
				assert.NotContains(t, abilities, retired)
				if channel.Id == native.Id {
					assert.Contains(t, abilities, "unrelated-text")
				}
			}
			var submitted struct {
				Body struct {
					Model    string
					Duration int
				}
			}
			ctx := gin.H{"model": newModel, "baseUrl": upstream.URL, "requestBody": gin.H{"duration": 8}}
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &submitted, "buildSubmitRequest", ctx))
			assert.Equal(t, newModel, submitted.Body.Model)
			assert.Equal(t, 8, submitted.Body.Duration)
			ctx["requestBody"] = gin.H{"duration": 10}
			_, err = plugin.Engine.Call(t.Context(), "buildSubmitRequest", ctx)
			require.ErrorContains(t, err, "Unsupported duration")
			expr, ok := billing_setting.ResolveTaskBillingExprForPlugin(plugin.Meta, newModel, newModel)
			require.True(t, ok)
			ctx["requestBody"] = gin.H{"duration": submitted.Body.Duration}
			var usage map[string]any
			require.NoError(t, plugin.Engine.CallInto(t.Context(), &usage, "extractUsage", ctx))
			cost, _, err := billingexpr.RunExprWithRequest(expr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: usage})
			require.NoError(t, err)
			assert.InDelta(t, 6.72, cost, 1e-9)
		})
	}
}

func TestTaskOfferCannotOverrideConfiguredModel(t *testing.T) {
	const key, id = "g7zy", "sd25-flash-720p-per-video-2.3"
	db := modelManagementDB(t, "sqlite", "")
	require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}))
	cleanupTaskPluginControllerRuntime(t, key)
	state, err := activeTaskModelConfig(t.Context(), key)
	require.NoError(t, err)
	var row map[string]any
	require.NoError(t, common.Unmarshal(state.Tables[0].Rows[id], &row))
	row["prices"] = map[string]float64{"720p": 2.4}
	value, err := common.Marshal(row)
	require.NoError(t, err)
	_, version, err := prepareTaskModelConfig(t.Context(), state, []taskModelConfigEdit{{Table: "videos", ID: id, Value: value}})
	require.NoError(t, err)
	version.Enabled = true
	require.NoError(t, model.SaveTaskPlugin(&version))
	offers, err := activeTaskOffers(t.Context(), key)
	require.NoError(t, err)
	index := slices.IndexFunc(offers.Offers, func(offer model.TaskPriceOffer) bool { return offer.Model == id })
	require.NotEqual(t, -1, index)
	offer := offers.Offers[index].TaskOfferEdit
	for _, tc := range []struct {
		name       string
		enabled    bool
		cost, sale int
	}{
		{"change cost but published price still differs", true, 191, 230},
		{"reprice but configured old model remains", true, 190, 250},
		{"disable but configured old model remains", false, 190, 230},
	} {
		t.Run(tc.name, func(t *testing.T) {
			edit := offer
			edit.Enabled, edit.CostFen, edit.SaleFen = tc.enabled, &tc.cost, &tc.sale
			_, _, _, err := prepareTaskOffers(t.Context(), key, offers, []model.TaskOfferEdit{edit})
			require.ErrorContains(t, err, "controlled by model configuration")
		})
	}
}

func TestTaskModelUpstreamCatalogDatabaseMatrix(t *testing.T) {
	const pluginKey, channelKey = "g7zy", "catalog-fixture-key"
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			cleanupTaskPluginControllerRuntime(t, pluginKey)
			source, err := plugins.Source(pluginKey)
			require.NoError(t, err)
			plugin, err := jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{Key: pluginKey})
			require.NoError(t, err)
			assert.NotContains(t, plugin.Meta.Models, "jw-happywan")

			var requests atomic.Int32
			upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				requests.Add(1)
				assert.Equal(t, "Bearer "+channelKey, r.Header.Get("Authorization"))
				assert.Equal(t, http.MethodGet, r.Method)
				switch r.URL.Path {
				case "/v1/models":
					_, _ = w.Write([]byte(`{"data":[{"id":"jw-happywan"},{"id":"g7/alias"},{"id":"jw-happywan"},{"id":""},{"id":"catalog-fixture-key"}]}`))
				case "/redirect/v1/models":
					http.Redirect(w, r, "/v1/models", http.StatusTemporaryRedirect)
				default:
					t.Errorf("unexpected catalog URL path %s", r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer upstream.Close()
			channels := []model.Channel{
				{Name: "G7", Key: channelKey, Type: constant.ChannelTypeTaskPlugin, BaseURL: common.GetPointer(upstream.URL + "/v1/"), Status: common.ChannelStatusEnabled, Setting: common.GetPointer(`{"task_plugin_key":"g7zy"}`)},
				{Name: "Unbound", Key: channelKey, Type: constant.ChannelTypeTaskPlugin, BaseURL: common.GetPointer(upstream.URL), Status: common.ChannelStatusEnabled, Setting: common.GetPointer(`{"task_plugin_key":"lecapi"}`)},
				{Name: "Disabled", Key: channelKey, Type: constant.ChannelTypeTaskPlugin, BaseURL: common.GetPointer(upstream.URL), Status: common.ChannelStatusManuallyDisabled, Setting: common.GetPointer(`{"task_plugin_key":"g7zy"}`)},
				{Name: "Gateway", Key: channelKey, Type: constant.ChannelTypeNewAPI, BaseURL: common.GetPointer(upstream.URL + "/redirect"), Status: common.ChannelStatusEnabled, Setting: common.GetPointer(`{"task_extend_plugin_keys":["g7zy"]}`)},
			}
			require.NoError(t, db.Create(&channels).Error)
			router := gin.New()
			router.GET("/:key/catalog-channels", ListTaskModelCatalogChannels)
			router.GET("/:key/upstream-models/:id", FetchTaskModelCatalog)
			type response struct {
				Success bool              `json:"success"`
				Message string            `json:"message"`
				Data    common.RawMessage `json:"data"`
			}
			get := func(path string) response {
				t.Helper()
				recorder := httptest.NewRecorder()
				router.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, path, nil))
				require.Equal(t, http.StatusOK, recorder.Code)
				assert.NotContains(t, recorder.Body.String(), channelKey)
				var body response
				require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &body))
				return body
			}
			listed := get("/g7zy/catalog-channels")
			require.True(t, listed.Success, listed.Message)
			var refs []model.TaskPluginChannelRef
			require.NoError(t, common.Unmarshal(listed.Data, &refs))
			assert.Equal(t, []model.TaskPluginChannelRef{{Id: channels[0].Id, Name: "G7", Type: channels[0].Type}, {Id: channels[3].Id, Name: "Gateway", Type: channels[3].Type}}, refs)

			for _, channel := range channels[1:3] {
				rejected := get(fmt.Sprintf("/g7zy/upstream-models/%d", channel.Id))
				assert.False(t, rejected.Success)
			}
			assert.Zero(t, requests.Load())
			catalog := get(fmt.Sprintf("/g7zy/upstream-models/%d", channels[0].Id))
			require.True(t, catalog.Success, catalog.Message)
			var ids []string
			require.NoError(t, common.Unmarshal(catalog.Data, &ids))
			assert.Equal(t, []string{"g7/alias", "jw-happywan"}, ids)

			redirected := get(fmt.Sprintf("/g7zy/upstream-models/%d", channels[3].Id))
			assert.False(t, redirected.Success)
			assert.EqualValues(t, 2, requests.Load(), "catalog requests must stop at redirects")
		})
	}
}

func TestLecAPISyncPricing(t *testing.T) {
	setupTaskPluginControllerTest(t)
	state, err := activeTaskModelConfig(t.Context(), "lecapi")
	require.NoError(t, err)
	const second, token, image = "lec-x-qn-2-5", "lec-y-QN-2-5", "lec-s9-image-2"
	const incomplete, disabled, invalid = "lec-no-price", "lec-disabled", "lec-invalid-bounds"
	const minimax = "lec-ms-minimax-h3"
	ids := []string{second, token, image, incomplete, disabled, invalid, minimax}
	for _, binding := range state.Routes {
		ids = append(ids, binding[0])
	}
	var media, prices []gin.H
	for _, wire := range []string{second, token, image, incomplete, disabled, invalid, minimax} {
		kind, endpoint := "video", "/v1/videos"
		cap := gin.H{"billing_unit": "second", "resolution": "720p"}
		params := []gin.H{{"name": "duration", "type": "integer", "min": 4, "max": 15, "default": 5}}
		quote := gin.H{"model_name": wire, "model_price": 0.12}
		switch wire {
		case token:
			cap["billing_unit"] = "million_tokens"
			cap["tokens_per_second"] = gin.H{"720p": 25000}
			cap["token_prices_per_million"] = gin.H{"720p": gin.H{"with_video": 11.55, "without_video": 15.75}}
		case second:
			quote["price_tiers"] = []gin.H{{"tier_type": "resolution", "resolution": "720p", "model_price": 0.22}}
			quote["description"] = "带参考视频时秒价翻倍"
		case image:
			kind, endpoint = "image", "/v1/images/generations"
			cap = gin.H{"billing_unit": "request"}
			params = []gin.H{{"name": "n", "type": "integer", "min": 1, "max": 10, "default": 1}}
		case minimax:
			cap["resolution"] = nil
			cap["resolution_prices"] = gin.H{"480p": 0.046, "768P": 0.055, "2K": 0.072}
			params[0]["max"] = 30
			params = append(params, gin.H{"name": "resolution", "type": "enum", "values": []string{"480p", "768P", "2K"}, "default": "768P"}, gin.H{"name": "reference_video_seconds", "type": "integer"})
			quote["model_price"] = 0.055
			quote["price_tiers"] = []gin.H{{"resolution": "480p", "model_price": 0.046}, {"resolution": "768P", "model_price": 0.055}, {"resolution": "2K", "model_price": 0.072}}
			quote["description"] = "480p 4–15 秒 0.046 元/秒，16–30 秒 0.062 元/秒，768P 分别 0.055 与 0.08 元/秒，2K 4–15 秒 0.072 元/秒，前 5 张图免费，超出部分 4–15 秒 0.05 元/张、16–30 秒 0.10 元/张，音频免费，参考视频与同档输出同价按秒收费"
		case invalid:
			params[0]["default"] = 999
		case incomplete:
			quote["model_price"] = 0
			cap["resolution_prices"] = gin.H{"720p": 0.27}
		case disabled:
			quote["call_disabled"] = true
		}
		prices = append(prices, quote)
		media = append(media, gin.H{"id": wire, "kind": kind, "status": "supported", "availability": gin.H{"routable": true}, "operations": []gin.H{{"endpoint": endpoint, "parameters": params, "fixed_capabilities": cap}}})
	}
	var plan struct {
		Rows    map[string]common.RawMessage
		Skipped []string
	}
	require.NoError(t, state.Loaded.Engine.CallInto(t.Context(), &plan, "planLecAPISync", media, prices, ids))
	require.Contains(t, plan.Skipped, incomplete)
	require.NotContains(t, plan.Rows, incomplete)
	require.Contains(t, plan.Skipped, invalid)
	require.NotContains(t, plan.Rows, invalid)
	require.NotContains(t, plan.Rows, disabled)
	var edits []taskModelConfigEdit
	for _, wire := range []string{second, token, image, minimax} {
		require.Contains(t, plan.Rows, wire)
		edits = append(edits, taskModelConfigEdit{Table: "models", ID: wire, Value: plan.Rows[wire]})
	}
	preview, _, err := prepareTaskModelConfig(t.Context(), state, edits)
	require.NoError(t, err)
	for _, tc := range []struct {
		id, input string
		amount    float64
	}{
		{"x-seedance-2-5", "none", 1.15}, {"x-seedance-2-5", "video", 2.25},
		{"y-seedance-2-5", "none", 16.75}, {"y-seedance-2-5", "video", 12.55},
		{"s9-image-2", "none", 0.13},
	} {
		defaults, ok := preview.State.Meta.DefaultsForModel(tc.id)
		require.True(t, ok, tc.id)
		facts := map[string]any{"resolution": "720p", "video_input": tc.input, "seconds": 5, "tokens": 1000000, "image_count": 3, "requests": 1}
		amount, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
		require.NoError(t, err)
		assert.InDelta(t, tc.amount, amount, 1e-9, tc.id)
	}
	defaults, ok := preview.State.Meta.DefaultsForModel("ms-minimax-h3")
	require.True(t, ok)
	facts := map[string]any{"resolution": "768P", "duration_tier": "long", "seconds": 20, "reference_seconds": 3, "extra_images": 2}
	amount, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: facts})
	require.NoError(t, err)
	assert.InDelta(t, 23*0.09+2*0.20, amount, 1e-9)
	prices[len(prices)-1]["description"] = ""
	plan.Rows = nil
	require.NoError(t, state.Loaded.Engine.CallInto(t.Context(), &plan, "planLecAPISync", media, prices, ids))
	assert.Contains(t, plan.Skipped, minimax)
	assert.NotContains(t, plan.Rows, minimax)
}

func TestLecAPIAudioSyncPreservesConditionalRates(t *testing.T) {
	setupTaskPluginControllerTest(t)
	state, err := activeTaskModelConfig(t.Context(), "lecapi")
	require.NoError(t, err)
	const gt, mw, mf = "lec-gt-seed-audio-1-5", "lec-mw-seed-audio-1-5", "lec-mf-seed-audio-1-5"
	ids := []string{gt, mw, mf}
	prompt := gin.H{"name": "prompt", "type": "string", "required": true}
	audios := gin.H{"name": "audios", "type": "array", "constraints": gin.H{"max_items": 5}}
	videos := gin.H{"name": "videos", "type": "array", "constraints": gin.H{"max_items": 1}}
	images := gin.H{"name": "images", "type": "array", "constraints": gin.H{"max_items": 1}}
	modes := []string{"music", "voice_translation", "sound_fx", "voice_text", "voice_video"}
	var media, prices []gin.H
	for _, wire := range ids {
		params := []gin.H{prompt, audios, videos}
		cap := gin.H{"billing_unit": "request"}
		quote := gin.H{"model_name": wire}
		switch wire {
		case gt:
			params = append(params, images, gin.H{"name": "voice_id", "type": "string"}, gin.H{"name": "scenario", "type": "enum", "values": []string{"text-reading", "omni-dubbing"}})
			cap["billing_unit"] = "second"
			quote["model_price"] = 0.02
			quote["price_tiers"] = []gin.H{
				{"tier_type": "quality", "quality": "standard", "model_price": 0.02},
				{"tier_type": "quality", "quality": "video_reference", "model_price": 0.08},
			}
		case mw:
			params = append(params, images, gin.H{"name": "duration", "type": "integer", "min": 4, "max": 360})
			quote["model_price"] = 2.0
			quote["extra_billing"] = gin.H{"kind": "reference_video_surcharge", "rounding": "measured", "prices_by_resolution": gin.H{"default": 0.07}}
		case mf:
			params = append(params, gin.H{"name": "duration", "type": "integer", "min": 0, "max": 180},
				gin.H{"name": "target_language", "type": "enum", "values": []string{"en", "zh"}},
				gin.H{"name": "mode", "type": "enum", "default": "music", "values": modes})
			quote["model_price"] = 0.4
			var tiers []gin.H
			for _, mode := range modes {
				rate := 0.7
				if mode == "voice_translation" || mode == "voice_text" {
					rate = 0.4
				}
				tiers = append(tiers, gin.H{"tier_type": "quality", "quality": mode, "model_price": rate})
			}
			quote["price_tiers"] = tiers
		}
		media = append(media, gin.H{"id": wire, "kind": "audio", "status": "supported", "availability": gin.H{"routable": true},
			"operations": []gin.H{{"endpoint": "/v1/audios", "parameters": params, "fixed_capabilities": cap}}})
		prices = append(prices, quote)
	}
	var plan struct {
		Rows    map[string]common.RawMessage
		Skipped []string
	}
	require.NoError(t, state.Loaded.Engine.CallInto(t.Context(), &plan, "planLecAPISync", media, prices, ids))
	var edits []taskModelConfigEdit
	for _, wire := range ids {
		require.Contains(t, plan.Rows, wire)
		edits = append(edits, taskModelConfigEdit{Table: "models", ID: wire, Value: plan.Rows[wire]})
	}
	preview, _, err := prepareTaskModelConfig(t.Context(), state, edits)
	require.NoError(t, err)
	for _, tc := range []struct {
		id    string
		facts map[string]any
		cost  float64
	}{
		{gt, gin.H{"video_input": "video", "seconds": 2}, 0.18},
		{gt, gin.H{"video_input": "none", "seconds": 2}, 0.06},
		{mw, gin.H{"requests": 1, "reference_seconds": 3.5}, 2.38},
		{mf, gin.H{"requests": 1, "mode": "voice_translation"}, 0.5},
		{mf, gin.H{"requests": 1, "mode": "music"}, 0.8},
	} {
		defaults := preview.State.Meta.ModelDefaults[strings.TrimPrefix(tc.id, "lec-")]
		amount, _, err := billingexpr.RunExprWithRequest(defaults.BillingExpr, billingexpr.TokenParams{}, billingexpr.RequestInput{Usage: tc.facts})
		require.NoError(t, err)
		assert.InDelta(t, tc.cost, amount, 1e-9, tc.id)
	}
	prices[0]["price_tiers"] = prices[0]["price_tiers"].([]gin.H)[:1]
	prices[1]["extra_billing"].(gin.H)["rounding"] = "unknown"
	prices[2]["price_tiers"] = prices[2]["price_tiers"].([]gin.H)[:4]
	plan.Rows = nil
	require.NoError(t, preview.State.Loaded.Engine.CallInto(t.Context(), &plan, "planLecAPISync", media, prices, ids))
	for _, wire := range ids {
		assert.Contains(t, plan.Skipped, wire)
		assert.NotContains(t, plan.Rows, wire)
	}
}

func TestLecAPIAudioTaskUsesAudioQueryOnly(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Platform, task.Action = "lecapi", "audio_generation"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{RequestPath: "/v1/audios"}
	task.SetData(gin.H{"object": "audio", "model": "lec-tt-suno-music", "url": "https://provider.invalid/private.m4a"})
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/videos/"+task.TaskID, nil)
	failure := relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)
	require.NotNil(t, failure)
	assert.Equal(t, "task_not_exist", failure.Code)
	assert.NotContains(t, recorder.Body.String(), "private.m4a")
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/videos/"+task.TaskID+"/content", nil)
	VideoProxy(c)
	assert.Equal(t, http.StatusNotFound, recorder.Code)

	snapshot, path, err := buildDashboardTaskQueryResponse(c, task)
	require.NoError(t, err)
	require.NotNil(t, snapshot)
	assert.Equal(t, "/v1/audios/"+task.TaskID, path)
	assert.Contains(t, string(snapshot.Body), "audio-2")
	assert.NotContains(t, string(snapshot.Body), "private.m4a")
}

func TestLecAPIMonitorRejectsRemoteHTTP(t *testing.T) {
	channel := &model.Channel{BaseURL: common.GetPointer("http://example.com")}
	_, err := newLecAPIClient(channel)
	require.Error(t, err)
}

func TestLecAPIMonitorDatabaseMatrix(t *testing.T) {
	for _, dialect := range []struct{ kind, env string }{{"sqlite", ""}, {"mysql", "TEST_MYSQL_DSN"}, {"postgres", "TEST_POSTGRES_DSN"}} {
		t.Run(dialect.kind, func(t *testing.T) {
			if dialect.env != "" && os.Getenv(dialect.env) == "" {
				t.Skip("set " + dialect.env + " to run this database")
			}
			db := modelManagementDB(t, dialect.kind, os.Getenv(dialect.env))
			require.NoError(t, db.AutoMigrate(&model.TaskPlugin{}, &model.Log{}, &model.PerfMetric{}))
			cleanupTaskPluginControllerRuntime(t, "lecapi")
			initial, err := activeTaskModelConfig(t.Context(), "lecapi")
			require.NoError(t, err)
			const wire = "lec-example-qn-2-5"
			const public = "example-seedance-2-5"
			const audioWire = "lec-example-speech"
			const audio = "example-speech"
			const existing = "lec-mg-qn-2-5"
			previousPrices, err := common.Marshal(billing_setting.GetPluginBillingExprCopy())
			require.NoError(t, err)
			t.Cleanup(func() {
				require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billing_setting.PluginBillingExprOption: string(previousPrices)}))
			})
			const customPrice = `tier("manual", u("requests") * 7.5)`
			override, err := common.Marshal(map[string]string{"lecapi::mg-seedance-2-5": customPrice})
			require.NoError(t, err)
			require.NoError(t, config.GlobalConfig.LoadFromDB(map[string]string{billing_setting.PluginBillingExprOption: string(override)}))
			var phase, upstreamReads, metricReads, metricPhase atomic.Int32
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				upstreamReads.Add(1)
				assert.Equal(t, "Bearer test-catalog-key", r.Header.Get("Authorization"))
				if r.URL.Path == "/api/perf-metrics/public" {
					metricReads.Add(1)
					if metricPhase.Load() == 2 {
						http.Error(w, "unavailable", http.StatusBadGateway)
						return
					}
					rates, durations := make([]any, 24), make([]any, 24)
					statuses := make([]string, 24)
					rates[20], durations[20], statuses[20] = 0, 0, "unknown"
					rates[21], durations[21], statuses[21] = 90, 6000, "healthy"
					rates[23], durations[23], statuses[23] = 40, 9000, "unhealthy"
					rows := []gin.H{
						{"model_name": wire, "success_rate_available": true, "success_rate": 80 - 10*metricPhase.Load(), "avg_latency_ms": 7000, "recent_rates": rates, "recent_latencies_ms": durations, "recent_statuses": statuses},
						{"model_name": "lec-not-on-this-site", "success_rate": 100},
						{"model_name": "malformed", "success_rate": "invalid"},
					}
					if metricPhase.Load() == 0 {
						rows = append(rows, gin.H{"model_name": existing, "success_rate": 0, "success_rate_available": true, "avg_latency_ms": 8000})
					} else {
						rows = append(rows, gin.H{"model_name": existing, "success_rate": 0, "success_rate_available": false, "recent_rates": make([]any, 24)})
					}
					data, err := common.Marshal(gin.H{"success": true, "data": gin.H{"models": rows}})
					assert.NoError(t, err)
					_, _ = w.Write(data)
					return
				}
				step := phase.Load()
				if step == 3 {
					http.Error(w, "test-catalog-key", http.StatusUnauthorized)
					return
				}
				if step == 4 {
					_, _ = w.Write([]byte(`{"success":true,"preview":true,"data":[{"id":"invalid"}]}`))
					return
				}
				var rows []gin.H
				if step != 2 {
					switch r.URL.Path {
					case "/v1/models":
						rows = append(rows, gin.H{"id": audioWire})
					case "/api/media-models/catalog":
						rows = append(rows, gin.H{
							"id": audioWire, "kind": "audio", "display_name": "Example Speech", "status": "supported",
							"availability": gin.H{"routable": true},
							"operations": []gin.H{{
								"name": "audio_generation", "endpoint": "/v1/audios", "execution_mode": "async_task",
								"parameters":         []gin.H{{"name": "text", "type": "string", "required": true}},
								"fixed_capabilities": gin.H{"billing_unit": "second"},
							}},
						})
					case "/api/pricing":
						rows = append(rows, gin.H{"model_name": audioWire, "model_price": 0.03 + float64(step)/100})
					}
				}
				for _, id := range []string{existing, wire} {
					if id == wire && step == 2 {
						continue
					}
					switch r.URL.Path {
					case "/v1/models":
						rows = append(rows, gin.H{"id": id})
					case "/api/media-models/catalog":
						rows = append(rows, gin.H{"id": id, "kind": "video", "display_name": "QN 2.5", "availability": gin.H{"routable": true}, "status": "supported", "operations": []gin.H{{"endpoint": "/v1/videos", "execution_mode": "async_task", "parameters": []gin.H{{"name": "prompt", "type": "string", "required": true}, {"name": "duration", "type": "integer", "min": 5, "max": 20, "default": 5}}, "fixed_capabilities": gin.H{"billing_unit": "request", "resolution": "720p"}}}})
					case "/api/pricing":
						rows = append(rows, gin.H{"model_name": id, "model_price": 4.5 + float64(step)})
					default:
						t.Errorf("invalid path %q", r.URL.Path)
					}
				}
				if r.URL.Path == "/v1/models" {
					for _, members := range initial.Routes {
						if members[0] != existing {
							rows = append(rows, gin.H{"id": members[0]})
						}
					}
				}
				data, err := common.Marshal(gin.H{"success": true, "data": rows})
				assert.NoError(t, err)
				_, _ = w.Write(data)
			}))
			defer server.Close()
			ch := model.Channel{Name: "LecAPI", Key: "test-catalog-key", Type: constant.ChannelTypeTaskPlugin, BaseURL: common.GetPointer(server.URL), Models: "sd25-720p-per-video-4", Group: "default", Status: common.ChannelStatusEnabled, Setting: common.GetPointer(`{"task_plugin_key":"lecapi"}`)}
			require.NoError(t, ch.Insert())
			other := model.Channel{Name: "Independent", Type: constant.ChannelTypeTaskPlugin, Key: "test-other", Models: "sd25-720p-per-video-4," + public, Group: "default", Status: common.ChannelStatusEnabled, Setting: ch.Setting, ModelMapping: common.GetPointer(`{"example-seedance-2-5":"lec-example-qn-2-5"}`)}
			require.NoError(t, other.Insert())
			var reply struct {
				Success bool
				Message string
				Data    lecAPIMonitor
			}
			var snapshot struct {
				Success bool
				Data    struct {
					Monitor    lecAPIMonitor
					Interval   int64
					ServerTime int64 `json:"server_time"`
				}
			}
			modelManagementRequest(t, GetLecAPIMonitor, "GET", "/monitor", nil, &snapshot)
			require.True(t, snapshot.Success)
			assert.Equal(t, int64(300), snapshot.Data.Interval)
			assert.Zero(t, snapshot.Data.Monitor.NextCheck)
			for _, interval := range []any{nil, -1, 0, 29, 30.5, 604801} {
				modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "interval", "interval": interval}, &reply)
				require.False(t, reply.Success, "invalid interval %v", interval)
			}
			// An installation with an old option must not keep postponing its first check.
			require.NoError(t, db.Create(&model.Option{Key: lecAPIMonitorOption, Value: `{"enabled":true,"checked_at":1000}`}).Error)
			legacy, err := readLecAPIMonitor()
			require.NoError(t, err)
			assert.Equal(t, int64(1300), legacy.NextCheck)
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "disable"}, &reply)
			require.True(t, reply.Success, reply.Message)
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "interval", "interval": 604800}, &reply)
			require.True(t, reply.Success, reply.Message)
			assert.False(t, reply.Data.Enabled)
			assert.Zero(t, reply.Data.NextCheck)
			assert.Zero(t, upstreamReads.Load())
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "enable", "channel_id": ch.Id}, &reply)
			require.True(t, reply.Success, reply.Message)
			require.Empty(t, reply.Data.Problem)
			state, err := readLecAPIMonitor()
			require.NoError(t, err)
			require.True(t, state.Enabled)
			assert.Contains(t, state.Added, public)
			assert.Contains(t, state.Added, audio)
			loaded, ok := jsplugin.DefaultRegistry.Get("lecapi")
			require.True(t, ok)
			assert.Contains(t, loaded.Meta.ModelDefaults[audio].BillingExpr, "0.04")
			assert.NotContains(t, loaded.Meta.Models, "tt-suno-music", "no account quote for the bundled Suno model")
			binding, ok := jsplugin.DefaultRegistry.Generation().LookupDeclaredRoute("POST", "/v1/audios")
			require.True(t, ok)
			assert.Contains(t, binding.Route.Models, audio)
			var speech struct {
				URL  string
				Body map[string]any
			}
			require.NoError(t, loaded.Engine.CallInto(t.Context(), &speech, "buildSubmitRequest", gin.H{"model": audio, "baseUrl": server.URL, "requestBody": gin.H{"text": "Hello"}}))
			assert.Equal(t, server.URL+"/v1/audios", speech.URL)
			assert.Equal(t, map[string]any{"model": audioWire, "text": "Hello"}, speech.Body)
			assert.Equal(t, "Seedance 2.5（EXAMPLE）", loaded.Meta.ModelDefaults[public].DisplayName)
			assert.Contains(t, loaded.Meta.ModelDefaults[public].BillingExpr, "4.6")
			var request struct{ Body map[string]any }
			require.NoError(t, loaded.Engine.CallInto(t.Context(), &request, "buildSubmitRequest", gin.H{"model": public, "baseUrl": server.URL, "requestBody": gin.H{"prompt": "sea"}}))
			assert.Equal(t, wire, request.Body["model"])
			assert.NotContains(t, request.Body, "resolution")
			updated, err := model.GetChannelById(ch.Id, false)
			require.NoError(t, err)
			assert.Contains(t, updated.GetModels(), public)
			assert.Contains(t, updated.GetModels(), audio)
			var catalog struct {
				Data struct {
					Models []lecAPICatalogRow
				}
			}
			modelManagementRequest(t, GetLecAPIMonitor, "GET", "/monitor", nil, &catalog)
			require.True(t, slices.ContainsFunc(catalog.Data.Models, func(row lecAPICatalogRow) bool {
				return row.ID == audio && row.Upstream == audioWire && row.Kind == "audio" && row.Name == "Example Speech"
			}))
			model.GetPricing()
			assert.Equal(t, []constant.EndpointType{constant.EndpointTypeAudioGeneration}, model.GetModelSupportEndpointTypes(audio))
			assert.NotContains(t, model.GetModelSupportEndpointTypes(public), constant.EndpointTypeAudioGeneration)
			assert.NotContains(t, updated.GetModels(), "sd25-720p-per-video-4")
			before := loaded.Meta.Version
			assert.Equal(t, int64(604800), state.Interval)
			assert.GreaterOrEqual(t, state.NextCheck, state.Checked+604800)
			require.Equal(t, int32(1), metricReads.Load())
			require.False(t, state.MetricsFailed)
			assert.Equal(t, 2, state.MetricsModels)
			assert.NotZero(t, state.MetricsAt)
			// Other models may already have process-local traffic. Only check this channel's IDs.
			const mg = "mg-seedance-2-5"
			gallery := func() map[string]catalogMetric {
				t.Helper()
				var response struct {
					Success bool
					Data    struct{ Models []catalogMetric }
				}
				result := modelManagementRequest(t, GetPerfMetricsSummary, "GET", "/api/perf-metrics/summary?hours=24&view=catalog", nil, &response)
				require.True(t, response.Success, result.Body.String())
				assert.NotContains(t, result.Body.String(), "request_count")
				assert.NotContains(t, result.Body.String(), wire)
				assert.NotContains(t, result.Body.String(), "not-on-this-site")
				cards := make(map[string]catalogMetric)
				for _, card := range response.Data.Models {
					require.NotContains(t, cards, card.ModelName)
					cards[card.ModelName] = card
				}
				return cards
			}
			cards := gallery()
			first := cards[public]
			assert.Equal(t, common.GetPointer(80.0), first.Rate)
			assert.Equal(t, int64(7000), first.Latency)
			require.Len(t, first.Series, 2)
			assert.Equal(t, "unhealthy", first.Series[1].Status)
			assert.Equal(t, common.GetPointer(0.0), cards[mg].Rate)
			// A manual refresh of just the metrics must retain missing models and not create a version.
			metricPhase.Store(1)
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "sync", "channel_id": ch.Id}, &reply)
			require.True(t, reply.Success, reply.Message)
			require.Equal(t, 1, reply.Data.MetricsModels)
			cards = gallery()
			assert.Contains(t, cards, mg)
			assert.Equal(t, common.GetPointer(70.0), cards[public].Rate)
			// Upstream outage during a scheduled check: keep the last good per-model snapshot.
			metricPhase.Store(2)
			state, err = readLecAPIMonitor()
			require.NoError(t, err)
			state.NextCheck = 1
			require.NoError(t, state.save())
			pollLecAPIMonitor()
			state, err = readLecAPIMonitor()
			require.NoError(t, err)
			require.Empty(t, state.Problem)
			assert.True(t, state.MetricsFailed)
			assert.Equal(t, int32(3), metricReads.Load())
			require.NoError(t, model.UpsertPerfMetric(&model.PerfMetric{ModelName: public, Group: "default", BucketTs: first.Series[1].Ts, RequestCount: 4, SuccessCount: 3, TotalLatencyMs: 8000}))
			cards = gallery()
			assert.Contains(t, cards, mg)
			mixed := cards[public]
			assert.Equal(t, common.GetPointer(82.5), mixed.Rate)
			assert.Equal(t, int64(4000), mixed.Latency)
			require.Len(t, mixed.Series, 2)
			assert.Equal(t, common.GetPointer(75.0), mixed.Series[1].Rate)
			assert.Empty(t, mixed.Series[1].Status)
			var operations struct{ Data perfmetrics.SummaryAllResult }
			modelManagementRequest(t, GetPerfMetricsSummary, "GET", "/api/perf-metrics/summary?hours=24", nil, &operations)
			idx := slices.IndexFunc(operations.Data.Models, func(m perfmetrics.ModelSummary) bool { return m.ModelName == public })
			require.NotEqual(t, -1, idx)
			assert.False(t, slices.ContainsFunc(operations.Data.Models, func(m perfmetrics.ModelSummary) bool { return m.ModelName == mg }))
			assert.Equal(t, int64(4), operations.Data.Models[idx].RequestCount)
			assert.Equal(t, 75.0, operations.Data.Models[idx].SuccessRate)
			assert.Equal(t, int64(2000), operations.Data.Models[idx].AvgLatencyMs)
			// Do not reuse a snapshot when the real source has changed or is offline.
			require.NoError(t, db.Model(&ch).Update("model_mapping", `{"example-seedance-2-5":"lec-mg-qn-2-5"}`).Error)
			cards = gallery()
			assert.Contains(t, cards, mg)
			assert.Equal(t, common.GetPointer(75.0), cards[public].Rate)
			assert.False(t, cards[public].Supplemented)
			require.NoError(t, db.Model(&ch).Updates(map[string]any{"status": common.ChannelStatusManuallyDisabled, "model_mapping": nil}).Error)
			cards = gallery()
			assert.NotContains(t, cards, mg)
			assert.Equal(t, int64(2000), cards[public].Latency)
			require.NoError(t, db.Model(&ch).Update("status", common.ChannelStatusEnabled).Error)
			assert.Equal(t, int32(3), metricReads.Load(), "card requests must not poll LecAPI")
			metricPhase.Store(0)
			reads := upstreamReads.Load()
			// Saving an interval starts a new countdown without contacting the provider,
			// discarding history, changing the channel or publishing a configuration.
			start := time.Now().Unix()
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "interval", "interval": 30}, &reply)
			require.True(t, reply.Success, reply.Message)
			modelManagementRequest(t, GetLecAPIMonitor, "GET", "/monitor", nil, &snapshot)
			require.True(t, snapshot.Success)
			assert.Equal(t, int64(30), snapshot.Data.Interval)
			assert.GreaterOrEqual(t, snapshot.Data.Monitor.NextCheck, start+30)
			assert.LessOrEqual(t, snapshot.Data.Monitor.NextCheck, snapshot.Data.ServerTime+30)
			assert.Equal(t, ch.Id, snapshot.Data.Monitor.ChannelID)
			assert.Equal(t, state.Checked, snapshot.Data.Monitor.Checked)
			assert.Equal(t, state.Added, snapshot.Data.Monitor.Added)
			pollLecAPIMonitor()
			assert.Equal(t, reads, upstreamReads.Load())
			active, err := model.GetTaskPluginVersion("lecapi", "")
			require.NoError(t, err)
			assert.Equal(t, before, active.Version)
			// Simulate restart after a missed deadline, then an upstream failure.
			state, err = readLecAPIMonitor()
			require.NoError(t, err)
			state.NextCheck = 1
			require.NoError(t, state.save())
			phase.Store(3)
			pollLecAPIMonitor()
			state, err = readLecAPIMonitor()
			require.NoError(t, err)
			assert.Equal(t, "credentials", state.Problem)
			assert.GreaterOrEqual(t, state.NextCheck, state.Checked+30)
			pollLecAPIMonitor()
			assert.Equal(t, reads+1, upstreamReads.Load())
			for _, step := range []int32{0, 3, 4, 1, 2} {
				phase.Store(step)
				state.check(t.Context())
				loaded, ok = jsplugin.DefaultRegistry.Get("lecapi")
				require.True(t, ok)
				switch step {
				case 0:
					require.Empty(t, state.Problem)
					assert.Equal(t, before, loaded.Meta.Version)
				case 3, 4:
					require.NotEmpty(t, state.Problem)
					assert.Equal(t, before, loaded.Meta.Version)
				case 1:
					require.Empty(t, state.Problem)
					assert.Contains(t, state.Updated, public)
					assert.Contains(t, state.Updated, audio)
					assert.Contains(t, loaded.Meta.ModelDefaults[audio].BillingExpr, "0.05")
					assert.Contains(t, loaded.Meta.ModelDefaults[public].BillingExpr, "5.6")
				case 2:
					require.Empty(t, state.Problem)
					assert.Contains(t, state.Removed, public)
					assert.Contains(t, state.Removed, audio)
					assert.NotContains(t, loaded.Meta.Models, audio)
					assert.NotContains(t, state.metrics, public)
					assert.NotContains(t, loaded.Meta.Models, public)
					updated, err = model.GetChannelById(ch.Id, false)
					require.NoError(t, err)
					assert.NotContains(t, updated.GetModels(), public)
					assert.NotContains(t, updated.GetModels(), audio)
				}
			}
			unchanged, err := model.GetChannelById(other.Id, false)
			require.NoError(t, err)
			assert.Equal(t, other.Models, unchanged.Models)
			require.NoError(t, model.DB.Model(&ch).Update("models", updated.Models+",st-gpt-image-2,lec-mg-qn-2-5").Error)
			state.check(t.Context())
			require.Empty(t, state.Problem)
			updated, err = model.GetChannelById(ch.Id, false)
			require.NoError(t, err)
			assert.NotContains(t, updated.GetModels(), "st-gpt-image-2")
			assert.NotContains(t, updated.GetModels(), existing)
			assert.Contains(t, updated.GetModels(), "mg-seedance-2-5")
			result := modelManagementRequest(t, GetLecAPIMonitor, "GET", "/monitor", nil, nil)
			assert.NotContains(t, result.Body.String(), ch.Key)
			assert.NotContains(t, result.Body.String(), "metrics_snapshot")
			assert.Contains(t, result.Body.String(), "mg-seedance-2-5")
			assert.Contains(t, result.Body.String(), `"override":true`)
			actual, ok := billing_setting.ResolveTaskBillingExprForPlugin(loaded.Meta, "mg-seedance-2-5", "mg-seedance-2-5")
			require.True(t, ok)
			assert.Equal(t, customPrice, actual)
			// A pre-existing mapping must not silently send a newly added ID to a different provider.
			require.NoError(t, db.Model(&ch).Update("model_mapping", `{"example-seedance-2-5":"lec-mg-qn-2-5"}`).Error)
			phase.Store(0)
			state.check(t.Context())
			assert.Equal(t, "publish", state.Problem)
			unchanged, err = model.GetChannelById(ch.Id, false)
			require.NoError(t, err)
			assert.Equal(t, updated.Models, unchanged.Models)
			jsplugin.DefaultRegistry.Unregister("lecapi")
			modelManagementRequest(t, GetLecAPIMonitor, "GET", "/monitor", nil, &snapshot)
			require.True(t, snapshot.Success)
			assert.True(t, snapshot.Data.Monitor.Enabled)
			modelManagementRequest(t, UpdateLecAPIMonitor, "POST", "/monitor", gin.H{"action": "disable"}, &reply)
			require.True(t, reply.Success)
			// Simulate an in-flight check on another node completing after disable.
			require.Error(t, state.save())
			state, err = readLecAPIMonitor()
			require.NoError(t, err)
			assert.False(t, state.Enabled)
			assert.Zero(t, state.NextCheck)
			assert.Equal(t, int64(30), state.Interval)
		})
	}
}

func TestCatalogHourlyFusion(t *testing.T) {
	const hour = int64(3600 * 101)
	local := perfmetrics.ModelSummary{ModelName: "example", RequestCount: 10, SuccessRate: 90, AvgLatencyMs: 1200, RecentSuccessSeries: []perfmetrics.SuccessRatePoint{
		{Ts: hour - 3600, SuccessRate: 0, AvgLatencyMs: 3000}, {Ts: hour, SuccessRate: 100, AvgLatencyMs: 1000},
	}}
	remote := lecAPIMetric{Rate: common.GetPointer(99.1), Latency: 2000, Rates: make([]*float64, 24), Latencies: make([]int64, 24)}
	remote.Rates[0], remote.Rates[23] = common.GetPointer(0.0), common.GetPointer(98.0)
	remote.Latencies[0], remote.Latencies[23] = 8000, 6000
	require.True(t, remote.normalize(hour-3600))
	// A stale hour falls out of the window; the other overlaps a real local failure.
	card := mergeCatalogMetric(hour-23*3600, local, remote)
	assert.Equal(t, common.GetPointer(90.0), card.Rate)
	assert.Equal(t, int64(1200), card.Latency)
	assert.False(t, card.Supplemented)
	require.Len(t, card.Series, 2)
	assert.Equal(t, common.GetPointer(0.0), card.Series[0].Rate)
	shifted := mergeCatalogMetric(hour-23*3600, perfmetrics.ModelSummary{}, remote)
	require.Len(t, shifted.Series, 1)
	assert.Equal(t, hour-3600, shifted.Series[0].Ts)
	assert.Equal(t, common.GetPointer(98.0), shifted.Rate)
	assert.Equal(t, int64(6000), shifted.Latency)
	for _, input := range []lecAPIMetric{
		{Rate: common.GetPointer(110.0)},
		{Rates: []*float64{common.GetPointer(0.0)}},
		{Latency: -1},
		{Rate: common.GetPointer(0.0), Available: common.GetPointer(false)},
		{Rates: make([]*float64, 24), Latencies: make([]int64, 24), Statuses: make([]string, 24)},
	} {
		assert.False(t, input.normalize(hour))
	}
}
