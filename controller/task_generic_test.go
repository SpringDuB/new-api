package controller

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/relay"
	relaychannel "github.com/QuantumNous/new-api/relay/channel"
	taskjsplugin "github.com/QuantumNous/new-api/relay/channel/task/jsplugin"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/setting/system_setting"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const testArtifactPNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII="

func configureImageDeliveryTestOSS(t *testing.T) string {
	t.Helper()
	return configureMediaDeliveryTestOSS(t, "image/png")
}

func configureMediaDeliveryTestOSS(t *testing.T, contentType string) string {
	t.Helper()
	var objects sync.Map
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodHead:
			if content, ok := objects.Load(r.URL.Path); ok {
				w.Header().Set("Content-Length", fmt.Sprint(len(content.([]byte))))
				w.Header().Set("Content-Type", contentType)
			} else {
				w.WriteHeader(http.StatusNotFound)
			}
		case http.MethodPut:
			content, err := io.ReadAll(r.Body)
			assert.NoError(t, err)
			assert.Equal(t, contentType, r.Header.Get("Content-Type"))
			assert.Equal(t, "private", r.Header.Get("x-oss-object-acl"))
			objects.Store(r.URL.Path, content)
		default:
			t.Errorf("unexpected OSS method %s", r.Method)
		}
	}))
	t.Cleanup(server.Close)
	transport := http.DefaultTransport
	http.DefaultTransport = server.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = transport })
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "oss")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ENDPOINT", server.URL)
	t.Setenv("TASK_ARTIFACT_STORE_OSS_BUCKET", "media-delivery")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_REGION", "cn-hangzhou")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ACCESS_KEY", "test-access")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_SECRET_KEY", "test-secret")
	return server.URL
}

func TestImageDeliveryDoesNotForwardUpstreamStream(t *testing.T) {
	ossURL := configureImageDeliveryTestOSS(t)
	for _, tc := range []struct{ inlineBase64, invalid bool }{{false, false}, {true, false}, {true, true}} {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		writer := &imageDeliveryWriter{ResponseWriter: c.Writer, header: make(http.Header), status: http.StatusOK, size: -1}
		writer.capture.ResponseWriter = writer
		writer.Header().Set("Content-Type", "text/event-stream")
		writer.Header().Set("X-Upstream-Canary", "private-provider")
		writer.Header().Set("Location", "https://upstream.invalid/download")
		_, err := writer.WriteString("data: {\"type\":\"image_generation.partial_image\",\"partial_image_b64\":\"private-preview\"}\n\n" +
			"data: {\"type\":\"image_generation.completed\",\"b64_json\":\"" + testArtifactPNG + "\",\"revised_prompt\":\"private-provider\"}\n\n")
		require.NoError(t, err)
		if tc.invalid {
			_, err = writer.WriteString("data: {\"type\":\"image_generation.completed\",\"b64_json\":\"not-base64\"}\n\n")
			require.NoError(t, err)
		}
		writer.Flush()
		require.False(t, c.Writer.Written())
		task := &model.Task{TaskID: model.GenerateTaskID(), UserId: 1}
		err = writeStoredImages(c, task, service.GetTaskArtifactStore(), nil, writer.capture.events, imageDeliveryFormat{stream: true, inlineBase64: tc.inlineBase64})
		if tc.invalid {
			require.ErrorIs(t, err, errImageDelivery)
			assert.False(t, c.Writer.Written(), "a failed second image cannot publish the first")
			continue
		}
		require.NoError(t, err)
		assert.Empty(t, recorder.Header().Get("X-Upstream-Canary"))
		assert.Empty(t, recorder.Header().Get("Location"))
		assert.Contains(t, recorder.Body.String(), "event: image_generation.completed\n")
		assert.Contains(t, recorder.Body.String(), "data: [DONE]")
		assert.NotContains(t, recorder.Body.String(), "private-")
		if tc.inlineBase64 {
			assert.Contains(t, recorder.Body.String(), `"b64_json":"`+testArtifactPNG+`"`)
			assert.NotContains(t, recorder.Body.String(), `"url"`)
		} else {
			assert.Contains(t, recorder.Body.String(), ossURL)
			assert.Contains(t, recorder.Body.String(), "x-oss-signature=")
			assert.NotContains(t, recorder.Body.String(), "b64_json")
		}
	}
	t.Run("identical completed events are separate images", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		event := common.RawMessage(`{"type":"image_generation.completed","b64_json":"` + testArtifactPNG + `"}`)
		task := &model.Task{TaskID: model.GenerateTaskID(), UserId: 1}
		require.NoError(t, writeStoredImages(c, task, service.GetTaskArtifactStore(), nil, []common.RawMessage{event, event}, imageDeliveryFormat{stream: true}))
		assert.Equal(t, 2, strings.Count(recorder.Body.String(), "event: image_generation.completed\n"))
	})
	t.Run("top level images use distinct storage links", func(t *testing.T) {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		task := &model.Task{TaskID: model.GenerateTaskID(), UserId: 1}
		body := []byte(`{"images":[{"b64_json":"` + testArtifactPNG + `"},{"b64_json":"` + testArtifactPNG + `"}]}`)
		require.NoError(t, writeStoredImages(c, task, service.GetTaskArtifactStore(), body, nil, imageDeliveryFormat{}))
		var response storedImageResponse
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
		require.Len(t, response.Data, 2)
		assert.Contains(t, response.Data[0].URL, "/delivery-image-1?")
		assert.Contains(t, response.Data[1].URL, "/delivery-image-2?")
	})
}

func TestLegacyImageTaskReadsUseStoredMedia(t *testing.T) {
	task := setupGenericTaskTest(t)
	ossURL := configureImageDeliveryTestOSS(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Midjourney{}))
	legacy := &model.Midjourney{MjId: "legacy-image", UserId: task.UserId, ChannelId: task.ChannelId, Status: "SUCCESS", ImageUrl: "data:image/png;base64," + testArtifactPNG}
	require.NoError(t, model.DB.Create(legacy).Error)
	query := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(query)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "id", Value: legacy.MjId}}
	c.Request = httptest.NewRequest(http.MethodGet, "/mj/task/legacy-image/fetch", nil)
	require.Nil(t, relay.RelayMidjourneyTask(c, relayconstant.RelayModeMidjourneyTaskFetch))
	assert.Contains(t, query.Body.String(), ossURL)
	assert.Contains(t, query.Body.String(), "x-oss-signature=")
	assert.NotContains(t, query.Body.String(), testArtifactPNG)

	content := httptest.NewRecorder()
	c, _ = gin.CreateTestContext(content)
	c.Params = gin.Params{{Key: "id", Value: legacy.MjId}}
	c.Request = httptest.NewRequest(http.MethodGet, "/mj/image/legacy-image", nil)
	relay.RelayMidjourneyImage(c)
	c.Writer.WriteHeaderNow()
	assert.Equal(t, http.StatusTemporaryRedirect, content.Code)
	assert.Contains(t, content.Header().Get("Location"), ossURL)
	assert.Contains(t, content.Header().Get("Location"), "x-oss-signature=")
	assert.Empty(t, content.Body.String())
}

func TestLegacyImageBatchPreview(t *testing.T) {
	task := setupGenericTaskTest(t)
	ossURL := configureImageDeliveryTestOSS(t)
	previous := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
	task.Action = "image_generation"
	task.PrivateData.ResultDiscarded = true
	task.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveCompleted}
	task.PrivateData.ImageArtifacts = []model.TaskImageArtifact{
		{Key: "image-1", MimeType: "image/png", Stored: true},
		{Key: "image-2", MimeType: "image/png", Stored: true},
		{Key: "image-3", MimeType: "image/png", Stored: true},
	}
	require.NoError(t, model.DB.Save(task).Error)
	store := service.GetTaskArtifactStore()
	png, err := base64.StdEncoding.DecodeString(testArtifactPNG)
	require.NoError(t, err)
	for _, i := range []int{0, 2, 1} {
		_, err = store.Persist(t.Context(), task, imageLogArtifact(task.PrivateData.ImageArtifacts[i]), bytes.NewReader(png))
		require.NoError(t, err)
		if i == 0 {
			continue
		}
		ctx, rec := imageLogReadContext("/api/task/task_generic/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		require.Equal(t, http.StatusOK, rec.Code)
		var preview struct {
			Data struct {
				Status    string                 `json:"archive_status"`
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Len(t, preview.Data.Artifacts, 3)
		if i == 2 {
			assert.Equal(t, model.TaskArchivePartial, preview.Data.Status)
			assert.Equal(t, model.TaskArchiveFailed, preview.Data.Artifacts[1].ArchiveStatus)
		} else {
			assert.Equal(t, model.TaskArchiveCompleted, preview.Data.Status, "a later preview can discover a recovered object")
			assert.Equal(t, model.TaskArchiveCompleted, preview.Data.Artifacts[1].ArchiveStatus)
		}
		for _, position := range []int{0, 2} {
			item := preview.Data.Artifacts[position]
			assert.Equal(t, task.PrivateData.ImageArtifacts[position].Key, item.Key)
			assert.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
			assert.Contains(t, item.ContentURL, "&archive=1")
			content, response := imageLogReadContext(item.ContentURL, "", task.UserId, common.RoleCommonUser)
			content.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: item.Key}}
			TaskArtifactContent(content)
			require.Equal(t, http.StatusTemporaryRedirect, response.Code)
			assert.Contains(t, response.Header().Get("Location"), ossURL)
			assert.Contains(t, response.Header().Get("Location"), "/"+item.Key+"?")
		}
	}
}

func TestPluginBatchPreviewRecoversMissingManifestEntries(t *testing.T) {
	task := setupGenericTaskTest(t)
	ossURL := configureImageDeliveryTestOSS(t)
	previous := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
	const source = `export const meta={apiVersion:1,key:"preview-order",name:"Batch",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(task){return task.data.map(key=>({key,type:"image",mimeType:"image/png"}))}
export function buildContentRequest(){throw new Error("preview must not contact the provider")}`
	_, err := jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("preview-order") })
	task.Platform, task.Action = "preview-order", "image_generation"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "preview-order"}}
	keys := []string{"image-2", "image-3", "image-10"}
	task.SetData(keys)
	store := service.GetTaskArtifactStore()
	png, err := base64.StdEncoding.DecodeString(testArtifactPNG)
	require.NoError(t, err)
	for _, index := range []int{0, 2} {
		artifact := relaychannel.TaskArtifact{Key: keys[index], Type: "image", MimeType: "image/png"}
		ref, err := store.Persist(t.Context(), task, artifact, bytes.NewReader(png))
		require.NoError(t, err)
		if index == 2 {
			task.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveFailed,
				Artifacts: []model.TaskArchivedArtifact{taskArchivedArtifact(artifact, ref)}}
		}
	}
	require.NoError(t, model.DB.Save(task).Error)
	ctx, rec := imageLogReadContext("/api/task/task_generic/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
	GetDashboardTaskArtifacts(ctx)
	var preview struct {
		Data struct {
			Status    string                 `json:"archive_status"`
			Artifacts []taskArtifactResponse `json:"artifacts"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
	require.Len(t, preview.Data.Artifacts, 3)
	assert.Equal(t, model.TaskArchivePartial, preview.Data.Status)
	for i, item := range preview.Data.Artifacts {
		assert.Equal(t, keys[i], item.Key)
		if i == 1 {
			assert.Equal(t, model.TaskArchiveFailed, item.ArchiveStatus)
			continue
		}
		require.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
		content, response := imageLogReadContext(item.ContentURL, "", task.UserId, common.RoleCommonUser)
		content.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: item.Key}}
		TaskArtifactContent(content)
		require.Equal(t, http.StatusTemporaryRedirect, response.Code)
		assert.Contains(t, response.Header().Get("Location"), ossURL)
		assert.Contains(t, response.Header().Get("Location"), "/"+keys[i]+"?")
	}
}

func TestImageBatchPreviewDuringArchive(t *testing.T) {
	task := setupGenericTaskTest(t)
	ossURL := configureImageDeliveryTestOSS(t)
	allowPrivateTaskMediaTest(t)
	previous := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
	started, release := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		close(started)
		<-release
		http.Error(w, "gone", http.StatusGone)
	}))
	defer server.Close()
	task.Action = "image_generation"
	task.PrivateData.ResultDiscarded = true
	task.PrivateData.ImageArtifacts = []model.TaskImageArtifact{
		{Key: "image-1", MimeType: "image/png"},
		{Key: "image-2", MimeType: "image/png"},
	}
	require.NoError(t, model.DB.Save(task).Error)
	task.PrivateData.ImageArtifacts[0].SourceURL = "data:image/png;base64," + testArtifactPNG
	task.PrivateData.ImageArtifacts[1].SourceURL = server.URL
	service.ScheduleTaskArtifactArchive(task)
	defer func() {
		close(release)
		awaitTaskArtifactArchive(t, task.ID, model.TaskArchiveFailed)
	}()
	select {
	case <-started:
	case <-time.After(5 * time.Second):
		t.Fatal("second image was not requested")
	}
	ctx, rec := imageLogReadContext("/api/task/task_generic/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
	GetDashboardTaskArtifacts(ctx)
	var preview struct {
		Data struct {
			Status    string                 `json:"archive_status"`
			Artifacts []taskArtifactResponse `json:"artifacts"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
	require.Equal(t, model.TaskArchiveRunning, preview.Data.Status)
	require.Len(t, preview.Data.Artifacts, 2)
	first, second := preview.Data.Artifacts[0], preview.Data.Artifacts[1]
	require.Equal(t, model.TaskArchiveCompleted, first.ArchiveStatus)
	assert.Equal(t, model.TaskArchiveRunning, second.ArchiveStatus)
	content, response := imageLogReadContext(first.ContentURL, "", task.UserId, common.RoleCommonUser)
	content.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: first.Key}}
	TaskArtifactContent(content)
	require.Equal(t, http.StatusTemporaryRedirect, response.Code)
	assert.Contains(t, response.Header().Get("Location"), ossURL)
	assert.Contains(t, response.Header().Get("Location"), "/image-1?")
}

func TestFailedImageBatchRecoversStoredResults(t *testing.T) {
	for _, status := range []string{model.TaskArchiveFailed, model.TaskArchiveRunning, model.TaskArchiveCompleted} {
		t.Run(status, func(t *testing.T) {
			task := setupGenericTaskTest(t)
			ossURL := configureImageDeliveryTestOSS(t)
			previous := system_setting.TaskPublicAddress
			system_setting.TaskPublicAddress = "https://gateway.example"
			t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
			task.Action = "image_generation"
			task.PrivateData.ResultDiscarded = true
			// A stopped process can leave an old running marker instead of a terminal failure.
			task.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: status, UpdatedAt: 1}
			task.PrivateData.ImageArtifacts = []model.TaskImageArtifact{
				{Key: "image-1"}, {Key: "image-2"}, {Key: "image-3"},
			}
			require.NoError(t, model.DB.Save(task).Error)
			store := service.GetTaskArtifactStore()
			png, err := base64.StdEncoding.DecodeString(testArtifactPNG)
			require.NoError(t, err)
			for _, i := range []int{0, 2, 1} {
				ref, err := store.Persist(t.Context(), task, imageLogArtifact(model.TaskImageArtifact{
					Key: task.PrivateData.ImageArtifacts[i].Key, MimeType: "image/png",
				}), bytes.NewReader(png))
				require.NoError(t, err)
				if i == 0 {
					if status != model.TaskArchiveRunning {
						// An older worker only wrote the first successful object.
						first := imageLogArtifact(task.PrivateData.ImageArtifacts[i])
						task.PrivateData.ArtifactArchive.Artifacts = []model.TaskArchivedArtifact{taskArchivedArtifact(first, ref)}
						require.NoError(t, model.DB.Save(task).Error)
					}
					continue
				}
				ctx, rec := imageLogReadContext("/api/task/task_generic/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
				GetDashboardTaskArtifacts(ctx)
				var preview struct {
					Data struct {
						Status    string                 `json:"archive_status"`
						Artifacts []taskArtifactResponse `json:"artifacts"`
					} `json:"data"`
				}
				require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
				require.Len(t, preview.Data.Artifacts, 3)
				if i == 2 {
					assert.Equal(t, model.TaskArchivePartial, preview.Data.Status)
					assert.Equal(t, model.TaskArchiveFailed, preview.Data.Artifacts[1].ArchiveStatus)
				} else {
					assert.Equal(t, model.TaskArchiveCompleted, preview.Data.Status)
				}
				for j, item := range preview.Data.Artifacts {
					require.Equal(t, task.PrivateData.ImageArtifacts[j].Key, item.Key)
					if i == 2 && j == 1 {
						continue
					}
					require.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
					content, response := imageLogReadContext(item.ContentURL, "", task.UserId, common.RoleCommonUser)
					content.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: item.Key}}
					TaskArtifactContent(content)
					require.Equal(t, http.StatusTemporaryRedirect, response.Code)
					assert.Contains(t, response.Header().Get("Location"), ossURL)
					assert.Contains(t, response.Header().Get("Location"), "/"+item.Key+"?")
				}
			}
		})
	}
}

