package service

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
)

func TestArkMediaReceiptReplacesVideoAndLastFrameWithoutChangingPollState(t *testing.T) {
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "r2")
	previousVideo, previousImage := ResolveTaskVideoDelivery, ResolveTaskImageDelivery
	t.Cleanup(func() { ResolveTaskVideoDelivery, ResolveTaskImageDelivery = previousVideo, previousImage })
	task := &model.Task{Status: model.TaskStatusInProgress, Data: []byte(`{"status":"running"}`)}
	body := []byte(`{"id":"ark-id","status":"succeeded","content":{"video_url":"https://vendor/video","last_frame_url":"https://vendor/frame"},"extra":9007199254740993}`)
	ResolveTaskVideoDelivery = func(_ context.Context, snapshot *model.Task) (map[string]TaskVideoDelivery, error) {
		assert.Equal(t, model.TaskStatus(model.TaskStatusSuccess), snapshot.Status)
		assert.Equal(t, string(body), string(snapshot.Data))
		return map[string]TaskVideoDelivery{"video": {URL: "https://media.stolas.cc/api/video"}}, nil
	}
	ResolveTaskImageDelivery = func(context.Context, *model.Task) (TaskImages, error) {
		return TaskImages{{Key: "last_frame", URL: "https://media.stolas.cc/api/frame"}}, nil
	}
	got, err := ArkMediaReceipt(t.Context(), task, body)
	require.NoError(t, err)
	assert.NotContains(t, string(got), "vendor")
	assert.Contains(t, string(got), "9007199254740993")
	assert.Contains(t, string(got), `"id":"ark-id"`)
	assert.Contains(t, string(got), "media.stolas.cc/api/video")
	assert.Contains(t, string(got), "media.stolas.cc/api/frame")
	assert.Equal(t, model.TaskStatus(model.TaskStatusInProgress), task.Status)
	assert.JSONEq(t, `{"status":"running"}`, string(task.Data))
	ResolveTaskImageDelivery = nil
	got, err = ArkMediaReceipt(t.Context(), task, body)
	require.ErrorIs(t, err, ErrTaskImageDelivery)
	assert.Empty(t, got)
	task.Status = model.TaskStatusSuccess
	task.FinishTime = time.Now().Add(-16 * 24 * time.Hour).Unix()
	task.Action = "text_to_video"
	_, err = ArkMediaReceipt(t.Context(), task, body)
	require.ErrorIs(t, err, ErrTaskMediaExpired)
	t.Setenv("TASK_ARTIFACT_STORE_MODE", "upstream")
	got, err = ArkMediaReceipt(t.Context(), task, body)
	require.NoError(t, err)
	assert.Equal(t, body, got)
}

func TestBuildTaskPluginViewRewritesOnlyStructuredTaskIDFields(t *testing.T) {
	const (
		privateTaskID = "upstream-task-123"
		publicTaskID  = "task_public_123"
		resultURL     = "https://cdn.example.com/results/upstream-task-123/video.mp4"
	)

	taskData, err := common.Marshal(map[string]any{
		"task_id": privateTaskID,
		"id":      privateTaskID,
		"taskId":  privateTaskID,
		"url":     resultURL,
		"message": "completed upstream-task-123",
		"nested": []any{
			map[string]any{
				"task_id": privateTaskID,
				"url":     resultURL,
			},
			privateTaskID,
		},
		privateTaskID: "opaque map key",
	})
	require.NoError(t, err)
	task := &model.Task{
		TaskID: publicTaskID,
		PrivateData: model.TaskPrivateData{
			UpstreamTaskID: privateTaskID,
		},
		Data: taskData,
	}

	view, err := BuildTaskPluginView(task)
	require.NoError(t, err)

	data, ok := view.Data.(map[string]any)
	require.True(t, ok)
	assert.Equal(t, publicTaskID, data["task_id"])
	assert.Equal(t, publicTaskID, data["id"])
	assert.Equal(t, publicTaskID, data["taskId"])
	assert.Equal(t, resultURL, data["url"])
	assert.Equal(t, "completed upstream-task-123", data["message"])
	assert.Equal(t, "opaque map key", data[privateTaskID])

	nested, ok := data["nested"].([]any)
	require.True(t, ok)
	nestedData, ok := nested[0].(map[string]any)
	require.True(t, ok)
	assert.Equal(t, publicTaskID, nestedData["task_id"])
	assert.Equal(t, resultURL, nestedData["url"])
	assert.Equal(t, privateTaskID, nested[1])

}

func TestBuildTaskPluginViewOmitsPrivatePollState(t *testing.T) {
	task := &model.Task{
		TaskID: "task_public_view",
		Data:   []byte(`{"ok":true}`),
		PrivateData: model.TaskPrivateData{
			PluginState:  []byte(`{"req_key":"secret"}`),
			PollFailures: 7,
		},
	}

	view, err := BuildTaskPluginView(task)
	require.NoError(t, err)
	encoded, err := common.Marshal(view)
	require.NoError(t, err)
	var payload map[string]any
	require.NoError(t, common.Unmarshal(encoded, &payload))
	assert.NotContains(t, payload, "plugin_state")
	assert.NotContains(t, payload, "poll_failures")
	assert.NotContains(t, payload, "private_data")
}

func TestBuildTaskPluginViewEncodesKeysInMapOrder(t *testing.T) {
	task := &model.Task{
		TaskID:     "task_public_order",
		Platform:   "fixture",
		Status:     model.TaskStatusSuccess,
		Progress:   "100%",
		FailReason: "none",
		CreatedAt:  1700000000,
		UpdatedAt:  1700000100,
		FinishTime: 1700000200,
		Data:       []byte(`{"b":1,"a":{"10":true,"2":false}}`),
	}

	view, err := BuildTaskPluginView(task)
	require.NoError(t, err)
	encoded, err := common.Marshal(view)
	require.NoError(t, err)
	var payload map[string]any
	require.NoError(t, common.Unmarshal(encoded, &payload))
	require.Len(t, payload, 9)
	reencoded, err := common.Marshal(payload)
	require.NoError(t, err)
	assert.Equal(t, string(reencoded), string(encoded))
}