func TestImageBatchPreviewFromURLArray(t *testing.T) {
	task := setupGenericTaskTest(t)
	configureImageDeliveryTestOSS(t)
	allowPrivateTaskMediaTest(t)
	previous := system_setting.TaskPublicAddress
	system_setting.TaskPublicAddress = "https://gateway.example"
	t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
	png, err := base64.StdEncoding.DecodeString(testArtifactPNG)
	require.NoError(t, err)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/first", "/last":
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png)
		case "/missing":
			w.WriteHeader(http.StatusGone)
		default:
			t.Errorf("unexpected media request %s", r.URL.Path)
			w.WriteHeader(http.StatusBadRequest)
		}
	}))
	defer upstream.Close()
	t.Run("synchronous storage keeps grouped and individual images in order", func(t *testing.T) {
		rec := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(rec)
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		ctx.Set("id", task.UserId)
		common.SetContextKey(ctx, constant.ContextKeyChannelId, task.ChannelId)
		finish := beginImageLogCapture(ctx)
		batch := &model.Task{TaskID: model.GenerateTaskID(), Platform: "image", UserId: task.UserId, ChannelId: task.ChannelId}
		body, err := common.Marshal(gin.H{
			"data": []any{
				upstream.URL + "/first", "not an image",
				gin.H{"image_url": []any{upstream.URL + "/last", "caption", gin.H{"url": upstream.URL + "/first"}}},
				gin.H{"url": upstream.URL + "/last"},
			},
			"input": gin.H{"image_url": []string{upstream.URL + "/input"}},
		})
		require.NoError(t, err)
		require.NoError(t, writeStoredImages(ctx, batch, service.GetTaskArtifactStore(), body, nil, imageDeliveryFormat{}))
		finish()
		var delivered storedImageResponse
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &delivered))
		require.Len(t, delivered.Data, 4)
		assert.NotContains(t, rec.Body.String(), upstream.URL)
		ctx, rec = imageLogReadContext("/api/task/"+batch.TaskID+"/artifacts", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var preview struct {
			Data struct {
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Len(t, preview.Data.Artifacts, 4)
		for i, item := range preview.Data.Artifacts {
			key := fmt.Sprintf("delivery-image-%d", i+1)
			assert.Equal(t, key, item.Key)
			assert.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
			assert.Contains(t, delivered.Data[i].URL, "/"+key+"?")
			content, response := imageLogReadContext(item.ContentURL, "", task.UserId, common.RoleCommonUser)
			content.Params = gin.Params{{Key: "key", Value: batch.TaskID}, {Key: "artifact_key", Value: key}}
			TaskArtifactContent(content)
			require.Equal(t, http.StatusTemporaryRedirect, response.Code)
			assert.Contains(t, response.Header().Get("Location"), "/"+key+"?")
		}
	})
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	ctx.Set("id", task.UserId)
	common.SetContextKey(ctx, constant.ContextKeyChannelId, task.ChannelId)
	finish := beginImageLogCapture(ctx)
	ctx.JSON(http.StatusOK, gin.H{
		"data":  []any{upstream.URL + "/first", gin.H{"url": upstream.URL + "/missing"}, upstream.URL + "/last", upstream.URL + "/first"},
		"input": gin.H{"images": []string{upstream.URL + "/input"}},
	})
	finish()
	var logged model.Task
	require.NoError(t, model.DB.Where("platform = ?", "image").Last(&logged).Error)
	logged = awaitTaskArtifactArchive(t, logged.ID, model.TaskArchiveFailed)
	ctx, rec := imageLogReadContext("/api/task/"+logged.TaskID+"/artifacts", logged.TaskID, task.UserId, common.RoleCommonUser)
	GetDashboardTaskArtifacts(ctx)
	var result struct {
		Data struct {
			Status    string                 `json:"archive_status"`
			Artifacts []taskArtifactResponse `json:"artifacts"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
	require.Len(t, result.Data.Artifacts, 4)
	assert.Equal(t, model.TaskArchivePartial, result.Data.Status)
	assert.NotContains(t, rec.Body.String(), upstream.URL)
	for i, expected := range []string{"completed", "failed", "completed", "completed"} {
		item := result.Data.Artifacts[i]
		assert.Equal(t, fmt.Sprintf("image-%d", i+1), item.Key)
		assert.Equal(t, expected, item.ArchiveStatus)
		if expected == "completed" {
			content, response := imageLogReadContext(item.ContentURL, "", task.UserId, common.RoleCommonUser)
			content.Params = gin.Params{{Key: "key", Value: logged.TaskID}, {Key: "artifact_key", Value: item.Key}}
			TaskArtifactContent(content)
			require.Equal(t, http.StatusTemporaryRedirect, response.Code)
			assert.Contains(t, response.Header().Get("Location"), "/"+item.Key+"?")
		}
	}
}

func TestTaskArtifactOSSArchivePreservesMediaAndServesSignedLinks(t *testing.T) {
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	png, err := base64.StdEncoding.DecodeString(testArtifactPNG)
	require.NoError(t, err)
	objects := map[string][]byte{}
	var puts atomic.Int32
	var rejectUpload atomic.Bool
	var objectsMu sync.Mutex
	ossServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		objectsMu.Lock()
		defer objectsMu.Unlock()
		switch r.Method {
		case http.MethodHead:
			if value, ok := objects[r.URL.Path]; ok {
				w.Header().Set("Content-Length", fmt.Sprint(len(value)))
				w.Header().Set("Content-Type", "video/mp4")
			} else {
				w.WriteHeader(404)
			}
		case http.MethodPut:
			if rejectUpload.Load() {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			value, err := io.ReadAll(r.Body)
			require.NoError(t, err)
			assert.Contains(t, r.Header.Get("Authorization"), "OSS4-HMAC-SHA256")
			objects[r.URL.Path] = value
			puts.Add(1)
			w.Header().Set("ETag", `"test"`)
		case http.MethodGet:
			assert.Empty(t, r.Header.Get("Authorization"))
			assert.Empty(t, r.Header.Get("Cookie"))
			value := objects[r.URL.Path]
			if r.Header.Get("Range") == "bytes=0-3" && len(value) >= 4 {
				w.Header().Set("Content-Range", fmt.Sprintf("bytes 0-3/%d", len(value)))
				w.WriteHeader(http.StatusPartialContent)
				value = value[:4]
			}
			_, _ = w.Write(value)
		default:
			t.Errorf("unexpected OSS method %s", r.Method)
		}
	}))
	defer ossServer.Close()
	oldTransport := http.DefaultTransport
	http.DefaultTransport = ossServer.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = oldTransport })
	config := system_setting.TaskArtifactStoreConfig{Mode: "oss", OSSEndpoint: ossServer.URL, OSSBucket: "results", OSSRegion: "cn-hangzhou", OSSAccessKey: "oss-access", OSSSecretKey: "oss-secret", OSSPrefix: "tasks/v1", OSSPresignTTLSeconds: 900, OSSMaxBytes: 1024}
	encoded, err := common.Marshal(config)
	require.NoError(t, err)
	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = map[string]string{}
	}
	previous := common.OptionMap[system_setting.TaskArtifactStoreOptionKey]
	common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = string(encoded)
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = previous
		common.OptionMapRWMutex.Unlock()
	})
	var mediaCalls atomic.Int32
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mediaCalls.Add(1)
		assert.Empty(t, r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Cookie"))
		assert.Empty(t, r.Header.Get("Range"))
		if strings.Contains(r.URL.Path, "image") {
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(png)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = io.WriteString(w, "archived-media")
	}))
	defer media.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/embedded" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"done":true,"response":{"video":"ZW1iZWRkZWQtdmlkZW8="}}`)
			return
		}
		http.Redirect(w, r, media.URL+r.URL.Path, http.StatusFound)
	}))
	defer origin.Close()
	source := `export const meta={apiVersion:1,key:"archive-regression",name:"Archive",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(task){return task.data.object==="image"?[{key:"image-1",type:"image",mimeType:"image/png"}]:[{key:"video",type:"video",mimeType:"video/mp4"},{key:"image-1",type:"image",mimeType:"image/png"}]}
export function buildContentRequest(ctx){if(ctx.data.object==="operation")return {url:ctx.baseUrl+"/embedded",method:"GET",credentialless:true,contentPath:["response","video"],mimeType:"video/mp4"};return {url:ctx.data.object==="image"?"data:image/png;base64,"+ctx.data.data[0].b64_json:ctx.baseUrl+"/"+ctx.artifactKey,method:"GET",credentialless:true}}`
	_, err = jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("archive-regression") })
	channel, err := model.GetChannelById(task.ChannelId, true)
	require.NoError(t, err)
	channel.BaseURL = &origin.URL
	require.NoError(t, model.DB.Save(channel).Error)
	task.Platform = "archive-regression"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "archive-regression"}}
	task.SetData(map[string]any{"video_url": "https://old.example/video.mp4"})
	require.NoError(t, model.DB.Save(task).Error)
	for _, artifact := range []relaychannel.TaskArtifact{{Key: "video", Type: "video", MimeType: "video/mp4"}, {Key: "image-1", Type: "image", MimeType: "image/png"}} {
		ref, err := archiveTaskArtifact(t.Context(), task, artifact, service.GetTaskArtifactStore())
		require.NoError(t, err)
		require.NotNil(t, ref)
		if artifact.Type == "image" {
			assert.Equal(t, int64(len(png)), ref.Size)
		} else {
			assert.Equal(t, int64(14), ref.Size)
		}
		_, err = archiveTaskArtifact(t.Context(), task, artifact, service.GetTaskArtifactStore())
		require.NoError(t, err)
	}
	assert.EqualValues(t, 2, mediaCalls.Load())
	assert.EqualValues(t, 2, puts.Load())
	service.ScheduleTaskArtifactArchive(task)
	awaitTaskArtifactArchive(t, task.ID, model.TaskArchiveCompleted)
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(method, "/v1/tasks/"+task.TaskID+"/artifacts/video/content?archive=1", nil)
		c.Request.Header.Set("Range", "bytes=0-3")
		c.Set("id", task.UserId)
		c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
		TaskArtifactContent(c)
		assert.Equal(t, 307, recorder.Code)
		assert.Contains(t, recorder.Header().Get("Location"), "x-oss-signature=")
		request, err := http.NewRequestWithContext(t.Context(), method, recorder.Header().Get("Location"), nil)
		require.NoError(t, err)
		request.Header.Set("Range", "bytes=0-3")
		response, err := ossServer.Client().Do(request)
		require.NoError(t, err)
		content, err := io.ReadAll(response.Body)
		require.NoError(t, response.Body.Close())
		require.NoError(t, err)
		if method == http.MethodGet {
			assert.Equal(t, http.StatusPartialContent, response.StatusCode)
			assert.Equal(t, "arch", string(content))
		} else {
			assert.Equal(t, http.StatusOK, response.StatusCode)
			assert.Empty(t, content)
		}
	}
	assert.EqualValues(t, 2, mediaCalls.Load(), "cached reads never need the upstream again")
	publicResponse := httptest.NewRecorder()
	publicContext, _ := gin.CreateTestContext(publicResponse)
	publicContext.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+task.TaskID+"/artifacts/video/content", nil)
	publicContext.Set("id", task.UserId)
	publicContext.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
	TaskArtifactContent(publicContext)
	assert.Equal(t, http.StatusTemporaryRedirect, publicResponse.Code)
	assert.Contains(t, publicResponse.Header().Get("Location"), "x-oss-signature=")
	assert.EqualValues(t, 2, mediaCalls.Load(), "a redirected upstream uses the stored video without fetching it again")
	assert.EqualValues(t, 2, puts.Load())

	view, err := service.BuildTaskPluginView(task)
	require.NoError(t, err)
	assert.Equal(t, "https://old.example/video.mp4", view.Data.(map[string]any)["video_url"])
	assert.Contains(t, string(task.Data), "old.example", "OSS presentation does not overwrite the upstream snapshot")
	// Immediate image submissions can deliberately omit the provider result
	// from the task row. The background worker must retain its inline bytes.
	immediate := *task
	immediate.ID = 0
	immediate.TaskID += "_sync"
	immediate.PrivateData.ResultDiscarded = true
	immediate.PrivateData.ArtifactArchive = nil
	immediate.SetData(map[string]any{"object": "image", "data": []any{map[string]any{"b64_json": testArtifactPNG}}})
	require.NoError(t, model.DB.Omit("data").Create(&immediate).Error)
	service.ScheduleTaskArtifactArchive(&immediate)
	awaitTaskArtifactArchive(t, immediate.ID, model.TaskArchiveCompleted)
	assert.EqualValues(t, 3, puts.Load())
	view, err = service.BuildTaskPluginView(&immediate)
	require.NoError(t, err)
	image := view.Data.(map[string]any)["data"].([]any)[0].(map[string]any)
	assert.NotContains(t, image, "url")
	assert.Equal(t, testArtifactPNG, image["b64_json"])
	var discarded model.Task
	require.NoError(t, model.DB.First(&discarded, immediate.ID).Error)
	assert.Empty(t, discarded.Data)
	assert.False(t, discarded.ResultRetrievable())
	inlineVideo := *task
	inlineVideo.ID = 0
	inlineVideo.TaskID += "_embedded"
	inlineVideo.PrivateData.ArtifactArchive = nil
	inlineVideo.SetData(map[string]any{"object": "operation"})
	require.NoError(t, model.DB.Create(&inlineVideo).Error)
	ref, err := archiveTaskArtifact(t.Context(), &inlineVideo, relaychannel.TaskArtifact{Key: "video", Type: "video", MimeType: "video/mp4"}, service.GetTaskArtifactStore())
	require.NoError(t, err)
	assert.Equal(t, int64(len("embedded-video")), ref.Size)
	assert.EqualValues(t, 4, puts.Load())
	old := *task
	old.ID = 0
	old.TaskID += "_old"
	old.PrivateData.ArtifactArchive = nil
	require.NoError(t, model.DB.Create(&old).Error)
	view, err = service.BuildTaskPluginView(&old)
	require.NoError(t, err)
	assert.Equal(t, "https://old.example/video.mp4", view.Data.(map[string]any)["video_url"])
	assert.EqualValues(t, 4, puts.Load(), "presenting a result never performs archival")

	// Ordinary Images responses use the same private OSS store, without task
	// plugin credentials or task billing. Both URL and Base64 output archive.
	imageResponse := httptest.NewRecorder()
	imageContext, _ := gin.CreateTestContext(imageResponse)
	imageContext.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", strings.NewReader(`{"model":"ordinary-image","prompt":"draw","seed":0}`))
	imageContext.Request.Header.Set("Content-Type", "application/json")
	imageContext.Request.Header.Set("Authorization", "Bearer downstream-secret")
	imageContext.Set("id", task.UserId)
	common.SetContextKey(imageContext, constant.ContextKeyChannelId, task.ChannelId)
	finishImageLog := beginImageLogCapture(imageContext)
	imageDeliveryTask := &model.Task{TaskID: model.GenerateTaskID(), Platform: "image", UserId: task.UserId, ChannelId: task.ChannelId}
	upstreamImageBody := []byte(`{"error":null,"vendor":"upstream-private","data":[{"url":"` + origin.URL + `/ordinary-image?signature=vendor-private"},{"b64_json":"` + testArtifactPNG + `"}]}`)
	inline := imageDeliveryFormat{inlineBase64: true}
	require.NoError(t, writeStoredImages(imageContext, imageDeliveryTask, service.GetTaskArtifactStore(), upstreamImageBody, nil, inline))
	assert.NotContains(t, imageResponse.Body.String(), origin.URL)
	assert.NotContains(t, imageResponse.Body.String(), "vendor")
	assert.NotContains(t, imageResponse.Body.String(), `"url"`)
	var inlineResponse storedImageResponse
	require.NoError(t, common.Unmarshal(imageResponse.Body.Bytes(), &inlineResponse))
	require.Len(t, inlineResponse.Data, 1)
	assert.EqualValues(t, 5, puts.Load(), "two representations of one image produce one object")
	finishImageLog()
	var imageLog model.Task
	require.NoError(t, model.DB.Where("platform = ?", "image").First(&imageLog).Error)
	imageLog = awaitTaskArtifactArchive(t, imageLog.ID, model.TaskArchiveCompleted)
	assert.EqualValues(t, 5, puts.Load())
	require.Len(t, imageLog.PrivateData.ImageArtifacts, 1)
	for i, artifact := range imageLog.PrivateData.ArtifactArchive.Artifacts {
		objectsMu.Lock()
		stored := objects["/"+config.OSSBucket+"/"+artifact.ObjectKey]
		objectsMu.Unlock()
		assert.Equal(t, testArtifactPNG, inlineResponse.Data[i].B64JSON)
		assert.Equal(t, png, stored)
	}
	assert.True(t, imageLog.PrivateData.ImageArtifacts[0].Stored)
	privateJSON, err := common.Marshal(imageLog.PrivateData)
	require.NoError(t, err)
	assert.NotContains(t, string(privateJSON), testArtifactPNG)
	assert.NotContains(t, string(privateJSON), "downstream-secret")
	assert.NotContains(t, string(privateJSON), "x-oss-signature")
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		mediaRecorder := httptest.NewRecorder()
		mediaContext, _ := gin.CreateTestContext(mediaRecorder)
		mediaContext.Request = httptest.NewRequest(method, "/content?archive=1", nil)
		mediaContext.Request.Header.Set("Range", "bytes=0-3")
		mediaContext.Set("id", task.UserId)
		mediaContext.Params = gin.Params{{Key: "key", Value: imageLog.TaskID}, {Key: "artifact_key", Value: "delivery-image-1"}}
		TaskArtifactContent(mediaContext)
		require.Equal(t, http.StatusTemporaryRedirect, mediaRecorder.Code)
		request, err := http.NewRequestWithContext(t.Context(), method, mediaRecorder.Header().Get("Location"), nil)
		require.NoError(t, err)
		request.Header.Set("Range", "bytes=0-3")
		response, err := ossServer.Client().Do(request)
		require.NoError(t, err)
		mediaBytes, err := io.ReadAll(response.Body)
		require.NoError(t, response.Body.Close())
		require.NoError(t, err)
		if method == http.MethodGet {
			assert.Equal(t, http.StatusPartialContent, response.StatusCode)
			assert.Equal(t, png[:4], mediaBytes)
		} else {
			assert.Equal(t, http.StatusOK, response.StatusCode)
			assert.Empty(t, mediaBytes)
		}
	}
	assert.EqualValues(t, 5, puts.Load(), "preview never regenerates or uploads a duplicate")
	assert.Equal(t, 0, imageLog.Quota, "archival does not charge quota")
	t.Run("rejected upload never returns base64", func(t *testing.T) {
		rejectUpload.Store(true)
		defer rejectUpload.Store(false)
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		attempt := *imageDeliveryTask
		attempt.TaskID = model.GenerateTaskID()
		require.ErrorIs(t, writeStoredImages(c, &attempt, service.GetTaskArtifactStore(), upstreamImageBody, nil, inline), errImageDelivery)
		assert.False(t, c.Writer.Written())
		assert.Empty(t, recorder.Body.String())
	})

	// Old completed archives acquire their manifest before the original
	// plugin, channel or current write location is changed.
	var archived model.Task
	require.NoError(t, model.DB.First(&archived, task.ID).Error)
	privateBytes, err := common.Marshal(archived.PrivateData)
	require.NoError(t, err)
	var legacyPrivate map[string]any
	require.NoError(t, common.Unmarshal(privateBytes, &legacyPrivate))
	delete(legacyPrivate["artifact_archive"].(map[string]any), "artifacts")
	privateBytes, err = common.Marshal(legacyPrivate)
	require.NoError(t, err)
	require.NoError(t, model.DB.Model(&archived).Update("private_data", string(privateBytes)).Error)
	backfillContext, backfillResponse := imageLogReadContext("/api/task/"+task.TaskID+"/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
	GetDashboardTaskArtifacts(backfillContext)
	require.Equal(t, http.StatusOK, backfillResponse.Code)
	assert.EqualValues(t, 5, puts.Load(), "legacy manifest backfill never uploads again")
	require.NoError(t, model.DB.First(&archived, task.ID).Error)
	require.Len(t, archived.PrivateData.ArtifactArchive.Artifacts, 2)
	manifestJSON, err := common.Marshal(archived.PrivateData.ArtifactArchive)
	require.NoError(t, err)
	for _, credential := range []string{"oss-access", "oss-secret", "x-oss-signature"} {
		assert.NotContains(t, string(manifestJSON), credential)
	}
	_, err = model.UpdateTaskArtifactArchive(t.Context(), &archived, model.TaskArtifactArchive{Status: model.TaskArchiveCompleted, UpdatedAt: time.Now().Unix()})
	require.NoError(t, err)
	require.NoError(t, model.DB.First(&archived, task.ID).Error)
	require.Len(t, archived.PrivateData.ArtifactArchive.Artifacts, 2, "state updates preserve the persisted manifest")
	reader, err := service.GetTaskArtifactReadStore(&archived, "video")
	require.NoError(t, err)
	assert.False(t, reader.Enabled())
	_, err = reader.Persist(t.Context(), &archived, relaychannel.TaskArtifact{Key: "video", Type: "video"}, strings.NewReader("replacement"))
	assert.ErrorIs(t, err, service.ErrTaskArtifactStoreDisabled)
	_, err = service.GetTaskArtifactReadStore(&archived, "unknown")
	assert.Error(t, err)
	foreign := archived
	foreign.UserId = 8
	_, err = service.GetTaskArtifactReadStore(&foreign, "video")
	assert.Error(t, err, "a copied manifest cannot authorize another owner's object")

	previousEnabled := jsplugin.DefaultRegistry.Enabled()
	jsplugin.DefaultRegistry.SetEnabled(false)
	t.Cleanup(func() { jsplugin.DefaultRegistry.SetEnabled(previousEnabled) })
	require.NoError(t, model.DB.Delete(&model.Channel{}, task.ChannelId).Error)
	config.Mode = system_setting.TaskArtifactStoreModeUpstream
	config.S3PresignTTLSeconds = 900
	config.OSSBucket = "next-results"
	config.OSSPrefix = "tasks/v2"
	encoded, err = common.Marshal(config)
	require.NoError(t, err)
	common.OptionMapRWMutex.Lock()
	common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = string(encoded)
	common.OptionMapRWMutex.Unlock()
	require.False(t, service.GetTaskArtifactStore().Enabled())
	previewContext, previewResponse := imageLogReadContext("/api/task/"+task.TaskID+"/artifacts", task.TaskID, task.UserId, common.RoleCommonUser)
	GetDashboardTaskArtifacts(previewContext)
	require.Equal(t, http.StatusOK, previewResponse.Code, "completed archives remain discoverable without a plugin or channel")
	var projection struct {
		Data struct {
			Artifacts []taskArtifactResponse `json:"artifacts"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(previewResponse.Body.Bytes(), &projection))
	require.Len(t, projection.Data.Artifacts, 2)
	assert.NotContains(t, previewResponse.Body.String(), "oss-secret")
	assert.NotContains(t, previewResponse.Body.String(), "old.example")
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		mediaContext, mediaResponse := imageLogReadContext(projection.Data.Artifacts[0].ContentURL, "", task.UserId, common.RoleCommonUser)
		mediaContext.Request.Method = method
		mediaContext.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
		TaskArtifactContent(mediaContext)
		require.Equal(t, http.StatusTemporaryRedirect, mediaResponse.Code, "disabling writes preserves historical reads")
		location := mediaResponse.Header().Get("Location")
		assert.Contains(t, location, "/results/tasks/v1/")
		assert.NotContains(t, location, "next-results")
		request, err := http.NewRequestWithContext(t.Context(), method, location, nil)
		require.NoError(t, err)
		request.Header.Set("Range", "bytes=0-3")
		response, err := ossServer.Client().Do(request)
		require.NoError(t, err)
		content, err := io.ReadAll(response.Body)
		require.NoError(t, response.Body.Close())
		require.NoError(t, err)
		if method == http.MethodGet {
			assert.Equal(t, http.StatusPartialContent, response.StatusCode)
			assert.Equal(t, "arch", string(content))
		} else {
			assert.Equal(t, http.StatusOK, response.StatusCode)
			assert.Empty(t, content)
		}
	}
	newTask := *task
	newTask.ID = 0
	newTask.TaskID += "_disabled"
	newTask.PrivateData.ArtifactArchive = nil
	require.NoError(t, model.DB.Create(&newTask).Error)
	service.ScheduleTaskArtifactArchive(&newTask)
	require.NoError(t, model.DB.First(&newTask, newTask.ID).Error)
	assert.Nil(t, newTask.PrivateData.ArtifactArchive, "disabled writes never schedule new archives")
	assert.EqualValues(t, 5, puts.Load())
}

func TestTaskVideoDeliveryAlwaysUsesStoredURLs(t *testing.T) {
	task := setupGenericTaskTest(t)
	require.NoError(t, i18n.Init())
	allowPrivateTaskMediaTest(t)
	previousMemoryCache := common.MemoryCacheEnabled
	common.MemoryCacheEnabled = false
	t.Cleanup(func() { common.MemoryCacheEnabled = previousMemoryCache })
	var mutex sync.Mutex
	objects := map[string][]byte{}
	var puts atomic.Int32
	var failUpload atomic.Bool
	ossServer := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mutex.Lock()
		defer mutex.Unlock()
		switch r.Method {
		case http.MethodHead:
			if content, ok := objects[r.URL.Path]; ok {
				w.Header().Set("Content-Length", fmt.Sprint(len(content)))
				w.Header().Set("Content-Type", "video/mp4")
			} else {
				w.WriteHeader(http.StatusNotFound)
			}
		case http.MethodPut:
			if failUpload.Load() {
				w.WriteHeader(http.StatusServiceUnavailable)
				return
			}
			content, err := io.ReadAll(r.Body)
			assert.NoError(t, err)
			objects[r.URL.Path] = content
			puts.Add(1)
		default:
			t.Errorf("unexpected OSS method %s", r.Method)
		}
	}))
	defer ossServer.Close()
	previousTransport := http.DefaultTransport
	http.DefaultTransport = ossServer.Client().Transport
	t.Cleanup(func() { http.DefaultTransport = previousTransport })
	config := system_setting.TaskArtifactStoreConfig{Mode: "oss", OSSEndpoint: ossServer.URL, OSSBucket: "delivery", OSSRegion: "cn-hangzhou", OSSAccessKey: "access", OSSSecretKey: "secret", OSSPrefix: "tasks", OSSPresignTTLSeconds: 900, OSSMaxBytes: 1024}
	encoded, err := common.Marshal(config)
	require.NoError(t, err)
	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = map[string]string{}
	}
	previousConfig := common.OptionMap[system_setting.TaskArtifactStoreOptionKey]
	common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = string(encoded)
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = previousConfig
		common.OptionMapRWMutex.Unlock()
	})
	var offline atomic.Bool
	var blockedCalls atomic.Int32
	var blockedReleases sync.Map
	blockedStarted := make(chan string, 4)
	media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("X-Vendor-Key"))
		assert.Empty(t, r.Header.Get("Cookie"))
		assert.Empty(t, r.Header.Get("Referer"))
		assert.Empty(t, r.Header.Get("Range"), "archival always downloads the complete object")
		w.Header().Set("Content-Type", "video/mp4")
		if block := r.URL.Query().Get("block"); block != "" {
			blockedCalls.Add(1)
			_, _ = io.WriteString(w, "v")
			w.(http.Flusher).Flush()
			blockedStarted <- block
			release, ok := blockedReleases.Load(block)
			if !ok {
				t.Errorf("missing blocked transfer fixture %q", block)
				return
			}
			select {
			case <-release.(chan struct{}):
			case <-r.Context().Done():
				return
			}
		}
		if r.URL.Path == "/large" {
			_, _ = io.WriteString(w, strings.Repeat("v", 1025))
			return
		}
		_, _ = io.WriteString(w, "video-bytes")
	}))
	defer media.Close()
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, http.MethodGet, r.Method, "download capabilities are probed with GET rather than HEAD")
		if offline.Load() {
			w.WriteHeader(http.StatusGone)
			return
		}
		switch r.URL.Path {
		case "/direct":
			w.Header().Set("Content-Type", "video/mp4")
			_, _ = io.WriteString(w, "video-bytes")
		case "/redirect", "/retry", "/multiple", "/proxy-result":
			http.Redirect(w, r, media.URL+"/video?signature=media-secret", http.StatusFound)
		case "/blocked":
			http.Redirect(w, r, media.URL+"/video?block="+r.URL.Query().Get("block"), http.StatusFound)
		case "/same-origin":
			http.Redirect(w, r, "/direct", http.StatusFound)
		case "/oversize":
			http.Redirect(w, r, media.URL+"/large", http.StatusFound)
		case "/protected":
			if r.Header.Get("X-Vendor-Key") != "vendor-secret" {
				w.WriteHeader(http.StatusForbidden)
				return
			}
			http.Redirect(w, r, media.URL+"/video", http.StatusFound)
		case "/html":
			w.Header().Set("Content-Type", "text/html")
			_, _ = io.WriteString(w, "<html>challenge</html>")
		case "/empty":
			w.Header().Set("Content-Type", "video/mp4")
		default:
			w.WriteHeader(http.StatusBadGateway)
		}
	}))
	defer origin.Close()
	source := `export const meta={apiVersion:1,key:"delivery-test",name:"Delivery",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task",protocols:["openai_video"]};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(task){if(task.data.image)return [{key:"video",type:"video",mimeType:"video/mp4"},{key:"image-1",type:"image",mimeType:"image/png"}];return task.data.extra?[{key:"video-alt",type:"video",mimeType:"video/mp4"},{key:"video",type:"video",mimeType:"video/mp4"}]:[{key:"video",type:"video",mimeType:"video/mp4"}]}
export function buildContentRequest(ctx){let url=ctx.artifactKey==="video-alt"?ctx.data.extra:ctx.artifactKey==="image-1"?ctx.data.image:ctx.data.url;if(ctx.data.refresh)url=url.replace("signature=origin-secret","signature=refreshed-secret");return ctx.data.protected?{url,method:"GET",headers:{"X-Vendor-Key":"vendor-secret"}}:{url,method:"GET",credentialless:true}}
export const protocols={openai_video:{decodeRequest(){return {}},render(ctx,task){return task.data}}};`
	plugin, err := jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("delivery-test") })
	channel, err := model.GetChannelById(task.ChannelId, true)
	require.NoError(t, err)
	channel.BaseURL = &origin.URL
	require.NoError(t, model.DB.Save(channel).Error)
	task.Platform = "delivery-test"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "delivery-test"}}
	for _, name := range []string{"direct", "redirect", "same-origin", "protected", "proxy-result", "multiple", "html", "empty", "missing", "oversize", "retry"} {
		t.Run(name, func(t *testing.T) {
			current := *task
			current.TaskID += "_" + name
			current.PrivateData.ResultURL = origin.URL + "/" + name + "?download=0&signature=origin-secret"
			sourceURL := current.GetResultURL()
			if name == "proxy-result" {
				current.PrivateData.ResultURL = "https://gateway.example/v1/videos/" + current.TaskID + "/content"
			}
			if name == "retry" {
				current.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveFailed, UpdatedAt: time.Now().Unix()}
			}
			var extra string
			expectedUploads := int32(1)
			if name == "multiple" {
				extra = origin.URL + "/same-origin?signature=second-secret"
				expectedUploads = 2
			}
			current.SetData(map[string]any{"url": sourceURL, "nested": []any{map[string]any{"video_url": sourceURL}}, "metadata": "untouched", "protected": name == "protected", "extra": extra})
			require.NoError(t, model.DB.Save(&current).Error)
			original := bytes.Clone(current.Data)
			before := puts.Load()
			if name == "retry" {
				failUpload.Store(true)
				_, err := service.BuildTaskPluginDeliveryView(t.Context(), &current)
				require.Error(t, err)
				assert.NotContains(t, err.Error(), "signature=")
				recorder := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(recorder)
				c.Set("id", current.UserId)
				c.Params = gin.Params{{Key: "task_id", Value: current.TaskID}}
				c.Request = httptest.NewRequest(http.MethodGet, "/v1/videos/"+current.TaskID+"/content", nil)
				VideoProxy(c)
				assert.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
				assert.Equal(t, "video-bytes", recorder.Body.String())
				failUpload.Store(false)
			}
			view, err := service.BuildTaskPluginDeliveryView(t.Context(), &current)
			if name == "html" || name == "empty" || name == "missing" || name == "oversize" {
				require.Error(t, err)
				assert.Equal(t, before, puts.Load())
				if name == "missing" {
					require.NoError(t, model.DB.Save(&current).Error)
					c, _ := gin.CreateTestContext(httptest.NewRecorder())
					c.Set("id", current.UserId)
					c.Params = gin.Params{{Key: "task_id", Value: current.TaskID}}
					c.Request = httptest.NewRequest(http.MethodGet, "/legacy/tasks/"+current.TaskID, nil)
					c.Request.Header.Set("Accept-Language", "en")
					failure := relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)
					require.NotNil(t, failure)
					assert.Equal(t, http.StatusBadGateway, failure.StatusCode)
					assert.Equal(t, "video_delivery_failed", failure.Code)
					assert.Equal(t, "Failed to fetch or store the video. Please try again later.", failure.Message)
				}
				return
			}
			require.NoError(t, err)
			data := view.Data.(map[string]any)
			link := data["url"].(string)
			assert.Equal(t, "untouched", data["metadata"])
			assert.Equal(t, link, data["nested"].([]any)[0].(map[string]any)["video_url"])
			assert.Equal(t, original, []byte(current.Data), "upstream data stays available for refreshes")
			{
				assert.Contains(t, link, ossServer.URL+"/delivery/tasks/")
				assert.Contains(t, link, "x-oss-signature=")
				assert.NotContains(t, link, "origin-secret")
				assert.Equal(t, before+expectedUploads, puts.Load())
				if name == "multiple" {
					assert.Contains(t, data["extra"], "/video-alt?")
					assert.NotEqual(t, link, data["extra"], "each video must keep its own stored object")
				}
				offline.Store(true)
				deliveries, err := resolveTaskVideoDelivery(t.Context(), &current)
				offline.Store(false)
				require.NoError(t, err, "stored video survives expiration of the upstream URL")
				assert.Contains(t, deliveries["video"].URL, "x-oss-signature=")
			}
			if name == "proxy-result" {
				current.SetData(map[string]any{"url": sourceURL, "refresh": true, "variant": sourceURL + "&variant=thumbnail"})
			}
			cachedView, err := service.BuildTaskPluginDeliveryView(t.Context(), &current)
			require.NoError(t, err)
			cachedURL := cachedView.Data.(map[string]any)["url"].(string)
			assert.Equal(t, strings.SplitN(link, "?", 2)[0], strings.SplitN(cachedURL, "?", 2)[0], "cached reads keep substituting the actual provider source")
			if name == "proxy-result" {
				assert.Equal(t, sourceURL+"&variant=thumbnail", cachedView.Data.(map[string]any)["variant"], "non-signature resource parameters stay significant")
			}
			expectedPuts := before + expectedUploads
			assert.Equal(t, expectedPuts, puts.Load(), "delivery retries reuse existing objects")
			if name == "multiple" {
				t.Run("ambiguous signatures preserve distinct resources", func(t *testing.T) {
					previous := service.ResolveTaskVideoDelivery
					t.Cleanup(func() { service.ResolveTaskVideoDelivery = previous })
					service.ResolveTaskVideoDelivery = func(context.Context, *model.Task) (map[string]service.TaskVideoDelivery, error) {
						return map[string]service.TaskVideoDelivery{
							"first":  {URL: "https://storage.example/first", SourceURLs: []string{"https://media.example/download?signature=first"}},
							"second": {URL: "https://storage.example/second", SourceURLs: []string{"https://media.example/download?signature=second"}},
						}, nil
					}
					presented, err := service.ApplyTaskVideoDelivery(t.Context(), &current, map[string]any{"first": "https://media.example/download?signature=first", "second": "https://media.example/download?signature=second", "other": "https://media.example/download?signature=other"})
					require.NoError(t, err)
					assert.Equal(t, map[string]any{"first": "https://storage.example/first", "second": "https://storage.example/second", "other": "https://media.example/download?signature=other"}, presented)
				})
			}
			adaptor := taskjsplugin.New(plugin)
			rendered, err := adaptor.ConvertToOpenAIVideo(&current)
			require.NoError(t, err)
			if name == "redirect" {
				current.PrivateData.Execution.RequestPath = "/v1/videos"
				previewContext, _ := imageLogReadContext("/api/task/"+current.TaskID+"/response", current.TaskID, current.UserId, common.RoleCommonUser)
				preview, path, err := buildDashboardTaskQueryResponse(previewContext, &current)
				require.NoError(t, err)
				require.NotNil(t, preview)
				assert.Equal(t, "/v1/videos/"+current.TaskID, path)
				assert.Contains(t, string(preview.Body), strings.SplitN(link, "?", 2)[0])
				assert.NotContains(t, string(preview.Body), "origin-secret")
				assert.NotContains(t, string(preview.Body), sourceURL)
				assert.Contains(t, string(preview.Body), `"status":"completed"`)
				assert.Equal(t, before+expectedUploads, puts.Load(), "dashboard reuses the stored delivery")
			}
			var renderedVideo map[string]any
			require.NoError(t, common.Unmarshal(rendered, &renderedVideo))
			artifacts, err := taskjsplugin.RendererArtifacts(t.Context(), plugin, &current, service.BuildTaskArtifactContentURL)
			require.NoError(t, err)
			// The legacy task envelope also substitutes the delivery address and
			// preserves opaque upstream numbers without a float64 round trip.
			current.SetData(map[string]any{"url": sourceURL, "opaque_id": int64(9007199254740993), "protected": name == "protected", "extra": extra})
			require.NoError(t, model.DB.Save(&current).Error)
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Set("id", current.UserId)
			c.Params = gin.Params{{Key: "task_id", Value: current.TaskID}}
			c.Request = httptest.NewRequest(http.MethodGet, "/legacy/tasks/"+current.TaskID, nil)
			require.Nil(t, relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID))
			assert.Contains(t, recorder.Body.String(), `"opaque_id":9007199254740993`)
			var envelope struct {
				Data struct {
					ResultURL string `json:"result_url"`
					Data      struct {
						URL string `json:"url"`
					} `json:"data"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope))
			for _, actual := range []string{renderedVideo["url"].(string), artifacts["video"].(map[string]any)["url"].(string), envelope.Data.ResultURL, envelope.Data.Data.URL} {
				assert.True(t, strings.HasPrefix(actual, strings.SplitN(link, "?", 2)[0]+"?"))
				assert.Contains(t, actual, "x-oss-signature=")
			}
			if name == "direct" {
				current.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveRunning}
				require.NoError(t, service.ArchiveTaskArtifacts(t.Context(), &current, service.GetTaskArtifactStore()))
				assert.Equal(t, expectedPuts, puts.Load(), "background archival reuses the stored video")
				require.Len(t, current.PrivateData.ArtifactArchive.Artifacts, 1)
				assert.Equal(t, "oss", current.PrivateData.ArtifactArchive.Artifacts[0].Backend)
			}
			if name == "retry" {
				var repaired model.Task
				require.NoError(t, model.DB.First(&repaired, current.ID).Error)
				require.Equal(t, model.TaskArchiveCompleted, repaired.PrivateData.ArtifactArchive.Status)
				require.Len(t, repaired.PrivateData.ArtifactArchive.Artifacts, 1)
				assert.Equal(t, "oss", repaired.PrivateData.ArtifactArchive.Artifacts[0].Backend)
				assert.NotEmpty(t, repaired.PrivateData.ArtifactArchive.Artifacts[0].ObjectKey)
				// A stale background failure must not undo the repaired manifest.
				_, err = model.UpdateTaskArtifactArchive(t.Context(), &current, model.TaskArtifactArchive{Status: model.TaskArchiveFailed, UpdatedAt: time.Now().Unix(), Artifacts: []model.TaskArchivedArtifact{{Key: "video", Type: "video"}}})
				require.NoError(t, err)
				require.Equal(t, model.TaskArchiveCompleted, current.PrivateData.ArtifactArchive.Status)
				previewContext, previewResponse := imageLogReadContext("/api/task/"+current.TaskID+"/artifacts", current.TaskID, current.UserId, common.RoleCommonUser)
				GetDashboardTaskArtifacts(previewContext)
				require.Equal(t, http.StatusOK, previewResponse.Code)
				var projection struct {
					Data struct {
						Artifacts []taskArtifactResponse `json:"artifacts"`
					} `json:"data"`
				}
				require.NoError(t, common.Unmarshal(previewResponse.Body.Bytes(), &projection))
				require.Len(t, projection.Data.Artifacts, 1)
				mediaContext, mediaResponse := imageLogReadContext(projection.Data.Artifacts[0].ContentURL, "", current.UserId, common.RoleCommonUser)
				mediaContext.Params = gin.Params{{Key: "key", Value: current.TaskID}, {Key: "artifact_key", Value: "video"}}
				TaskArtifactContent(mediaContext)
				assert.Equal(t, http.StatusTemporaryRedirect, mediaResponse.Code, "dashboard reads recover after a successful on-demand retry")
			}
		})
	}
	t.Run("legacy-video-without-plugin", func(t *testing.T) {
		current := *task
		current.ID = 0
		current.TaskID += "_legacy"
		current.Platform = "legacy-video"
		current.Action = constant.TaskActionTextToVideo
		current.PrivateData.Execution = nil
		current.PrivateData.ResultURL = origin.URL + "/redirect"
		current.SetData(map[string]any{"url": current.GetResultURL()})
		require.NoError(t, model.DB.Create(&current).Error)
		view, err := service.BuildTaskPluginDeliveryView(t.Context(), &current)
		require.NoError(t, err)
		assert.Contains(t, view.Data.(map[string]any)["url"], "x-oss-signature=")
		assert.Equal(t, model.TaskArchiveCompleted, current.PrivateData.ArtifactArchive.Status)
	})
	t.Run("partial-repair-keeps-stored-video-readable", func(t *testing.T) {
		current := *task
		current.ID = 0
		current.TaskID += "_partial"
		current.PrivateData.ResultURL = origin.URL + "/redirect"
		current.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveFailed, UpdatedAt: time.Now().Unix()}
		current.SetData(map[string]any{"url": current.GetResultURL(), "extra": origin.URL + "/missing"})
		require.NoError(t, model.DB.Create(&current).Error)
		_, err := taskVideoDelivery(t.Context(), &current, relaychannel.TaskArtifact{Key: "video", Type: "video", MimeType: "video/mp4"}, service.GetTaskArtifactStore())
		require.NoError(t, err)
		assert.Equal(t, model.TaskArchiveFailed, current.PrivateData.ArtifactArchive.Status, "one successful video must not mark a missing second video complete")
		for _, artifact := range []struct {
			key    string
			status int
		}{{"video", http.StatusTemporaryRedirect}, {"video-alt", http.StatusServiceUnavailable}} {
			c, response := imageLogReadContext("/v1/tasks/"+current.TaskID+"/artifacts/"+artifact.key+"/content?archive=1", "", current.UserId, common.RoleCommonUser)
			c.Params = gin.Params{{Key: "key", Value: current.TaskID}, {Key: "artifact_key", Value: artifact.key}}
			TaskArtifactContent(c)
			assert.Equal(t, artifact.status, response.Code)
		}
	})
	t.Run("first-video-delivery-preserves-image-archival", func(t *testing.T) {
		current := *task
		current.ID = 0
		current.TaskID += "_mixed"
		current.PrivateData.ResultURL = origin.URL + "/redirect"
		current.SetData(map[string]any{"url": current.GetResultURL(), "image": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII="})
		require.NoError(t, model.DB.Create(&current).Error)
		_, err := taskVideoDelivery(t.Context(), &current, relaychannel.TaskArtifact{Key: "video", Type: "video", MimeType: "video/mp4"}, service.GetTaskArtifactStore())
		require.NoError(t, err)
		awaitTaskArtifactArchive(t, current.ID, model.TaskArchiveCompleted)
		var archived model.Task
		require.NoError(t, model.DB.First(&archived, current.ID).Error)
		require.Len(t, archived.PrivateData.ArtifactArchive.Artifacts, 2)
		for _, artifact := range archived.PrivateData.ArtifactArchive.Artifacts {
			assert.Equal(t, "oss", artifact.Backend)
			assert.NotEmpty(t, artifact.ObjectKey)
		}
	})
	for _, tc := range []struct {
		name   string
		active int
		shared bool
	}{{"coalesces-background-and-request-downloads", 1, true}, {"bounds-background-and-request-downloads", min(2, service.TaskArtifactTransferConcurrency()), false}} {
		t.Run(tc.name, func(t *testing.T) {
			// Other clients already occupy the remaining shared transfer slots.
			if !tc.shared {
				for range service.TaskArtifactTransferConcurrency() - tc.active {
					free, err := service.AcquireTaskArtifactTransfer(t.Context())
					require.NoError(t, err)
					defer free()
				}
			}
			release := make(chan struct{})
			var unblock sync.Once
			defer unblock.Do(func() { close(release) })
			blockedReleases.Store(tc.name, release)
			defer blockedReleases.Delete(tc.name)
			beforeDownloads, beforeUploads := blockedCalls.Load(), puts.Load()
			tasks := make([]*model.Task, 0, tc.active)
			for i := range tc.active {
				current := *task
				current.ID = 0
				current.TaskID = fmt.Sprintf("task_delivery_%s_%d", tc.name, i)
				current.PrivateData.ResultURL = origin.URL + "/blocked?block=" + tc.name
				current.SetData(map[string]any{"url": current.GetResultURL()})
				require.NoError(t, model.DB.Create(&current).Error)
				service.ScheduleTaskArtifactArchive(&current)
				tasks = append(tasks, &current)
			}
			startedContext, stopWaiting := context.WithTimeout(t.Context(), 5*time.Second)
			defer stopWaiting()
			for range tc.active {
				select {
				case block := <-blockedStarted:
					require.Equal(t, tc.name, block)
				case <-startedContext.Done():
					t.Fatal("background transfers did not start", startedContext.Err())
				}
			}
			waiting := *tasks[0]
			if !tc.shared {
				waiting.ID = 0
				waiting.TaskID += "_waiting"
				waiting.PrivateData.ArtifactArchive = nil
				require.NoError(t, model.DB.Create(&waiting).Error)
			}
			// A request may time out while another caller owns the transfer.
			// It must neither start another download nor cancel that caller.
			requestContext, cancelRequest := context.WithTimeout(t.Context(), 250*time.Millisecond)
			defer cancelRequest()
			_, err := taskVideoDelivery(requestContext, &waiting, relaychannel.TaskArtifact{Key: "video", Type: "video", MimeType: "video/mp4"}, service.GetTaskArtifactStore())
			require.ErrorIs(t, err, context.DeadlineExceeded)
			assert.EqualValues(t, tc.active, blockedCalls.Load()-beforeDownloads)
			unblock.Do(func() { close(release) })
			for _, current := range tasks {
				awaitTaskArtifactArchive(t, current.ID, model.TaskArchiveCompleted)
			}
			assert.EqualValues(t, tc.active, puts.Load()-beforeUploads)
		})
	}
}

func TestVideoArchiveBacklogAndRecovery(t *testing.T) {
	base := setupGenericTaskTest(t)
	configureMediaDeliveryTestOSS(t, "video/mp4")
	base.Action = constant.TaskActionTextToVideo
	base.Platform = constant.TaskPlatformVideoSpecials
	now := time.Now()
	base.FinishTime = now.Unix()
	base.PrivateData.ArtifactArchive = nil
	var ids []int64
	for i := range 80 {
		task := *base
		task.ID, task.TaskID = 0, fmt.Sprintf("video-%d", i)
		require.NoError(t, model.DB.Create(&task).Error)
		if i != 0 { // first simulates a process lost between durable completion and enqueue
			service.ScheduleTaskArtifactArchive(&task)
			require.NotNil(t, task.PrivateData.ArtifactArchive)
			assert.Equal(t, model.TaskArchivePending, task.PrivateData.ArtifactArchive.Status)
		}
		ids = append(ids, task.ID)
	}
	first, err := model.ClaimVideoArchive(t.Context(), ids[0], now.Add(-2*time.Minute), time.Minute)
	require.NoError(t, err)
	require.NotNil(t, first)
	active, err := model.ClaimVideoArchive(t.Context(), ids[0], now.Add(-90*time.Second), time.Minute)
	require.NoError(t, err)
	require.Nil(t, active)
	second, err := model.ClaimVideoArchive(t.Context(), ids[0], now, time.Minute)
	require.NoError(t, err)
	require.NotNil(t, second)
	failure := *first.PrivateData.ArtifactArchive
	failure.Status = model.TaskArchiveFailed
	updated, err := model.UpdateTaskArtifactArchive(t.Context(), first, failure)
	require.NoError(t, err)
	require.False(t, updated, "expired worker cannot overwrite a reclaimed video")

	failure = *second.PrivateData.ArtifactArchive
	failure.Status, failure.RetryAt = model.TaskArchiveFailed, now.Add(time.Minute).Unix()
	updated, err = model.UpdateTaskArtifactArchive(t.Context(), second, failure)
	require.NoError(t, err)
	require.True(t, updated)
	batch, err := model.DueVideoArchiveIDs(t.Context(), now, time.Minute)
	require.NoError(t, err)
	assert.NotContains(t, batch, ids[0])
	failure.RetryAt = now.Add(-time.Second).Unix()
	_, err = model.UpdateTaskArtifactArchive(t.Context(), second, failure)
	require.NoError(t, err)
	prev := service.ArchiveTaskArtifacts
	defer func() { service.ArchiveTaskArtifacts = prev }()
	var calls sync.Map
	started := make(chan struct{}, len(ids))
	unblock := make(chan struct{})
	service.ArchiveTaskArtifacts = func(ctx context.Context, task *model.Task, store service.TaskArtifactStore) error {
		free, err := service.AcquireTaskArtifactTransfer(ctx)
		if err != nil {
			return err
		}
		defer free()
		_, duplicate := calls.LoadOrStore(task.ID, true)
		assert.False(t, duplicate)
		started <- struct{}{}
		select {
		case <-unblock:
			return nil
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	ctx, stop := context.WithCancel(t.Context())
	var workers sync.WaitGroup
	defer func() { stop(); workers.Wait() }()
	workers.Go(func() { service.RunVideoArchiveWorker(ctx) })
	limit := service.TaskArtifactTransferConcurrency()
	deadline, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for range min(limit, len(ids)) {
		select {
		case <-started:
		case <-deadline.Done():
			t.Fatal("archive dispatcher did not fill the available transfer slots")
		}
	}
	waiting, err := model.DueVideoArchiveIDs(ctx, time.Now(), time.Minute)
	require.NoError(t, err)
	assert.Len(t, waiting, min(16, max(0, len(ids)-limit)), "excess jobs remain available in the database")
	t.Logf("%d simultaneous transfers with %d jobs", min(limit, len(ids)), len(ids))
	close(unblock)
	for _, id := range ids {
		task := awaitTaskArtifactArchive(t, id, model.TaskArchiveCompleted)
		assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), task.Status)
		_, archived := calls.Load(id)
		assert.True(t, archived)
	}
}

func TestTaskArtifactArchiveDoesNotDelayOrFailGeneration(t *testing.T) {
	setupGenericTaskTest(t)
	config := system_setting.TaskArtifactStoreConfig{Mode: "oss", OSSEndpoint: "https://oss-cn-hangzhou.aliyuncs.com", OSSBucket: "results", OSSRegion: "cn-hangzhou", OSSAccessKey: "test-access", OSSSecretKey: "test-secret", OSSPrefix: "tasks/v1", OSSPresignTTLSeconds: 900, OSSMaxBytes: 1024}
	encoded, err := common.Marshal(config)
	require.NoError(t, err)
	common.OptionMapRWMutex.Lock()
	if common.OptionMap == nil {
		common.OptionMap = map[string]string{}
	}
	previous := common.OptionMap[system_setting.TaskArtifactStoreOptionKey]
	common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = string(encoded)
	common.OptionMapRWMutex.Unlock()
	previousArchive := service.ArchiveTaskArtifacts
	t.Cleanup(func() {
		service.ArchiveTaskArtifacts = previousArchive
		common.OptionMapRWMutex.Lock()
		common.OptionMap[system_setting.TaskArtifactStoreOptionKey] = previous
		common.OptionMapRWMutex.Unlock()
	})
	for _, outcome := range []string{model.TaskArchiveCompleted, model.TaskArchiveFailed} {
		t.Run(outcome, func(t *testing.T) {
			started := make(chan *model.Task, 1)
			release := make(chan struct{})
			var unblock sync.Once
			defer unblock.Do(func() { close(release) })
			service.ArchiveTaskArtifacts = func(ctx context.Context, task *model.Task, store service.TaskArtifactStore) error {
				started <- task
				select {
				case <-release:
				case <-ctx.Done():
					return ctx.Err()
				}
				if outcome == model.TaskArchiveFailed {
					return errors.New("storage unavailable")
				}
				for i := range task.PrivateData.ImageArtifacts {
					task.PrivateData.ImageArtifacts[i].Stored = true
				}
				return nil
			}
			wire := `{"data":[{"url":"https://upstream.example/original.png"},{"b64_json":"aW1hZ2UtYnl0ZXM="}]}`
			router := gin.New()
			router.POST("/v1/images/generations", func(c *gin.Context) {
				c.Set("id", 7)
				c.Set(service.SettledQuotaContextKey, 123)
				finish := beginImageLogCapture(c)
				defer finish()
				c.Data(http.StatusOK, "application/json", []byte(wire))
			})
			server := httptest.NewServer(router)
			defer server.Close()
			client := &http.Client{Timeout: 3 * time.Second}
			response, err := client.Post(server.URL+"/v1/images/generations", "application/json", strings.NewReader(`{"model":"image-test"}`))
			require.NoError(t, err, "storage must never hold the response open")
			body, err := io.ReadAll(response.Body)
			require.NoError(t, response.Body.Close())
			require.NoError(t, err, "the HTTP body must finish before storage is released")
			assert.Equal(t, http.StatusOK, response.StatusCode)
			assert.Equal(t, wire, string(body))
			var snapshot *model.Task
			select {
			case snapshot = <-started:
			case <-time.After(3 * time.Second):
				t.Fatal("archive worker did not start")
			}
			require.Len(t, snapshot.PrivateData.ImageArtifacts, 2)
			assert.Equal(t, "data:image/png;base64,aW1hZ2UtYnl0ZXM=", snapshot.PrivateData.ImageArtifacts[1].SourceURL)
			var current model.Task
			require.NoError(t, model.DB.First(&current, snapshot.ID).Error)
			assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), current.Status)
			assert.Equal(t, 123, current.Quota)
			privateJSON, err := common.Marshal(current.PrivateData)
			require.NoError(t, err)
			assert.NotContains(t, string(privateJSON), "aW1hZ2UtYnl0ZXM=")
			current.PrivateData.PluginState = []byte(`{"revision":"newer"}`)
			require.NoError(t, model.DB.Model(&current).Update("private_data", current.PrivateData).Error)
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(http.MethodGet, "/api/task/preview/artifacts", nil)
			writeTaskArtifacts(c, &current, true)
			assert.Contains(t, recorder.Body.String(), `"archive_status":"archiving"`)
			unblock.Do(func() { close(release) })
			current = awaitTaskArtifactArchive(t, snapshot.ID, outcome)
			assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), current.Status)
			assert.Equal(t, 123, current.Quota)
			assert.Empty(t, current.FailReason)
			if outcome == model.TaskArchiveFailed {
				recorder := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(recorder)
				c.Request = httptest.NewRequest(http.MethodGet, "/content?archive=1", nil)
				c.Set("id", current.UserId)
				c.Params = gin.Params{{Key: "key", Value: current.TaskID}, {Key: "artifact_key", Value: "image-1"}}
				TaskArtifactContent(c)
				assert.Equal(t, http.StatusServiceUnavailable, recorder.Code)
				assert.Contains(t, recorder.Body.String(), "artifact_archive_failed")
			}

			assert.JSONEq(t, `{"revision":"newer"}`, string(current.PrivateData.PluginState))
			assert.Empty(t, model.GetAllUnFinishSyncTasks(100))
		})
	}
}

func awaitTaskArtifactArchive(t *testing.T, taskID int64, status string) model.Task {
	t.Helper()
	var stored model.Task
	require.EventuallyWithT(t, func(c *assert.CollectT) {
		if assert.NoError(c, model.DB.First(&stored, taskID).Error) && assert.NotNil(c, stored.PrivateData.ArtifactArchive) {
			assert.Equal(c, status, stored.PrivateData.ArtifactArchive.Status)
		}
	}, 10*time.Second, 10*time.Millisecond)
	return stored
}

func TestTaskArtifactStoreSettingsPersistWithoutReturningCredentials(t *testing.T) {
	setupGenericTaskTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}))
	t.Cleanup(func() { require.NoError(t, model.DB.Migrator().DropTable(&model.Option{})) })
	common.OptionMapRWMutex.Lock()
	previous := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() { common.OptionMapRWMutex.Lock(); common.OptionMap = previous; common.OptionMapRWMutex.Unlock() })
	for _, credentials := range []string{`,"access_key":"access-canary","secret_key":"secret-canary"`, ``} {
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Request = httptest.NewRequest(http.MethodPut, "/api/option/task_artifact_store", strings.NewReader(`{"mode":"oss","endpoint":"https://oss-cn-hangzhou.aliyuncs.com","bucket":"task-results","region":"cn-hangzhou","prefix":"tasks/v1","presign_ttl":900,"max_mb":512`+credentials+`}`))
		UpdateTaskArtifactStoreSettings(c)
		var result struct {
			Success bool
			Data    struct {
				CredentialsConfigured bool `json:"credentials_configured"`
			}
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &result))
		assert.True(t, result.Success)
		assert.True(t, result.Data.CredentialsConfigured)
		assert.NotContains(t, recorder.Body.String(), "access-canary")
		assert.NotContains(t, recorder.Body.String(), "secret-canary")
	}
	var stored model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: system_setting.TaskArtifactStoreOptionKey}).First(&stored).Error)
	assert.Contains(t, stored.Value, "secret-canary", "blank credential edits preserve the configured value")
	config := system_setting.LoadTaskArtifactStoreConfig()
	assert.Equal(t, "secret-canary", config.OSSSecretKey)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	GetOptions(c)
	assert.NotContains(t, recorder.Body.String(), system_setting.TaskArtifactStoreOptionKey)
	assert.NotContains(t, recorder.Body.String(), "secret-canary")
	assert.Error(t, model.UpdateOptionsBulk(map[string]string{system_setting.TaskArtifactStoreOptionKey: `{"mode":"oss","oss_endpoint":"https://attacker.example"}`}))
}

type r2TestTransport func(*http.Request) (*http.Response, error)

func (f r2TestTransport) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func TestR2PublicMediaLifecycle(t *testing.T) {
	task := setupGenericTaskTest(t)
	require.NoError(t, model.DB.AutoMigrate(&model.Option{}))
	t.Cleanup(func() { require.NoError(t, model.DB.Migrator().DropTable(&model.Option{})) })
	common.OptionMapRWMutex.Lock()
	oldOptions := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = oldOptions
		common.OptionMapRWMutex.Unlock()
	})
	const account = "00000000000000000000000000000000"
	const access = "11111111111111111111111111111111"
	const secret = "2222222222222222222222222222222222222222222222222222222222222222"
	const origin = "https://media.example.com"
	t.Setenv("CRYPTO_SECRET", "test-only-persistent-crypto-secret")
	t.Setenv("STOLAS_MEDIA_ORIGIN", "https://fallback.example.com")
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "upstream")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ACCESS_KEY", "legacy-access")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_SECRET_KEY", "legacy-secret")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_BUCKET", "old-results")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_REGION", "cn-hangzhou")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ENDPOINT", "https://oss-cn-hangzhou.aliyuncs.com")
	objects := map[string][]byte{}
	transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = transport })
	failRead := true
	lifetime := 15 * 24 * time.Hour
	requests := 0
	http.DefaultTransport = r2TestTransport(func(req *http.Request) (*http.Response, error) {
		requests++
		res := &http.Response{StatusCode: 200, Header: http.Header{}, Body: http.NoBody, Request: req}
		if req.URL.Host == "media.example.com" {
			assert.Empty(t, req.Header.Get("Authorization"))
			assert.Empty(t, req.URL.RawQuery)
			key := strings.TrimPrefix(req.URL.Path, "/")
			assert.True(t, strings.HasPrefix(key, "tasks/v1/"))
			if failRead {
				res.StatusCode = 403
			} else {
				res.Body = io.NopCloser(bytes.NewReader(objects[string(key)]))
			}
			return res, nil
		}
		assert.Equal(t, account+".r2.cloudflarestorage.com", req.URL.Host)
		assert.True(t, strings.HasPrefix(req.URL.Path, "/stolas-media/tasks/v1/"))
		assert.Contains(t, req.Header.Get("Authorization"), "/auto/s3/aws4_request")
		assert.Empty(t, req.Header.Get("X-Amz-Acl"))
		key := strings.TrimPrefix(req.URL.Path, "/stolas-media/")
		switch req.Method {
		case http.MethodPut:
			assert.Equal(t, "*", req.Header.Get("If-None-Match"))
			if _, exists := objects[key]; exists {
				res.StatusCode = 412
				break
			}
			data, err := io.ReadAll(req.Body)
			assert.NoError(t, err)
			assert.EqualValues(t, len(data), req.ContentLength)
			objects[key] = data
		case http.MethodHead:
			if data, exists := objects[key]; exists {
				res.ContentLength = int64(len(data))
				res.Header.Set("Content-Type", "video/mp4")
				uploaded := time.Now().UTC().Truncate(time.Second)
				res.Header.Set("Last-Modified", uploaded.Format(http.TimeFormat))
				if lifetime > 0 {
					res.Header.Set("X-Amz-Expiration", fmt.Sprintf(`expiry-date="%s", rule-id="results"`, uploaded.Add(lifetime).Format(http.TimeFormat)))
				}
			} else {
				res.StatusCode = 404
			}
		case http.MethodDelete:
			delete(objects, key)
			res.StatusCode = 204
		default:
			t.Errorf("unexpected R2 operation %s", req.Method)
		}
		return res, nil
	})
	draft := `{"mode":"r2","account_id":"` + account + `","endpoint":"https://` + account + `.r2.cloudflarestorage.com","region":"auto","bucket":"stolas-media","prefix":"tasks/v1","media_origin":"` + origin + `","access_key":"` + access + `","secret_key":"` + secret + `","presign_ttl":900,"max_mb":1}`
	settings := func(body string, probe bool) bool {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		if probe {
			c.Request = httptest.NewRequest(http.MethodPost, "/api/option/task_artifact_store/test", strings.NewReader(body))
			TestTaskArtifactStoreConnection(c)
		} else {
			c.Request = httptest.NewRequest(http.MethodPut, "/api/option/task_artifact_store", strings.NewReader(body))
			UpdateTaskArtifactStoreSettings(c)
		}
		for _, value := range []string{secret, access, "legacy-secret"} {
			assert.NotContains(t, rec.Body.String(), value)
		}
		var result struct {
			Success bool `json:"success"`
			Data    struct {
				Bucket string                `json:"bucket"`
				Mode   string                `json:"mode"`
				R2     artifactStoreSettings `json:"r2"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
		if result.Success && !probe {
			assert.Equal(t, "stolas-media", result.Data.R2.Bucket)
			assert.Equal(t, origin, result.Data.R2.MediaOrigin)
			if result.Data.Mode == "r2" {
				assert.Equal(t, "stolas-media", result.Data.Bucket)
			}
		}
		return result.Success
	}
	assert.False(t, settings(draft, false), "a public domain that cannot read objects must not become active")
	assert.Empty(t, objects, "probe cleanup also runs after failed media delivery")
	failRead = false
	for _, lifetime = range []time.Duration{0, 24 * time.Hour, 30 * 24 * time.Hour} {
		assert.False(t, settings(draft, false), "reject missing or incorrect lifecycle policy")
		assert.Empty(t, objects)
		assert.Equal(t, "upstream", system_setting.LoadTaskArtifactStoreConfig().Mode)
	}
	lifetime = 15 * 24 * time.Hour
	beforeInvalid := requests
	assert.False(t, settings(strings.Replace(draft, "stolas-media", "stolas-canvas", 1), false))
	assert.False(t, settings(strings.Replace(draft, origin, "https://public.r2.dev", 1), true))
	assert.Equal(t, beforeInvalid, requests)
	assert.True(t, settings(strings.Replace(draft, `"presign_ttl":900,`, "", 1), true), "public URLs need no signed link lifetime")
	assert.Equal(t, "upstream", system_setting.LoadTaskArtifactStoreConfig().Mode)
	require.True(t, settings(draft, false))
	// A switch of the active writer must not change older OSS retention.
	legacy := *task
	legacy.Action = constant.TaskActionTextToVideo
	legacy.FinishTime = time.Now().Add(-16 * 24 * time.Hour).Unix()
	legacy.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveCompleted}
	assert.False(t, service.TaskMediaExpired(&legacy), "pre-manifest OSS archive")
	legacy.PrivateData.ArtifactArchive.Artifacts = []model.TaskArchivedArtifact{{Backend: "oss", Type: "video", Key: "video"}}
	assert.False(t, service.TaskMediaExpired(&legacy), "archived OSS video")
	assert.True(t, service.TaskMediaDeadline(&legacy).IsZero())
	legacy.PrivateData.ArtifactArchive = nil
	assert.True(t, service.TaskMediaExpired(&legacy), "do not backfill stale upstream results into R2")
	var row model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: system_setting.TaskArtifactStoreOptionKey}).First(&row).Error)
	assert.NotContains(t, row.Value, secret)
	assert.Equal(t, "legacy-secret", system_setting.LoadTaskArtifactStoreConfig().OSSSecretKey)
	store := service.GetTaskArtifactStore()
	require.True(t, store.Enabled())
	require.Empty(t, objects)
	task.Action = constant.TaskActionTextToVideo
	task.FinishTime = time.Now().Add(-15*24*time.Hour + 5*time.Minute).Unix()
	require.NoError(t, model.DB.Save(task).Error)
	video := relaychannel.TaskArtifact{Key: "video", Type: "video", MimeType: "video/mp4"}
	ref, err := store.Persist(t.Context(), task, video, strings.NewReader("original"))
	require.NoError(t, err)
	require.NotNil(t, ref)
	again, err := store.Persist(t.Context(), task, video, strings.NewReader("replacement"))
	require.NoError(t, err)
	require.Equal(t, ref, again)
	assert.Equal(t, "original", string(objects[ref.ObjectKey]))
	archive := model.TaskArtifactArchive{Artifacts: []model.TaskArchivedArtifact{taskArchivedArtifact(video, ref)}}
	updated, err := model.UpdateTaskArtifactArchive(t.Context(), task, archive)
	require.NoError(t, err)
	require.True(t, updated)
	require.Equal(t, model.TaskArchiveCompleted, task.PrivateData.ArtifactArchive.Status)
	require.Equal(t, "r2", task.PrivateData.ArtifactArchive.Artifacts[0].Backend)
	image := &model.Task{Platform: "image", UserId: task.UserId, TaskID: "task_image"}
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
	require.NoError(t, writeStoredImages(c, image, store, []byte(`{"data":[{"b64_json":"`+testArtifactPNG+`"}]}`), nil, imageDeliveryFormat{}))
	assert.Contains(t, rec.Body.String(), origin+"/tasks/v1/")
	assert.NotContains(t, rec.Body.String(), secret)
	image.ID = 931
	imageReader, err := service.GetTaskArtifactReadStore(image, "delivery-image-1")
	require.NoError(t, err)
	saved, err := imageReader.Resolve(image, "delivery-image-1")
	require.NoError(t, err)
	require.NotNil(t, saved, "synchronous image identity survives insertion")
	_, err = store.Persist(t.Context(), image, relaychannel.TaskArtifact{Key: "too-large", Type: "image"}, strings.NewReader(strings.Repeat("a", (1<<20)+1)))
	require.Error(t, err)
	assert.Len(t, objects, 2)
	const gif = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
	for _, tc := range []struct{ name, response string }{
		{"top level URL array", `{"url":["data:image/png;base64,` + testArtifactPNG + `","caption",{"url":"data:image/gif;base64,` + gif + `"}],"input":{"url":["https://input.example/reference"]}}`},
		{"top level image URL object", `{"image_url":{"url":["data:image/png;base64,` + testArtifactPNG + `",{"url":"caption"},"data:image/gif;base64,` + gif + `"]}}`},
		{"grouped URLs", `{"data":[{"image_url":["data:image/png;base64,` + testArtifactPNG + `",{"url":"data:image/gif;base64,` + gif + `"}]}]}`},
		{"grouped Base64", `{"data":{"b64_json":["` + testArtifactPNG + `",null,"","` + gif + `"]}}`},
		{"nested image objects", `{"data":{"images":[{"b64_json":"` + testArtifactPNG + `"},{"revised_prompt":"caption"},{"b64_json":"` + gif + `"}]},"input":{"images":[{"b64_json":"ignore"}]}}`},
		{"nested image URL objects", `{"data":[{"images":[{"image_url":{"url":"data:image/png;base64,` + testArtifactPNG + `"}},{"url":"caption"},{"image_url":"data:image/gif;base64,` + gif + `"}]}]}`},
	} {
		t.Run(tc.name+" open through signed dashboard links in output order", func(t *testing.T) {
			previous := system_setting.TaskPublicAddress
			system_setting.TaskPublicAddress = "https://gateway.example"
			t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
			batch := &model.Task{TaskID: model.GenerateTaskID(), Platform: "image", UserId: task.UserId, ChannelId: task.ChannelId}
			writer := httptest.NewRecorder()
			ctx, _ := gin.CreateTestContext(writer)
			ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
			ctx.Set("id", batch.UserId)
			common.SetContextKey(ctx, constant.ContextKeyChannelId, batch.ChannelId)
			finish := beginImageLogCapture(ctx)
			require.NoError(t, writeStoredImages(ctx, batch, store, []byte(tc.response), nil, imageDeliveryFormat{}))
			finish()
			var delivered storedImageResponse
			require.NoError(t, common.Unmarshal(writer.Body.Bytes(), &delivered))
			require.Len(t, delivered.Data, 2)
			ctx, rec := imageLogReadContext("/api/task/"+batch.TaskID+"/artifacts", batch.TaskID, batch.UserId, common.RoleCommonUser)
			GetDashboardTaskArtifacts(ctx)
			var preview struct {
				Data struct {
					Artifacts []taskArtifactResponse `json:"artifacts"`
				} `json:"data"`
			}
			require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
			require.Len(t, preview.Data.Artifacts, 2)
			router := gin.New()
			router.GET("/v1/tasks/:key/artifacts/:artifact_key/content", middleware.TokenOrTaskArtifactAccessAuth("key", "artifact_key"), TaskArtifactContent)
			for i, encoded := range []string{testArtifactPNG, gif} {
				item := preview.Data.Artifacts[i]
				require.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
				reply := httptest.NewRecorder()
				router.ServeHTTP(reply, httptest.NewRequest(http.MethodGet, item.ContentURL, nil))
				require.Equal(t, http.StatusTemporaryRedirect, reply.Code)
				target := reply.Header().Get("Location")
				expectedPath, _, _ := strings.Cut(delivered.Data[i].URL, "?")
				require.True(t, strings.HasPrefix(target, expectedPath+"?"))
				require.True(t, strings.HasPrefix(target, origin+"/api/"))
				resp, err := http.Get(target)
				require.NoError(t, err)
				data, err := io.ReadAll(resp.Body)
				resp.Body.Close()
				require.NoError(t, err)
				assert.Equal(t, encoded, base64.StdEncoding.EncodeToString(data))
			}
		})
	}
	t.Run("partial media survives discarded source and missing plugin", func(t *testing.T) {
		allowPrivateTaskMediaTest(t)
		previousAddress := system_setting.TaskPublicAddress
		system_setting.TaskPublicAddress = "https://gateway.example"
		t.Cleanup(func() { system_setting.TaskPublicAddress = previousAddress })
		media := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			switch req.URL.Path {
			case "/audio-1", "/audio-2":
				w.Header().Set("Content-Type", "audio/mpeg")
				_, _ = io.WriteString(w, "ID3"+req.URL.Path)
			default:
				http.Error(w, "gone", http.StatusGone)
			}
		}))
		defer media.Close()
		channel, err := model.GetChannelById(task.ChannelId, true)
		require.NoError(t, err)
		channel.BaseURL = &media.URL
		require.NoError(t, model.DB.Save(channel).Error)
		source := `export const meta={apiVersion:1,key:"multi-media",name:"Media",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(){return [{key:"image-1",type:"image"},{key:"image-2",type:"image"},{key:"audio-1",type:"audio"},{key:"audio-2",type:"audio"}]}
export function buildContentRequest(ctx){return {url:ctx.artifactKey==="image-1"?ctx.data.image:ctx.baseUrl+"/"+ctx.artifactKey,credentialless:true,method:"GET"}}`
		_, err = jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
		require.NoError(t, err)
		t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("multi-media") })
		batch := &model.Task{TaskID: "task_mixed", Platform: "multi-media", UserId: task.UserId, ChannelId: task.ChannelId,
			Status: model.TaskStatusSuccess, FinishTime: time.Now().Unix(), PrivateData: model.TaskPrivateData{
				ResultDiscarded: true, Execution: &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "multi-media"}},
			}}
		require.NoError(t, model.DB.Create(batch).Error)
		batch.SetData(gin.H{"image": "data:image/png;base64," + testArtifactPNG})
		service.ScheduleTaskArtifactArchive(batch)
		persisted := awaitTaskArtifactArchive(t, batch.ID, model.TaskArchiveFailed)
		require.Empty(t, persisted.Data)
		require.Len(t, persisted.PrivateData.ArtifactArchive.Artifacts, 4)
		jsplugin.DefaultRegistry.Unregister("multi-media")
		ctx, rec := imageLogReadContext("/api/task/task_mixed/artifacts", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var result struct {
			Data struct {
				Status    string `json:"archive_status"`
				Artifacts []struct {
					Key    string `json:"key"`
					Status string `json:"archive_status"`
					URL    string `json:"content_url"`
					Mime   string `json:"mime_type"`
				} `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &result))
		assert.Equal(t, "partial", result.Data.Status)
		require.Len(t, result.Data.Artifacts, 4)
		for i, expected := range []string{"image-1", "image-2", "audio-1", "audio-2"} {
			item := result.Data.Artifacts[i]
			assert.Equal(t, expected, item.Key)
			assert.Contains(t, item.URL, "/artifacts/"+expected+"/content?access=")
			assert.Contains(t, item.URL, "&archive=1")
			ctx, reply := imageLogReadContext(item.URL, "", task.UserId, common.RoleCommonUser)
			ctx.Params = gin.Params{{Key: "key", Value: batch.TaskID}, {Key: "artifact_key", Value: item.Key}}
			TaskArtifactContent(ctx)
			if i == 1 {
				assert.Equal(t, "failed", item.Status)
				assert.Equal(t, http.StatusServiceUnavailable, reply.Code)
				continue
			}
			assert.Equal(t, "completed", item.Status)
			require.Equal(t, http.StatusTemporaryRedirect, reply.Code)
			key := persisted.PrivateData.ArtifactArchive.Artifacts[i].ObjectKey
			assert.True(t, strings.HasPrefix(reply.Header().Get("Location"), origin+"/api/"+base64.RawURLEncoding.EncodeToString([]byte(key))+"?"))
			if i > 1 {
				assert.Equal(t, "audio/mpeg", item.Mime)
				assert.Equal(t, "ID3/"+expected, string(objects[key]))
			}
		}
		persisted.FinishTime = time.Now().Add(-15 * 24 * time.Hour).Unix()
		assert.True(t, service.TaskMediaExpired(&persisted))
	})
	t.Run("native image receipt keeps the original keys when the middle image fails", func(t *testing.T) {
		previous := system_setting.TaskPublicAddress
		system_setting.TaskPublicAddress = "https://gateway.example"
		t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
		source := `export const meta={apiVersion:1,key:"native-batch",name:"Native batch",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(task){return task.data.map(item=>({key:item.key,type:"image",mimeType:"image/png"}))}
export function buildContentRequest(ctx){return {url:"data:image/png;base64,"+ctx.data.find(item=>item.key===ctx.artifactKey).bytes,credentialless:true,method:"GET"}}`
		_, err := jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
		require.NoError(t, err)
		t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("native-batch") })
		batch := &model.Task{TaskID: "task_native_batch", Platform: "native-batch", UserId: task.UserId, ChannelId: task.ChannelId,
			Action: "image_generation", Status: model.TaskStatusSuccess, FinishTime: time.Now().Unix(),
			PrivateData: model.TaskPrivateData{ResultDiscarded: true,
				Execution: &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "native-batch"}}}}
		require.NoError(t, model.DB.Create(batch).Error)
		batch.SetData([]gin.H{{"key": "image-2", "bytes": testArtifactPNG}, {"key": "image-3", "bytes": "bad!"}, {"key": "image-10", "bytes": testArtifactPNG}})
		reply := httptest.NewRecorder()
		ctx, _ := gin.CreateTestContext(reply)
		ctx.Request = httptest.NewRequest(http.MethodPost, "/native/generate", strings.NewReader("{}"))
		ctx.Set(imageLogTaskContextKey, batch)
		finish := beginImageLogCapture(ctx)
		presentTaskSubmission(ctx, &taskSubmissionOutcome{Result: &relay.TaskSubmitResult{}, Task: batch, RelayInfo: &relaycommon.RelayInfo{}})
		finish()
		require.Equal(t, http.StatusOK, reply.Code)
		var receipt service.PublicImageTask
		require.NoError(t, common.Unmarshal(reply.Body.Bytes(), &receipt))
		require.Len(t, receipt.Data, 2)
		var persisted model.Task
		require.NoError(t, model.DB.First(&persisted, batch.ID).Error)
		require.Empty(t, persisted.Data)
		require.Equal(t, model.TaskArchivePartial, service.TaskArtifactArchiveStatus(&persisted))
		require.Len(t, persisted.PrivateData.ImageArtifacts, 3)
		for i, key := range []string{"image-2", "image-3", "image-10"} {
			image := persisted.PrivateData.ImageArtifacts[i]
			assert.Equal(t, key, image.Key)
			assert.Empty(t, image.SourceURL)
			assert.Equal(t, i != 1, image.Stored)
		}
		jsplugin.DefaultRegistry.Unregister("native-batch")
		ctx, rec := imageLogReadContext("/api/task/task_native_batch/artifacts", batch.TaskID, batch.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var preview struct {
			Data struct {
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Len(t, preview.Data.Artifacts, 3)
		assert.Equal(t, model.TaskArchiveFailed, preview.Data.Artifacts[1].ArchiveStatus)
		for i, pos := range []int{0, 2} {
			item := preview.Data.Artifacts[pos]
			assert.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
			content, response := imageLogReadContext(item.ContentURL, "", batch.UserId, common.RoleCommonUser)
			content.Params = gin.Params{{Key: "key", Value: batch.TaskID}, {Key: "artifact_key", Value: item.Key}}
			TaskArtifactContent(content)
			require.Equal(t, http.StatusTemporaryRedirect, response.Code)
			target, _, _ := strings.Cut(receipt.Data[i].URL, "?")
			assert.True(t, strings.HasPrefix(response.Header().Get("Location"), target+"?"))
		}
	})
	t.Run("inline URL batches keep the media type of each archived image", func(t *testing.T) {
		previous := system_setting.TaskPublicAddress
		system_setting.TaskPublicAddress = "https://gateway.example"
		t.Cleanup(func() { system_setting.TaskPublicAddress = previous })
		ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", nil)
		ctx.Set("id", task.UserId)
		common.SetContextKey(ctx, constant.ContextKeyChannelId, task.ChannelId)
		finish := beginImageLogCapture(ctx)
		ctx.JSON(http.StatusOK, gin.H{"data": []any{
			"data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA",
			gin.H{"url": "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="},
		}})
		finish()
		var logged model.Task
		require.NoError(t, model.DB.Where("platform = ?", "image").Last(&logged).Error)
		logged = awaitTaskArtifactArchive(t, logged.ID, model.TaskArchiveCompleted)
		ctx, rec := imageLogReadContext("/api/task/"+logged.TaskID+"/artifacts", logged.TaskID, logged.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var preview struct {
			Data struct {
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Len(t, preview.Data.Artifacts, 2)
		for i, mime := range []string{"image/webp", "image/gif"} {
			item := preview.Data.Artifacts[i]
			assert.Equal(t, mime, item.MimeType)
			assert.Equal(t, model.TaskArchiveCompleted, item.ArchiveStatus)
			assert.Contains(t, item.ContentURL, fmt.Sprintf("/artifacts/image-%d/content?", i+1))
			assert.Empty(t, logged.PrivateData.ImageArtifacts[i].SourceURL)
		}
	})
	t.Run("async image preview retains successful siblings in order", func(t *testing.T) {
		previousAddress := system_setting.TaskPublicAddress
		system_setting.TaskPublicAddress = "https://gateway.example"
		t.Cleanup(func() { system_setting.TaskPublicAddress = previousAddress })
		require.NoError(t, model.DB.AutoMigrate(&model.Token{}))
		t.Cleanup(func() { require.NoError(t, model.DB.Migrator().DropTable(&model.Token{})) })
		token := &model.Token{UserId: task.UserId, Key: "async-preview-token", Status: common.TokenStatusEnabled, ExpiredTime: -1}
		require.NoError(t, model.DB.Create(token).Error)
		batch := &model.Task{TaskID: "task_three_images", Platform: constant.TaskPlatformAsyncImage, UserId: task.UserId,
			Action: asyncImageAction, Status: model.TaskStatusInProgress,
			PrivateData: model.TaskPrivateData{TokenId: token.Id, ImageRequestMode: "asynchronous"}}
		require.NoError(t, model.DB.Create(batch).Error)
		processAsyncImageTaskWithHandler(t.Context(), batch, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_, _ = io.WriteString(w, `{"data":[{"b64_json":"`+testArtifactPNG+`"},{"b64_json":"bad!"},{"b64_json":"R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="}]}`)
		}))
		var persisted model.Task
		require.NoError(t, model.DB.First(&persisted, batch.ID).Error)
		require.Equal(t, model.TaskStatus(model.TaskStatusSuccess), persisted.Status)
		require.Equal(t, model.TaskArchivePartial, service.TaskArtifactArchiveStatus(&persisted))
		require.Len(t, persisted.PrivateData.ImageArtifacts, 3)
		for _, image := range persisted.PrivateData.ImageArtifacts {
			assert.Empty(t, image.SourceURL)
		}
		ctx, rec := imageLogReadContext("/api/task/task_three_images/artifacts", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var preview struct {
			Data struct {
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Len(t, preview.Data.Artifacts, 3)
		for i, expected := range []string{"completed", "failed", "completed"} {
			assert.Equal(t, expected, preview.Data.Artifacts[i].ArchiveStatus)
			assert.Equal(t, fmt.Sprintf("image-%d", i+1), preview.Data.Artifacts[i].Key)
		}
		ctx, rec = imageLogReadContext("/v1/images/tasks/task_three_images", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetAsyncImageTask(ctx)
		var response asyncImageTaskResponse
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &response))
		require.Equal(t, "completed", response.Status)
		require.Len(t, response.Data, 2)
		for i, position := range []int{0, 2} {
			key := persisted.PrivateData.ArtifactArchive.Artifacts[position].ObjectKey
			assert.True(t, strings.HasPrefix(response.Data[i].URL, origin+"/api/"+base64.RawURLEncoding.EncodeToString([]byte(key))+"?"))
		}
	})
	t.Run("settled plugin keeps partial preview even if dashboard opened before delivery", func(t *testing.T) {
		previousAddress := system_setting.TaskPublicAddress
		system_setting.TaskPublicAddress = "https://gateway.example"
		t.Cleanup(func() { system_setting.TaskPublicAddress = previousAddress })
		batch := &model.Task{
			TaskID: "task_plugin_preview", Platform: "image-plugin", Action: "image_generation",
			UserId: task.UserId, Status: model.TaskStatusSuccess, FinishTime: time.Now().Unix(),
			PrivateData: model.TaskPrivateData{ResultDiscarded: true,
				Execution: &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: "image-plugin"}}},
		}
		require.NoError(t, model.DB.Create(batch).Error)
		// An early dashboard read must not claim the archive before the
		// response observer has seen the in-memory result.
		ctx, rec := imageLogReadContext("/api/task/task_plugin_preview/artifacts", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var early model.Task
		require.NoError(t, model.DB.First(&early, batch.ID).Error)
		assert.Nil(t, early.PrivateData.ArtifactArchive)

		writer := httptest.NewRecorder()
		ctx, _ = gin.CreateTestContext(writer)
		ctx.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", strings.NewReader("{}"))
		ctx.Set(imageLogTaskContextKey, batch)
		finish := beginImageLogCapture(ctx)
		body := []byte(`{"data":[{"b64_json":"` + testArtifactPNG + `"},{"b64_json":"bad!"},{"b64_json":"` + testArtifactPNG + `"}]}`)
		err := writeStoredImages(ctx, batch, store, body, nil, imageDeliveryFormat{})
		assert.ErrorIs(t, err, errImageDelivery)
		assert.False(t, ctx.Writer.Written(), "synchronous API must not publish a partial response")
		ctx.JSON(http.StatusBadGateway, gin.H{"error": "image_delivery_failed"})
		finish()
		ctx, rec = imageLogReadContext("/api/task/task_plugin_preview/artifacts", batch.TaskID, task.UserId, common.RoleCommonUser)
		GetDashboardTaskArtifacts(ctx)
		var preview struct {
			Data struct {
				Status    string                 `json:"archive_status"`
				Artifacts []taskArtifactResponse `json:"artifacts"`
			} `json:"data"`
		}
		require.NoError(t, common.Unmarshal(rec.Body.Bytes(), &preview))
		require.Equal(t, model.TaskArchivePartial, preview.Data.Status)
		require.Len(t, preview.Data.Artifacts, 3)
		for i, status := range []string{"completed", "failed", "completed"} {
			item := preview.Data.Artifacts[i]
			assert.Equal(t, status, item.ArchiveStatus)
			assert.Equal(t, fmt.Sprintf("delivery-image-%d", i+1), item.Key)
		}
	})
	// An immediate plugin result already has a task row before the response
	// writer stores its bytes. Reopening it must still use that exact object.
	immediate := &model.Task{
		TaskID: "task_immediate", Platform: "image-plugin", Action: "image_generation",
		UserId: task.UserId, Status: model.TaskStatusSuccess, FinishTime: time.Now().Unix(),
		PrivateData: model.TaskPrivateData{ResultDiscarded: true},
	}
	require.NoError(t, model.DB.Create(immediate).Error)
	c, _ = gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/images/generations", strings.NewReader("{}"))
	c.Set(imageLogTaskContextKey, immediate)
	finish := beginImageLogCapture(c)
	require.NoError(t, writeStoredImages(c, immediate, store, []byte(`{"data":[{"b64_json":"`+testArtifactPNG+`"}]}`), nil, imageDeliveryFormat{}))
	finish()
	require.True(t, settings(`{"mode":"upstream","max_mb":1}`, false))
	var logged model.Task
	require.NoError(t, model.DB.First(&logged, immediate.ID).Error)
	assert.True(t, service.TaskUsesR2(&logged))
	assert.True(t, service.TaskUsesStoredDelivery(&logged))
	assert.Empty(t, logged.Data)
	assert.Equal(t, model.TaskArchiveCompleted, service.TaskArtifactArchiveStatus(&logged))
	reader, err := service.GetTaskArtifactReadStore(task, "video")
	require.NoError(t, err)
	assert.False(t, reader.Enabled())
	for _, method := range []string{http.MethodGet, http.MethodHead} {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(method, "/content", nil)
		require.NoError(t, reader.Serve(c, task, ref))
		require.Equal(t, 307, rec.Code)
		location := rec.Header().Get("Location")
		assert.Equal(t, origin+"/"+ref.ObjectKey, location)
		assert.NotContains(t, location, "?")
	}
	foreign := *task
	foreign.UserId++
	_, err = service.GetTaskArtifactReadStore(&foreign, "video")
	require.Error(t, err)
	task.FinishTime = time.Now().Add(-15 * 24 * time.Hour).Unix()
	task.PrivateData.ArkVideoID = "past-ark"
	task.SetData(map[string]any{"url": "https://vendor.example/expired-video"})
	task.PrivateData.Response = &model.TaskResponseSnapshot{Body: task.Data}
	require.NoError(t, model.DB.Save(task).Error)
	before := requests
	assert.Equal(t, model.TaskArchiveExpired, service.TaskArtifactArchiveStatus(task))
	expiredImage := *task
	expiredImage.Action = "image_generation"
	imageReceipt, err := service.BuildPublicImageTask(t.Context(), &expiredImage)
	require.NoError(t, err)
	assert.Empty(t, imageReceipt.Data)
	assert.Equal(t, string(model.TaskStatusSuccess), imageReceipt.Status)
	legacy.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveExpired}
	assert.True(t, service.TaskMediaExpired(&legacy), "an expired, unarchived job must remain expired after switching providers")
	assert.True(t, service.TaskUsesStoredDelivery(&legacy))
	for _, path := range []string{"/api/task/response", "/api/task/response?source=upstream_result"} {
		ctx, reply := imageLogReadContext(path, task.TaskID, task.UserId, common.RoleAdminUser)
		GetDashboardTaskResponse(ctx)
		assert.NotContains(t, reply.Body.String(), "vendor.example")
		assert.Contains(t, reply.Body.String(), `"recorded":false`)
	}
	assert.Empty(t, tasksToDto([]*model.Task{task}, false, common.RoleAdminUser)[0].Data)
	legacy.PrivateData.ArtifactArchive = &model.TaskArtifactArchive{Status: model.TaskArchiveCompleted, Artifacts: []model.TaskArchivedArtifact{{Backend: "oss", Type: "video", Key: "video"}}}
	assert.False(t, service.TaskMediaExpired(&legacy))
	_, err = store.Resolve(task, "video")
	require.ErrorIs(t, err, service.ErrTaskMediaExpired)
	_, err = store.Persist(t.Context(), task, video, strings.NewReader("expired"))
	require.ErrorIs(t, err, service.ErrTaskMediaExpired)
	for _, route := range []string{"artifact", "video", "dashboard", "anonymous"} {
		rec := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(rec)
		c.Request = httptest.NewRequest(http.MethodGet, "/content?archive=1", nil)
		c.Set("id", task.UserId)
		c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "task_id", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
		switch route {
		case "anonymous":
			c.Set(middleware.TaskArtifactAccessContextKey, true)
			TaskArtifactContent(c)
			assert.Equal(t, http.StatusNotFound, rec.Code)
			assert.NotContains(t, rec.Body.String(), "expired")
			continue
		case "artifact":
			TaskArtifactContent(c)
		case "video":
			VideoProxy(c)
		case "dashboard":
			writeTaskArtifacts(c, task, true)
			assert.Contains(t, rec.Body.String(), `"archive_status":"expired"`)
			assert.NotContains(t, rec.Body.String(), "content_url")
			continue
		}
		assert.Equal(t, http.StatusGone, rec.Code, route)
	}
	assert.Equal(t, before, requests, "expired media cannot trigger reads, backfill or an upstream proxy")
}

func TestTaskMediaFailuresKeepSafeInternalDiagnostics(t *testing.T) {
	require.NoError(t, i18n.Init())
	configureMediaDeliveryTestOSS(t, "video/mp4")
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusForbidden) }))
	defer upstream.Close()
	var logs bytes.Buffer
	previous := gin.DefaultErrorWriter
	gin.DefaultErrorWriter = &logs
	t.Cleanup(func() { gin.DefaultErrorWriter = previous })
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+task.TaskID+"/artifacts/video/content?access=private-access", nil)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{URL: upstream.URL + "/video?signature=private-signature", Method: http.MethodGet, Credentialless: true})
	require.Error(t, err)
	writeTaskMediaProxyError(c, err)
	assert.Contains(t, logs.String(), "stage=media_download")
	assert.Contains(t, logs.String(), "http=403")
	assert.Contains(t, logs.String(), "task_generic")
	assert.NotContains(t, logs.String(), "private-signature")
	assert.NotContains(t, logs.String(), "private-access")
	assert.NotContains(t, logs.String(), upstream.URL)

	c, _ = gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "/content?access=private-access", nil)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
	middleware.TokenOrTaskArtifactAccessAuth("key", "artifact_key")(c)
	assert.Contains(t, logs.String(), "stage=access_signature")

	task.Platform = "missing-diagnostics-plugin"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{Key: string(task.Platform)}}
	require.NoError(t, model.DB.Save(task).Error)
	c, _ = gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "/content?access=private-access", nil)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
	c.Set("id", task.UserId)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	TaskArtifactContent(c)
	assert.Contains(t, logs.String(), "stage=projection")

	query := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusBadGateway) }))
	defer query.Close()
	source := `export const meta={apiVersion:1,key:"diagnostics-regression",name:"Diagnostics",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}} export function buildQueryRequest(){return {}} export function parseTaskResult(){return {status:"SUCCESS"}}
export function listArtifacts(){return [{key:"video",type:"video"}]}
export function buildContentRequest(ctx){utils.fetch({url:ctx.baseUrl+"/query?signature=private-signature",headers:{Authorization:"Bearer channel-canary"}});throw new Error(ctx.baseUrl+"/query?signature=private-signature")}`
	_, err = jsplugin.DefaultRegistry.RegisterFactory(source, jsplugin.Options{})
	require.NoError(t, err)
	t.Cleanup(func() { jsplugin.DefaultRegistry.Unregister("diagnostics-regression") })
	channel, err := model.GetChannelById(task.ChannelId, true)
	require.NoError(t, err)
	channel.BaseURL = &query.URL
	require.NoError(t, model.DB.Save(channel).Error)
	task.Platform = "diagnostics-regression"
	task.PrivateData.Execution.TaskPlugin.Key = string(task.Platform)
	require.NoError(t, model.DB.Save(task).Error)
	c, _ = gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "/content?access=private-access", nil)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
	c.Set("id", task.UserId)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	TaskArtifactContent(c)
	assert.Contains(t, logs.String(), "stage=refresh_query http=502")
	assert.NotContains(t, logs.String(), "private-signature")
	assert.NotContains(t, logs.String(), "private-access")
	assert.NotContains(t, logs.String(), "channel-canary")
	assert.NotContains(t, logs.String(), query.URL)
}

func setupGenericTaskTest(t *testing.T) *model.Task {
	t.Helper()
	originalDB := model.DB
	previousRedisEnabled := common.RedisEnabled
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	common.RedisEnabled = false
	// The dialect harness lets the same fixture run against MySQL and
	// PostgreSQL when TEST_TASK_DB_DIALECT selects them; SQLite stays the default.
	database, dialect := openTaskDialectDatabase(t, &model.Task{}, &model.Channel{}, &model.User{})
	model.DB = database
	common.SetDatabaseTypes(dialect, previousLog)
	t.Cleanup(func() {
		model.DB = originalDB
		common.RedisEnabled = previousRedisEnabled
		common.SetDatabaseTypes(previousMain, previousLog)
	})

	require.NoError(t, database.Create(&model.User{
		Id: 7, Username: "artifact-owner", Status: common.UserStatusEnabled,
		Role: common.RoleCommonUser, Group: "default",
	}).Error)
	baseURL := "https://example.com"
	require.NoError(t, database.Create(&model.Channel{
		Id: 1, Name: "artifact", Key: "key", BaseURL: &baseURL, Status: common.ChannelStatusEnabled,
	}).Error)
	task := &model.Task{
		TaskID: "task_generic", Platform: "document", UserId: 7, ChannelId: 1,
		Status: model.TaskStatusSuccess, Progress: "100%", SubmitTime: 10, FinishTime: 20,
	}
	require.NoError(t, database.Create(task).Error)
	return task
}

func allowPrivateTaskMediaTest(t *testing.T) {
	t.Helper()
	originalFetchSetting := *system_setting.GetFetchSetting()
	system_setting.GetFetchSetting().EnableSSRFProtection = true
	system_setting.GetFetchSetting().AllowPrivateIp = true
	system_setting.GetFetchSetting().AllowedPorts = []string{"1-65535"}
	t.Cleanup(func() { *system_setting.GetFetchSetting() = originalFetchSetting })
	service.InitHttpClient()
}

func TestDashboardTaskClientRequestUsesOwnershipAndNeverFallsBackToResults(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.SetData(map[string]any{"prompt": "upstream-result-canary"})
	require.NoError(t, model.DB.Save(task).Error)
	for _, recorded := range []bool{false, true} {
		if recorded {
			task.PrivateData.ClientRequest = &model.TaskClientRequestSnapshot{Method: "POST", Path: "/v1/videos", ContentType: "application/json", BodyKind: "json", Body: []byte(`{"prompt":"original-client","seed":0}`)}
			task.PrivateData.Key = "channel-key-canary"
			require.NoError(t, model.DB.Save(task).Error)
		}
		for _, viewer := range []struct {
			name               string
			user, role, status int
		}{
			{"owner", 7, common.RoleCommonUser, 200}, {"other user", 8, common.RoleCommonUser, 404}, {"admin", 8, common.RoleAdminUser, 200},
		} {
			t.Run(fmt.Sprintf("recorded=%t/%s", recorded, viewer.name), func(t *testing.T) {
				recorder := httptest.NewRecorder()
				c, _ := gin.CreateTestContext(recorder)
				c.Request = httptest.NewRequest(http.MethodGet, "/api/task/"+task.TaskID+"/request", nil)
				c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
				c.Set("id", viewer.user)
				c.Set("role", viewer.role)
				GetDashboardTaskClientRequest(c)
				assert.Equal(t, viewer.status, recorder.Code)
				assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
				assert.NotContains(t, recorder.Body.String(), "channel-key-canary")
				assert.NotContains(t, recorder.Body.String(), "upstream-result-canary")
				if viewer.status == 200 {
					var result struct {
						Data struct {
							Recorded bool
							Snapshot *model.TaskClientRequestSnapshot
						}
					}
					require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &result))
					assert.Equal(t, recorded, result.Data.Recorded)
					if recorded {
						require.NotNil(t, result.Data.Snapshot)
						assert.JSONEq(t, `{"prompt":"original-client","seed":0}`, string(result.Data.Snapshot.Body))
					} else {
						assert.Nil(t, result.Data.Snapshot)
					}
				}
			})
		}
	}
	list := tasksToDto([]*model.Task{task}, false, common.RoleRootUser)
	encoded, err := common.Marshal(list)
	require.NoError(t, err)
	assert.NotContains(t, string(encoded), "original-client")
	assert.NotContains(t, string(encoded), "client_request")
}

func TestTaskClientRequestSurvivesRealPollingAndDatabaseRoundTrip(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Status = model.TaskStatusSubmitted
	task.Progress = "0%"
	task.PrivateData.ClientRequest = &model.TaskClientRequestSnapshot{Method: "POST", Path: "/v1/videos", ContentType: "application/json", BodyKind: "json", Body: []byte(`{"prompt":"client-before-conversion","seed":0}`)}
	task.PrivateData.Response = &model.TaskResponseSnapshot{StatusCode: 202, ContentType: "application/json", BodyKind: "json", Body: []byte(`{"id":"client-task","status":"queued"}`)}
	require.NoError(t, model.DB.Save(task).Error)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"status":"running","prompt":"upstream-result"}`)
	}))
	defer server.Close()
	plugin, err := jsplugin.CompilePlugin(`export const meta={apiVersion:1,key:"snapshot-poll",name:"Snapshot",version:"1.0.0",author:{name:"Test"},models:["m"],fetchMode:"per_task"};
export function buildSubmitRequest(){return {}} export function parseSubmitResponse(){return {taskId:"vendor"}}
export function buildQueryRequest(ctx){return {url:ctx.baseUrl+"/query",method:"GET"}}
export function parseTaskResult(){return {status:"IN_PROGRESS",progress:"35%",state:{round:2}}}`, jsplugin.Options{})
	require.NoError(t, err)
	oldFactory := service.GetTaskAdaptorFunc
	service.GetTaskAdaptorFunc = func(constant.TaskPlatform) service.TaskPollingAdaptor { return taskjsplugin.New(plugin) }
	t.Cleanup(func() { service.GetTaskAdaptorFunc = oldFactory })
	channel, err := model.GetChannelById(task.ChannelId, true)
	require.NoError(t, err)
	channel.BaseURL = &server.URL
	require.NoError(t, model.DB.Save(channel).Error)
	require.NoError(t, service.UpdateVideoTasks(t.Context(), task.Platform, map[int][]string{task.ChannelId: {task.TaskID}}, map[string]*model.Task{task.TaskID: task}))
	var reloaded model.Task
	require.NoError(t, model.DB.First(&reloaded, task.ID).Error)
	assert.Equal(t, model.TaskStatus(model.TaskStatusInProgress), reloaded.Status)
	assert.Contains(t, string(reloaded.Data), "upstream-result")
	require.NotNil(t, reloaded.PrivateData.ClientRequest)
	assert.JSONEq(t, `{"prompt":"client-before-conversion","seed":0}`, string(reloaded.PrivateData.ClientRequest.Body))
	assert.JSONEq(t, `{"round":2}`, string(reloaded.PrivateData.PluginState))
	require.NotNil(t, reloaded.PrivateData.Response)
	assert.JSONEq(t, `{"id":"client-task","status":"queued"}`, string(reloaded.PrivateData.Response.Body))
	// No SQL schema change is introduced. Both legacy rows and the additional
	// private JSON member must survive repeated startup migrations unchanged.
	require.NoError(t, model.DB.AutoMigrate(&model.Task{}))
	require.NoError(t, model.DB.AutoMigrate(&model.Task{}))
	reloaded = model.Task{}
	require.NoError(t, model.DB.First(&reloaded, task.ID).Error)
	require.NotNil(t, reloaded.PrivateData.ClientRequest)
	assert.JSONEq(t, `{"prompt":"client-before-conversion","seed":0}`, string(reloaded.PrivateData.ClientRequest.Body))
}

func TestGetTaskDoesNotProjectArtifacts(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.FailReason = "https://stale-upstream.invalid/video.mp4"
	task.PrivateData = model.TaskPrivateData{
		ResultURL: "https://private-upstream.invalid/video.mp4",
		Execution: &model.TaskExecutionSnapshot{
			TaskPlugin: &model.TaskPluginSnapshot{Key: "missing-plugin", Name: "Missing"},
		},
	}
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", 7)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+task.TaskID, nil)

	GetTask(c)

	assert.Equal(t, http.StatusOK, recorder.Code)
	var response map[string]any
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.Equal(t, task.TaskID, response["task_id"])
	assert.NotContains(t, response, "artifacts")
	assert.NotContains(t, recorder.Body.String(), "upstream.invalid")
}

func TestGetTaskArtifactsReturnsEmptyForLegacyTask(t *testing.T) {
	task := setupGenericTaskTest(t)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "key", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/"+task.TaskID+"/artifacts", nil)

	GetTaskArtifacts(c)

	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
	var response struct {
		TaskID    string                 `json:"task_id"`
		Artifacts []taskArtifactResponse `json:"artifacts"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.Equal(t, task.TaskID, response.TaskID)
	assert.Empty(t, response.Artifacts)
}

func TestTaskArtifactAuthorizationKeepsForeignTasksHidden(t *testing.T) {
	task := setupGenericTaskTest(t)

	commonUser, _ := gin.CreateTestContext(httptest.NewRecorder())
	commonUser.Set("id", 8)
	commonUser.Set("role", common.RoleCommonUser)
	_, exists, err := getTaskForArtifactRequest(commonUser, task.TaskID)
	require.NoError(t, err)
	assert.False(t, exists)

	admin, _ := gin.CreateTestContext(httptest.NewRecorder())
	admin.Set("id", 8)
	admin.Set("role", common.RoleAdminUser)
	found, exists, err := getTaskForArtifactRequest(admin, task.TaskID)
	require.NoError(t, err)
	require.True(t, exists)
	assert.Equal(t, task.TaskID, found.TaskID)

	apiToken, _ := gin.CreateTestContext(httptest.NewRecorder())
	apiToken.Set("id", 8)
	apiToken.Set("role", common.RoleRootUser)
	apiToken.Set("token_id", 99)
	_, exists, err = getTaskForArtifactRequest(apiToken, task.TaskID)
	require.NoError(t, err)
	assert.False(t, exists)
}

func TestDashboardTaskArtifactsReturnsLegacyCapabilityWithoutUpstreamURL(t *testing.T) {
	task := setupGenericTaskTest(t)
	previousSecret := common.CryptoSecret
	previousPublicAddress := system_setting.TaskPublicAddress
	common.CryptoSecret = "controller-task-artifact-access-secret"
	system_setting.TaskPublicAddress = "https://gateway.example/prefix"
	t.Cleanup(func() {
		common.CryptoSecret = previousSecret
		system_setting.TaskPublicAddress = previousPublicAddress
	})
	task.Action = constant.TaskActionTextToVideo
	task.FailReason = "https://upstream.invalid/private-video.mp4?signature=secret"
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Set("role", common.RoleCommonUser)
	c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/api/task/"+task.TaskID+"/artifacts", nil)

	GetDashboardTaskArtifacts(c)

	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
	var response struct {
		Success bool `json:"success"`
		Data    struct {
			Artifacts        []taskArtifactResponse `json:"artifacts"`
			LegacyContentURL string                 `json:"legacy_content_url"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.True(t, response.Success)
	assert.Empty(t, response.Data.Artifacts)
	contentURL, err := url.Parse(response.Data.LegacyContentURL)
	require.NoError(t, err)
	assert.Equal(t, "/prefix/v1/tasks/"+task.TaskID+"/artifacts/video/content", contentURL.Path)
	assert.True(t, service.VerifyTaskArtifactAccess(
		contentURL.Query().Get(service.TaskArtifactAccessQueryParameter),
		task.TaskID,
		"video",
	))
	assert.NotContains(t, recorder.Body.String(), "upstream.invalid")
	assert.NotContains(t, recorder.Body.String(), "signature=secret")
}

// Task lists no longer carry the persisted snapshot, so the dashboard reads a
// legacy Suno task's playable clips from the artifacts endpoint instead.
func TestDashboardTaskArtifactsProjectsLegacySunoAudioClips(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Platform = constant.TaskPlatformSuno
	task.Action = "MUSIC"
	task.Data = []byte(`[{"id":"clip-1","title":"Song","audio_url":"https://cdn.example/a.mp3","metadata":{"tags":"pop","duration":30},"lyric":"private"},{"id":"clip-2","title":"No audio"}]`)
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Set("role", common.RoleCommonUser)
	c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/api/task/"+task.TaskID+"/artifacts", nil)

	GetDashboardTaskArtifacts(c)

	assert.Equal(t, http.StatusOK, recorder.Code)
	var response struct {
		Success bool `json:"success"`
		Data    struct {
			Artifacts        []taskArtifactResponse `json:"artifacts"`
			LegacyAudioClips []map[string]any       `json:"legacy_audio_clips"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response))
	assert.True(t, response.Success)
	assert.Empty(t, response.Data.Artifacts)
	require.Len(t, response.Data.LegacyAudioClips, 1)
	assert.Equal(t, "https://cdn.example/a.mp3", response.Data.LegacyAudioClips[0]["audio_url"])
	assert.Equal(t, "Song", response.Data.LegacyAudioClips[0]["title"])
	assert.NotContains(t, recorder.Body.String(), "private")
}

// Task lists omit the data column; the API DTO keeps the key as null so shape
// checks survive while the payload no longer travels with every row.
func TestTaskListsOmitPersistedSnapshot(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Data = []byte(`{"data":[{"url":"https://cdn.example/a.png"}]}`)
	require.NoError(t, model.DB.Save(task).Error)

	userTasks := model.TaskGetAllUserTask(task.UserId, 0, 10, model.SyncTaskQueryParams{})
	require.Len(t, userTasks, 1)
	assert.Empty(t, userTasks[0].Data)
	adminTasks := model.TaskGetAllTasks(0, 10, model.SyncTaskQueryParams{})
	require.Len(t, adminTasks, 1)
	assert.Empty(t, adminTasks[0].Data)
	assert.Equal(t, task.TaskID, adminTasks[0].TaskID)

	encoded, err := common.Marshal(tasksToDto(adminTasks, false, common.RoleAdminUser)[0])
	require.NoError(t, err)
	assert.Contains(t, string(encoded), `"data":null`)
	assert.NotContains(t, string(encoded), `"result_discarded"`)

	adminTasks[0].PrivateData.ResultDiscarded = true
	encoded, err = common.Marshal(tasksToDto(adminTasks, false, common.RoleAdminUser)[0])
	require.NoError(t, err)
	assert.Contains(t, string(encoded), `"result_discarded":true`, "task lists tell the UI that an inline result was not retained")

	stored, exists, err := model.GetByTaskId(task.UserId, task.TaskID)
	require.NoError(t, err)
	require.True(t, exists)
	assert.JSONEq(t, string(task.Data), string(stored.Data), "single-task lookups keep the snapshot")
}

func TestTaskArtifactAccessRequiresActiveOwner(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Action = constant.TaskActionTextToVideo
	task.FailReason = "https://upstream.invalid/private-video.mp4"
	require.NoError(t, model.DB.Save(task).Error)
	require.NoError(t, model.DB.Model(&model.User{}).
		Where("id = ?", task.UserId).
		Update("status", common.UserStatusDisabled).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	c.Params = gin.Params{
		{Key: "key", Value: task.TaskID},
		{Key: "artifact_key", Value: "video"},
	}
	c.Request = httptest.NewRequest(
		http.MethodGet,
		"/v1/tasks/"+task.TaskID+"/artifacts/video/content",
		nil,
	)

	TaskArtifactContent(c)

	assert.Equal(t, http.StatusNotFound, recorder.Code)
	assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
}

func TestTaskArtifactAccessRejectsAmbiguousHistoricalTaskID(t *testing.T) {
	task := setupGenericTaskTest(t)
	task.Action = constant.TaskActionTextToVideo
	task.FailReason = "https://first-upstream.invalid/video.mp4"
	require.NoError(t, model.DB.Save(task).Error)
	require.NoError(t, model.DB.Create(&model.User{
		Id: 8, Username: "other-artifact-owner", Status: common.UserStatusEnabled,
		Role: common.RoleCommonUser, Group: "default", AffCode: "artifact-owner-8",
	}).Error)
	require.NoError(t, model.DB.Create(&model.Task{
		TaskID: task.TaskID, Platform: task.Platform, UserId: 8, ChannelId: task.ChannelId,
		Action: constant.TaskActionTextToVideo, Status: model.TaskStatusSuccess,
		FailReason: "https://second-upstream.invalid/video.mp4",
	}).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	c.Params = gin.Params{
		{Key: "key", Value: task.TaskID},
		{Key: "artifact_key", Value: "video"},
	}
	c.Request = httptest.NewRequest(
		http.MethodGet,
		"/v1/tasks/"+task.TaskID+"/artifacts/video/content",
		nil,
	)

	TaskArtifactContent(c)

	assert.Equal(t, http.StatusNotFound, recorder.Code)
	assert.NotContains(t, recorder.Body.String(), "upstream.invalid")
}

func TestLegacyVideoArtifactContentSignsStoredResult(t *testing.T) {
	task := setupGenericTaskTest(t)
	ossURL := configureMediaDeliveryTestOSS(t, "video/mp4")
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Empty(t, r.Header.Get("Range"))
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write([]byte("data"))
	}))
	defer upstream.Close()
	allowPrivateTaskMediaTest(t)

	task.Action = constant.TaskActionTextToVideo
	task.PrivateData.ResultURL = upstream.URL
	task.FailReason = "https://stale.invalid/legacy-fallback.mp4"
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set(middleware.TaskArtifactAccessContextKey, true)
	c.Params = gin.Params{
		{Key: "key", Value: task.TaskID},
		{Key: "artifact_key", Value: "video"},
	}
	c.Request = httptest.NewRequest(
		http.MethodGet,
		"/v1/tasks/"+task.TaskID+"/artifacts/video/content",
		nil,
	)
	c.Request.Header.Set("Range", "bytes=0-3")

	TaskArtifactContent(c)

	assert.Equal(t, http.StatusTemporaryRedirect, recorder.Code)
	assert.Contains(t, recorder.Header().Get("Location"), ossURL)
	assert.Contains(t, recorder.Header().Get("Location"), "x-oss-signature=")
	assert.Empty(t, recorder.Body.String())
}

func TestMisconfiguredArtifactStoreFallsBackThroughGatewayVideoProxy(t *testing.T) {
	require.NoError(t, i18n.Init())
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "oss")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ENDPOINT", "")
	task := setupGenericTaskTest(t)
	var upstreamCalls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upstreamCalls.Add(1)
		assert.Equal(t, "provider-key", r.Header.Get("x-goog-api-key"))
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = io.WriteString(w, "video-content")
	}))
	defer upstream.Close()
	allowPrivateTaskMediaTest(t)
	previousMemoryCache := common.MemoryCacheEnabled
	common.MemoryCacheEnabled = false
	t.Cleanup(func() { common.MemoryCacheEnabled = previousMemoryCache })

	require.NoError(t, model.DB.Model(&model.Channel{}).Where("id = ?", task.ChannelId).Updates(map[string]any{
		"type":            constant.ChannelTypeGemini,
		"key":             "provider-key",
		"base_url":        upstream.URL,
		"header_override": `{"X-API-Key":"{api_key}","Host":"ignored.example"}`,
	}).Error)
	task.Platform = constant.TaskPlatform("google")
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{
		Key: "google", Name: "Google Veo (Gemini API)", Version: "1.0.0", APIVersion: 1,
	}}
	task.SetData(map[string]any{"response": map[string]any{
		"generateVideoResponse": map[string]any{
			"generatedSamples": []any{map[string]any{"video": map[string]any{"uri": upstream.URL}}},
		},
	}})
	require.NoError(t, model.DB.Save(task).Error)
	require.False(t, service.GetTaskArtifactStore().Enabled())

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/videos/"+task.TaskID+"/content", nil)
	c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
	c.Request.Header.Set("Range", "bytes=0-13")

	VideoProxy(c)

	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Empty(t, recorder.Header().Get("Location"))
	assert.NotContains(t, recorder.Body.String(), upstream.URL)
	assert.Equal(t, "video-content", recorder.Body.String())
	assert.EqualValues(t, 1, upstreamCalls.Load())
}

func TestVideoTaskQueryReturnsCompletedReceiptWhenOSSDeliveryFails(t *testing.T) {
	require.NoError(t, i18n.Init())
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "oss")
	t.Setenv("TASK_ARTIFACT_STORE_OSS_ENDPOINT", "")
	task := setupGenericTaskTest(t)
	task.Action = constant.TaskActionTextToVideo
	task.PrivateData.ResultURL = "https://cdn.example/video.mp4?signature=private"
	task.SetData(map[string]any{"status": "done", "video_url": task.GetResultURL()})
	require.NoError(t, model.DB.Save(task).Error)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Set("id", task.UserId)
	c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}}
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/videos/"+task.TaskID, nil)

	failure := relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)

	require.Nil(t, failure)
	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Contains(t, recorder.Body.String(), `"status":"completed"`)
	assert.NotContains(t, recorder.Body.String(), "cdn.example")
	assert.NotContains(t, recorder.Body.String(), "video_delivery_failed")
}

// hailuo looks the MiniMax download link up with utils.fetch; the signed OSS
// link then gets a plain GET without the channel key, even for HEAD clients.
func TestTaskArtifactContentFollowsHailuoRetrieveLink(t *testing.T) {
	require.NoError(t, i18n.Init())
	task := setupGenericTaskTest(t)
	ossURL := configureMediaDeliveryTestOSS(t, "video/mp4")
	var mu sync.Mutex
	var ossRequests []string
	var upstream *httptest.Server
	upstream = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/files/retrieve":
			assert.Equal(t, "Bearer provider-key", r.Header.Get("Authorization"))
			if r.URL.Query().Get("file_id") == "login-fail" {
				_, _ = w.Write([]byte(`{"base_resp":{"status_code":1004,"status_msg":"login fail"}}`))
				return
			}
			_, _ = w.Write([]byte(`{"file":{"download_url":"` + upstream.URL + `/oss/video.mp4?Expires=1&Signature=sig"},"base_resp":{"status_code":0}}`))
		case "/oss/video.mp4":
			mu.Lock()
			ossRequests = append(ossRequests, r.Method+" range="+r.Header.Get("Range")+" authorization="+r.Header.Get("Authorization"))
			mu.Unlock()
			w.Header().Set("Content-Type", "video/mp4")
			if r.Header.Get("Range") != "" {
				w.Header().Set("Content-Range", "bytes 0-3/10")
				w.WriteHeader(http.StatusPartialContent)
				_, _ = w.Write([]byte("mp4!"))
				return
			}
			_, _ = w.Write([]byte("mp4!video!"))
		default:
			t.Errorf("unexpected upstream request %s", r.URL.Path)
		}
	}))
	defer upstream.Close()
	allowPrivateTaskMediaTest(t)
	previousMemoryCache := common.MemoryCacheEnabled
	common.MemoryCacheEnabled = false
	t.Cleanup(func() { common.MemoryCacheEnabled = previousMemoryCache })

	require.NoError(t, model.DB.Model(&model.Channel{}).Where("id = ?", task.ChannelId).Updates(map[string]any{
		"type":     constant.ChannelTypeMiniMax,
		"key":      "provider-key",
		"base_url": upstream.URL,
		// Neither utils.fetch nor the credentialless OSS link gets overrides.
		"header_override": `{"Authorization":"Bearer override"}`,
	}).Error)
	task.Platform = constant.TaskPlatform("hailuo")
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{TaskPlugin: &model.TaskPluginSnapshot{
		Key: "hailuo", Name: "Hailuo", Version: "1.2.0", APIVersion: 1,
	}}
	request := func(method, fileID string) *httptest.ResponseRecorder {
		task.SetData(map[string]any{"file_id": fileID})
		require.NoError(t, model.DB.Save(task).Error)
		recorder := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(recorder)
		c.Set("id", 7)
		c.Params = gin.Params{{Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
		c.Request = httptest.NewRequest(method, "/v1/tasks/"+task.TaskID+"/artifacts/video/content", nil)
		if method == http.MethodGet {
			c.Request.Header.Set("Range", "bytes=0-3")
		}
		TaskArtifactContent(c)
		return recorder
	}

	ranged := request(http.MethodGet, "file-1")
	assert.Equal(t, http.StatusTemporaryRedirect, ranged.Code)
	assert.Contains(t, ranged.Header().Get("Location"), ossURL)
	assert.Contains(t, ranged.Header().Get("Location"), "x-oss-signature=")

	head := request(http.MethodHead, "file-1")
	assert.Equal(t, http.StatusTemporaryRedirect, head.Code)
	assert.Empty(t, head.Body.String())
	assert.Contains(t, head.Header().Get("Location"), ossURL)

	task.TaskID += "_failed"
	failed := request(http.MethodGet, "login-fail")
	assert.Equal(t, http.StatusBadGateway, failed.Code)
	assert.NotContains(t, failed.Body.String(), "login fail")

	mu.Lock()
	defer mu.Unlock()
	assert.Equal(t, []string{"GET range= authorization="}, ossRequests)
}

func TestProjectedTaskArtifactValidationRejectsAmbiguousIdentity(t *testing.T) {
	validated, err := validateProjectedTaskArtifacts([]relaychannel.TaskArtifact{
		{Key: "video-main", Type: "video", MimeType: "video/mp4"},
		{Key: "cover.main", Type: "image", MimeType: "image/png"},
	})
	require.NoError(t, err)
	require.Len(t, validated, 2)
	assert.Equal(t, "video-main", validated[0].Key)

	for _, artifacts := range [][]relaychannel.TaskArtifact{
		{{Key: "../video", Type: "video"}},
		{{Key: "video/0", Type: "video"}},
		{{Key: "video-main", Type: "video"}, {Key: "video-main", Type: "image"}},
		{{Key: "video-main", Type: "unknown"}},
		{{Key: "video-main", Type: "video", MimeType: "video/mp4\r\nX-Test: injected"}},
	} {
		_, err := validateProjectedTaskArtifacts(artifacts)
		assert.ErrorIs(t, err, errTaskArtifactPlugin)
	}
}

func TestProxyTaskMediaForwardsRangeAndFiltersResponseHeaders(t *testing.T) {
	task := setupGenericTaskTest(t)
	var receivedRange, receivedAuthorization string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedRange = r.Header.Get("Range")
		receivedAuthorization = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Range", "bytes 0-3/10")
		w.Header().Set("Accept-Ranges", "bytes")
		w.Header().Set("Set-Cookie", "provider=secret")
		w.Header().Set("WWW-Authenticate", "Bearer provider")
		w.Header().Set("X-Provider-Secret", "hidden")
		w.Header().Set("Cache-Control", "public, max-age=86400")
		w.WriteHeader(http.StatusPartialContent)
		_, _ = w.Write([]byte("data"))
	}))
	defer upstream.Close()

	allowPrivateTaskMediaTest(t)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/v1/tasks/task_generic/artifacts/video-main/content", nil)
	c.Request.Header.Set("Range", "bytes=0-3")

	err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{
		URL:     upstream.URL,
		Method:  http.MethodGet,
		Headers: map[string]string{"Authorization": "Bearer provider-secret"},
	})

	require.NoError(t, err)
	assert.Equal(t, http.StatusPartialContent, recorder.Code)
	assert.Equal(t, "data", recorder.Body.String())
	assert.Equal(t, "bytes=0-3", receivedRange)
	assert.Equal(t, "Bearer provider-secret", receivedAuthorization)
	assert.Equal(t, "bytes 0-3/10", recorder.Header().Get("Content-Range"))
	assert.Equal(t, "bytes", recorder.Header().Get("Accept-Ranges"))
	assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
	assert.Equal(t, "sandbox; default-src 'none'", recorder.Header().Get("Content-Security-Policy"))
	assert.Equal(t, "no-referrer", recorder.Header().Get("Referrer-Policy"))
	assert.Equal(t, "nosniff", recorder.Header().Get("X-Content-Type-Options"))
	assert.Empty(t, recorder.Header().Get("Set-Cookie"))
	assert.Empty(t, recorder.Header().Get("WWW-Authenticate"))
	assert.Empty(t, recorder.Header().Get("X-Provider-Secret"))
}

func TestProxyTaskMediaPassesThroughUnsatisfiedRange(t *testing.T) {
	task := setupGenericTaskTest(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Range", "bytes */10")
		w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
	}))
	defer upstream.Close()

	allowPrivateTaskMediaTest(t)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/content", nil)

	require.NoError(t, proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{
		URL: upstream.URL, Method: http.MethodGet,
	}))
	assert.Equal(t, http.StatusRequestedRangeNotSatisfiable, recorder.Code)
	assert.Equal(t, "bytes */10", recorder.Header().Get("Content-Range"))
	assert.Equal(t, "private, no-store", recorder.Header().Get("Cache-Control"))
}

func TestTaskMediaResponseHeaderTimeoutDoesNotTruncateBody(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		w.WriteHeader(http.StatusOK)
		w.(http.Flusher).Flush()
		time.Sleep(75 * time.Millisecond)
		_, _ = w.Write([]byte("complete-body"))
	}))
	defer upstream.Close()

	request, err := http.NewRequest(http.MethodGet, upstream.URL, nil)
	require.NoError(t, err)
	response, err := doTaskMediaRequest(upstream.Client(), request, 20*time.Millisecond)
	require.NoError(t, err)
	defer response.Body.Close()
	body, err := io.ReadAll(response.Body)
	require.NoError(t, err)
	assert.Equal(t, "complete-body", string(body))
}

func TestTaskMediaResponseHeaderTimeoutCancelsBeforeHeaders(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(75 * time.Millisecond)
		_, _ = w.Write([]byte("late"))
	}))
	defer upstream.Close()

	request, err := http.NewRequest(http.MethodGet, upstream.URL, nil)
	require.NoError(t, err)
	_, err = doTaskMediaRequest(upstream.Client(), request, 10*time.Millisecond)
	assert.ErrorIs(t, err, context.DeadlineExceeded)
}

// A descriptor with a content path reads the artifact out of a long-running
// operation the upstream returns again, as Vertex does for inline video.
func TestProxyTaskMediaReadsArtifactFromJSONContentPath(t *testing.T) {
	task := setupGenericTaskTest(t)
	previousLimit := constant.MaxFileDownloadMB
	constant.MaxFileDownloadMB = 1
	t.Cleanup(func() { constant.MaxFileDownloadMB = previousLimit })
	inline := base64.StdEncoding.EncodeToString([]byte("inline-video"))
	var replyStatus int
	var reply string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		assert.Equal(t, http.MethodPost, r.Method)
		assert.JSONEq(t, `{"operationName":"op"}`, string(body))
		assert.Equal(t, "Bearer access-token", r.Header.Get("Authorization"))
		assert.Empty(t, r.Header.Get("Range"))
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(replyStatus)
		_, _ = w.Write([]byte(reply))
	}))
	defer upstream.Close()
	allowPrivateTaskMediaTest(t)

	for _, testCase := range []struct {
		name, method, reply string
		replyStatus         int
		status              int
		code, body          string
	}{
		{name: "inline video", method: http.MethodGet, reply: `{"name":"op","done":true,"response":{"videos":[{"bytesBase64Encoded":"` + inline + `"}]}}`, status: http.StatusOK, body: "inline-video"},
		{name: "headers only", method: http.MethodHead, reply: `{"name":"op","done":true,"response":{"videos":[{"bytesBase64Encoded":"` + inline + `"}]}}`, status: http.StatusOK},
		{name: "URL-safe base64", method: http.MethodGet, reply: `{"done":true,"response":{"videos":[{"bytesBase64Encoded":"-_8="}]}}`, status: http.StatusOK, body: "\xfb\xff"},
		{name: "written to storage", method: http.MethodGet, reply: `{"done":true,"response":{"videos":[{"gcsUri":"gs://bucket/video.mp4"}]}}`, status: http.StatusGone, code: "artifact_gone"},
		{name: "operation failed", method: http.MethodGet, reply: `{"done":true,"error":{"code":3,"message":"bad request"}}`, status: http.StatusBadGateway, code: "artifact_upstream_error"},
		{name: "operation running", method: http.MethodGet, reply: `{"name":"op"}`, status: http.StatusConflict, code: "artifact_not_ready"},
		{name: "interaction completed", method: http.MethodGet, reply: `{"id":"int","status":"completed","response":{"videos":[{"bytesBase64Encoded":"` + inline + `"}]}}`, status: http.StatusOK, body: "inline-video"},
		{name: "interaction running", method: http.MethodGet, reply: `{"id":"int","status":"in_progress"}`, status: http.StatusConflict, code: "artifact_not_ready"},
		{name: "operation expired", method: http.MethodGet, replyStatus: http.StatusNotFound, reply: `{"error":{"code":404}}`, status: http.StatusGone, code: "artifact_gone"},
		{name: "reply too large", method: http.MethodGet, reply: `{"done":true,"response":{"videos":[{"bytesBase64Encoded":"` + strings.Repeat("A", 3<<20) + `"}]}}`, status: http.StatusBadGateway, code: "artifact_request_rejected"},
	} {
		t.Run(testCase.name, func(t *testing.T) {
			replyStatus, reply = http.StatusOK, testCase.reply
			if testCase.replyStatus != 0 {
				replyStatus = testCase.replyStatus
			}
			recorder := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(recorder)
			c.Request = httptest.NewRequest(testCase.method, "/v1/tasks/task_generic/artifacts/video/content", nil)
			c.Request.Header.Set("Range", "bytes=0-3")

			err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{
				URL: upstream.URL, Method: http.MethodPost, Body: []byte(`{"operationName":"op"}`),
				Headers:     map[string]string{"Authorization": "Bearer access-token"},
				ContentPath: []any{"response", "videos", int64(0), "bytesBase64Encoded"}, MimeType: "video/webm",
			})

			if testCase.code != "" {
				var proxyErr *taskMediaProxyError
				require.ErrorAs(t, err, &proxyErr)
				assert.Equal(t, testCase.status, proxyErr.status)
				assert.Equal(t, testCase.code, proxyErr.code)
				return
			}
			require.NoError(t, err)
			assert.Equal(t, testCase.status, recorder.Code)
			assert.Equal(t, "video/webm", recorder.Header().Get("Content-Type"))
			assert.Equal(t, "nosniff", recorder.Header().Get("X-Content-Type-Options"))
			if testCase.method == http.MethodHead {
				assert.Equal(t, "12", recorder.Header().Get("Content-Length"))
				assert.Empty(t, recorder.Body.String())
				return
			}
			assert.Equal(t, testCase.body, recorder.Body.String())
		})
	}
}

func TestWriteVideoDataURLStreamsAndSupportsHead(t *testing.T) {
	const dataURL = "data:video/mp4;base64,Y29tcGxldGUtYm9keQ=="

	getRecorder := httptest.NewRecorder()
	getContext, _ := gin.CreateTestContext(getRecorder)
	getContext.Request = httptest.NewRequest(http.MethodGet, "/content", nil)
	require.NoError(t, writeVideoDataURL(getContext, dataURL))
	assert.Equal(t, http.StatusOK, getRecorder.Code)
	assert.Equal(t, "complete-body", getRecorder.Body.String())
	assert.Equal(t, "13", getRecorder.Header().Get("Content-Length"))

	headRecorder := httptest.NewRecorder()
	headContext, _ := gin.CreateTestContext(headRecorder)
	headContext.Request = httptest.NewRequest(http.MethodHead, "/content", nil)
	require.NoError(t, writeVideoDataURL(headContext, dataURL))
	assert.Equal(t, http.StatusOK, headRecorder.Code)
	assert.Empty(t, headRecorder.Body.String())
	assert.Equal(t, "13", headRecorder.Header().Get("Content-Length"))
}

func TestWriteVideoDataURLRejectsOversizedPayloadBeforeDecode(t *testing.T) {
	previousLimit := taskMediaDataURLMaxEncodedBytes
	taskMediaDataURLMaxEncodedBytes = 32
	t.Cleanup(func() { taskMediaDataURLMaxEncodedBytes = previousLimit })

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/content", nil)

	err := writeVideoDataURL(c, "data:video/mp4;base64,"+strings.Repeat("A", 64))

	assert.ErrorIs(t, err, errTaskMediaRequestRejected)
	assert.Empty(t, recorder.Header().Get("Content-Type"))
}

func TestProxyTaskMediaStripsCredentialsAcrossOrigins(t *testing.T) {
	task := setupGenericTaskTest(t)
	var destinationAuthorization, destinationRange string
	var destinationCalls atomic.Int32
	var source *httptest.Server
	destination := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		destinationCalls.Add(1)
		destinationAuthorization = r.Header.Get("Authorization")
		destinationRange = r.Header.Get("Range")
		for _, name := range []string{"X-Vendor-Key", "Cookie", "Referer"} {
			assert.Empty(t, r.Header.Get(name))
		}
		http.Redirect(w, r, source.URL+"/final", http.StatusFound)
	}))
	defer destination.Close()
	source = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/final" {
			for _, name := range []string{"Authorization", "X-Vendor-Key", "Cookie", "Referer"} {
				assert.Empty(t, r.Header.Get(name), "credentials must stay removed on return to the original host")
			}
			_, _ = io.WriteString(w, "redirected")
			return
		}
		if r.Method == http.MethodPost {
			http.Redirect(w, r, destination.URL, http.StatusTemporaryRedirect)
			return
		}
		http.Redirect(w, r, destination.URL, http.StatusFound)
	}))
	defer source.Close()
	allowPrivateTaskMediaTest(t)

	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/content", nil)
	c.Request.Header.Set("Range", "bytes=0-3")

	err := proxyTaskMedia(c, task, &relaychannel.TaskContentRequest{
		URL: source.URL, Method: http.MethodGet, Credentialless: true,
	})
	require.NoError(t, err)
	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Equal(t, "redirected", recorder.Body.String())
	assert.Empty(t, destinationAuthorization)
	assert.Equal(t, "bytes=0-3", destinationRange)

	destinationRange = ""
	rejectedRecorder := httptest.NewRecorder()
	rejectedContext, _ := gin.CreateTestContext(rejectedRecorder)
	rejectedContext.Request = httptest.NewRequest(http.MethodGet, "/content", nil)
	err = proxyTaskMedia(rejectedContext, task, &relaychannel.TaskContentRequest{
		URL: source.URL, Method: http.MethodGet,
		Headers: map[string]string{"Authorization": "Bearer provider-secret", "X-Vendor-Key": "provider-secret", "Cookie": "session=secret", "Referer": source.URL + "?signature=secret"},
	})
	require.NoError(t, err)
	assert.Equal(t, "redirected", rejectedRecorder.Body.String())
	assert.Empty(t, destinationAuthorization)
	assert.Empty(t, destinationRange)
	before := destinationCalls.Load()
	err = proxyTaskMedia(rejectedContext, task, &relaychannel.TaskContentRequest{
		URL: source.URL, Method: http.MethodPost, Body: []byte("private-operation"),
		Headers: map[string]string{"Authorization": "Bearer provider-secret"},
	})
	assert.ErrorIs(t, err, errTaskMediaRequestRejected)
	assert.Equal(t, before, destinationCalls.Load(), "a cross-origin 307 must not replay a credentialed body")

	tlsSource := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, destination.URL, http.StatusFound)
	}))
	defer tlsSource.Close()
	client := taskMediaRedirectClient(tlsSource.Client(), "", rejectedContext, nil, true)
	request, err := http.NewRequestWithContext(t.Context(), http.MethodGet, tlsSource.URL, nil)
	require.NoError(t, err)
	response, err := client.Do(request)
	if response != nil {
		require.NoError(t, response.Body.Close())
	}
	assert.ErrorIs(t, err, errTaskMediaRequestRejected)
	assert.Equal(t, before, destinationCalls.Load(), "HTTPS redirects cannot downgrade to HTTP")
}

func TestTaskMediaRequestHeaderPolicy(t *testing.T) {
	header := http.Header{}
	require.NoError(t, applyTaskMediaRequestHeaders(header, map[string]string{
		"Authorization": "Bearer provider-secret",
		"X-Signature":   "signed",
	}))
	assert.Equal(t, "Bearer provider-secret", header.Get("Authorization"))
	assert.Equal(t, "signed", header.Get("X-Signature"))

	for _, name := range []string{"Host", "Content-Length", "Accept-Encoding", "Connection", "Proxy-Authorization", "Transfer-Encoding"} {
		t.Run(name, func(t *testing.T) {
			assert.ErrorIs(t, applyTaskMediaRequestHeaders(http.Header{}, map[string]string{name: "bad"}), errTaskMediaRequestRejected)
		})
	}
	assert.ErrorIs(t, applyTaskMediaRequestHeaders(http.Header{}, map[string]string{"X-Test": "bad\r\ninjected"}), errTaskMediaRequestRejected)
}

func TestCredentiallessTaskMediaDescriptorRejectsCredentialsAndBody(t *testing.T) {
	task := setupGenericTaskTest(t)
	recorder := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(recorder)
	c.Request = httptest.NewRequest(http.MethodGet, "/content", nil)

	for _, descriptor := range []*relaychannel.TaskContentRequest{
		{URL: "https://example.com/video", Method: http.MethodPost, Credentialless: true},
		{URL: "https://example.com/video", Method: http.MethodGet, Body: []byte("secret"), Credentialless: true},
		{URL: "https://example.com/video", Method: http.MethodGet, Headers: map[string]string{"X-Key": "secret"}, Credentialless: true},
	} {
		err := proxyTaskMedia(c, task, descriptor)
		var proxyErr *taskMediaProxyError
		require.ErrorAs(t, err, &proxyErr)
		assert.Equal(t, "artifact_request_rejected", proxyErr.code)
	}
}

func TestSelfTaskMediaURLGuard(t *testing.T) {
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest(http.MethodGet, "https://gateway.example/v1/videos/task-1/content", nil)
	c.Request.Host = "gateway.example"

	selfURL, err := url.Parse("https://gateway.example/v1/videos/task-1/content")
	require.NoError(t, err)
	assert.True(t, isSelfTaskMediaURL(c, selfURL))

	remoteURL, err := url.Parse("https://cdn.example/v1/videos/task-1/content")
	require.NoError(t, err)
	assert.False(t, isSelfTaskMediaURL(c, remoteURL))
	assert.True(t, isTaskMediaFallbackLoop(remoteURL.String(), "task-1"))
	assert.False(t, isTaskMediaFallbackLoop(remoteURL.String(), "task-2"))
}

func TestVideoSpecialsFollowStorageModeWithoutExposingUpstream(t *testing.T) {
	require.NoError(t, i18n.Init())
	task := setupGenericTaskTest(t)
	allowPrivateTaskMediaTest(t)
	previousCache := common.MemoryCacheEnabled
	common.MemoryCacheEnabled = false
	t.Cleanup(func() { common.MemoryCacheEnabled = previousCache })
	const videoBytes = "private-video-bytes"
	var fetches atomic.Int32
	var upstreamError atomic.Bool
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		assert.Equal(t, "Bearer key", r.Header.Get("Authorization"))
		if r.URL.Path == "/v1/videos/private-id" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"private-id","status":"completed"}`)
			return
		}
		assert.Equal(t, "/v1/videos/private-id/content", r.URL.Path)
		fetches.Add(1)
		if upstreamError.Load() {
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"id":"private-id","actual_cost":0.45}`)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		w.Header().Set("Content-Disposition", `inline; filename="private-id.mp4"`)
		w.Header().Set("ETag", `"private-id"`)
		http.ServeContent(w, r, "private-id.mp4", time.Time{}, strings.NewReader(videoBytes))
	}))
	t.Cleanup(origin.Close)
	require.NoError(t, model.DB.Model(&model.Channel{}).Where("id = ?", task.ChannelId).Updates(map[string]any{
		"type": constant.ChannelTypeTaskPlugin, "base_url": origin.URL,
	}).Error)
	task.Platform, task.Action = constant.TaskPlatformVideoSpecials, constant.TaskActionTextToVideo
	task.Properties.OriginModelName = "seedance-2-5-special"
	task.PrivateData.Execution = &model.TaskExecutionSnapshot{RequestPath: "/v1/videos", TaskPlugin: &model.TaskPluginSnapshot{Key: string(task.Platform)}}
	task.PrivateData.UpstreamTaskID = "private-id"
	task.SetData(map[string]any{"id": "private-id", "model": "seedance_v2.5_full", "actual_cost": 0.45, "download_url": origin.URL + "/?signature=private"})
	task.PrivateData.Response = &model.TaskResponseSnapshot{BodyKind: "json", Body: task.Data}
	task.PrivateData.SubmissionResponse = task.PrivateData.Response
	require.NoError(t, model.DB.Save(task).Error)

	request := func(path string, handler gin.HandlerFunc) *httptest.ResponseRecorder {
		t.Helper()
		c, res := imageLogReadContext(path, task.TaskID, task.UserId, common.RoleCommonUser)
		c.Params = gin.Params{{Key: "task_id", Value: task.TaskID}, {Key: "key", Value: task.TaskID}, {Key: "artifact_key", Value: "video"}}
		handler(c)
		var wire strings.Builder
		wire.Write(res.Body.Bytes())
		require.NoError(t, res.Header().Write(&wire))
		for _, marker := range []string{string(task.Platform), "private-id", "seedance_v2.5_full", "actual_cost", origin.URL, "signature=private"} {
			require.NotContains(t, wire.String(), marker)
		}
		return res
	}
	query := func(c *gin.Context) { require.Nil(t, relay.RelayTaskFetch(c, relayconstant.RelayModeVideoFetchByID)) }
	video := "/v1/videos/" + task.TaskID
	legacy := "/v1/video/generations/" + task.TaskID
	dashboard := "/api/task/" + task.TaskID + "/response"
	content := "/v1/tasks/" + task.TaskID + "/artifacts/video/content"
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "upstream")
	for _, status := range []model.TaskStatus{model.TaskStatusQueued, model.TaskStatusFailure, model.TaskStatusSuccess} {
		task.Status = status
		task.FailReason = "private-id"
		require.NoError(t, model.DB.Save(task).Error)
		for _, path := range []string{video, legacy} {
			res := request(path, query)
			require.Equal(t, http.StatusOK, res.Code)
			assert.Contains(t, res.Body.String(), task.TaskID)
			assert.Contains(t, res.Body.String(), task.Properties.OriginModelName)
			if status == model.TaskStatusFailure {
				assert.Contains(t, res.Body.String(), "video_generation_failed")
			}
		}
		require.Equal(t, http.StatusOK, request(dashboard, GetDashboardTaskResponse).Code)
	}
	for _, res := range []*httptest.ResponseRecorder{request(video+"/content", VideoProxy), request(content, TaskArtifactContent)} {
		require.Equal(t, http.StatusOK, res.Code)
		assert.Equal(t, "video/mp4", res.Header().Get("Content-Type"))
		assert.Equal(t, videoBytes, res.Body.String())
	}
	res := request(video+"/content", func(c *gin.Context) {
		c.Request.Header.Set("Range", "bytes=1-3")
		VideoProxy(c)
	})
	require.Equal(t, http.StatusPartialContent, res.Code)
	assert.Equal(t, fmt.Sprintf("bytes 1-3/%d", len(videoBytes)), res.Header().Get("Content-Range"))
	assert.Equal(t, videoBytes[1:4], res.Body.String())
	res = request(video+"/content", func(c *gin.Context) {
		c.Request.Method = http.MethodHead
		VideoProxy(c)
	})
	require.Equal(t, http.StatusOK, res.Code)
	assert.Empty(t, res.Body.String())
	beforeDenied := fetches.Load()
	require.Equal(t, http.StatusNotFound, request(video+"/content", func(c *gin.Context) {
		c.Set("id", task.UserId+1)
		VideoProxy(c)
	}).Code)
	require.Equal(t, beforeDenied, fetches.Load())
	upstreamError.Store(true)
	require.Equal(t, http.StatusBadGateway, request(video+"/content", VideoProxy).Code)
	upstreamError.Store(false)

	var unarchived model.Task
	require.NoError(t, model.DB.First(&unarchived, task.ID).Error)
	require.Nil(t, unarchived.PrivateData.ArtifactArchive)
	beforeArchive := fetches.Load()

	ossURL := configureMediaDeliveryTestOSS(t, "video/mp4")
	service.ScheduleTaskArtifactArchive(task)
	require.Equal(t, model.TaskArchivePending, task.PrivateData.ArtifactArchive.Status)
	for _, path := range []string{video, legacy} {
		res := request(path, query)
		require.Equal(t, http.StatusOK, res.Code)
		assert.Contains(t, res.Body.String(), ossURL)
	}
	require.Contains(t, request(dashboard, GetDashboardTaskResponse).Body.String(), ossURL)
	for _, res := range []*httptest.ResponseRecorder{request(video+"/content", VideoProxy), request(content, TaskArtifactContent)} {
		require.Equal(t, http.StatusTemporaryRedirect, res.Code)
		assert.Contains(t, res.Header().Get("Location"), ossURL)
	}
	require.Equal(t, beforeArchive+1, fetches.Load(), "reuse the stored object on subsequent requests")
	var archived model.Task
	require.NoError(t, model.DB.First(&archived, task.ID).Error)
	require.Equal(t, model.TaskArchiveCompleted, archived.PrivateData.ArtifactArchive.Status)
	require.Len(t, archived.PrivateData.ArtifactArchive.Artifacts, 1)
	assert.Equal(t, "oss", archived.PrivateData.ArtifactArchive.Artifacts[0].Backend)

	t.Setenv("TASK_ARTIFACT_STORE_MODE", "upstream")
	require.False(t, service.GetTaskArtifactStore().Enabled())
	assert.Contains(t, request(video, query).Body.String(), ossURL)
	res = request(video+"/content", VideoProxy)
	require.Equal(t, http.StatusTemporaryRedirect, res.Code)
	assert.Contains(t, res.Header().Get("Location"), ossURL)
	assert.Equal(t, beforeArchive+1, fetches.Load())
}
