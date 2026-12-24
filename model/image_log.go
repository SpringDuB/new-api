package model

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

// Image actions already emitted by the built-in task plugins, plus host image
// relays. Classifying on output action avoids treating vision inputs as draws.
var ImageTaskActions = []string{"image_generation", "image_edit", "text_to_image", "image_to_image", "imagine", "edits", "blend", "hd_upscale"}

func IsImageTaskAction(action string) bool { return slices.Contains(ImageTaskActions, action) }

// scopeImageLogTasks gives both log APIs the same partition before counting
// or paging. Provider actions such as "generate" are ambiguous without the
// recorded image mode or request route, especially on older submissions.
func scopeImageLogTasks(query *gorm.DB, images bool) *gorm.DB {
	mode := "json_extract(private_data, '$.image_request_mode')"
	clientPath := "json_extract(private_data, '$.client_request.path')"
	executionPath := "json_extract(private_data, '$.execution.request_path')"
	switch {
	case common.UsingMainDatabase(common.DatabaseTypeMySQL):
		mode = "JSON_UNQUOTE(JSON_EXTRACT(private_data, '$.image_request_mode'))"
		clientPath = "JSON_UNQUOTE(JSON_EXTRACT(private_data, '$.client_request.path'))"
		executionPath = "JSON_UNQUOTE(JSON_EXTRACT(private_data, '$.execution.request_path'))"
	case common.UsingMainDatabase(common.DatabaseTypePostgreSQL):
		mode = "private_data->>'image_request_mode'"
		clientPath = "private_data->'client_request'->>'path'"
		executionPath = "private_data->'execution'->>'request_path'"
	}
	condition := "(COALESCE(action, '') IN ? OR COALESCE(platform, '') IN ? OR COALESCE(" + mode +
		", '') IN ? OR COALESCE(" + clientPath + ", '') LIKE ? OR COALESCE(" + executionPath + ", '') LIKE ?)"
	if !images {
		condition = "NOT " + condition
	}
	return query.Where(condition, ImageTaskActions, []constant.TaskPlatform{"image", constant.TaskPlatformAsyncImage},
		[]string{"synchronous", "asynchronous"}, "%/images/%", "%/images/%")
}

// UpdateTaskResponseLog records an actual client reply once without
// replacing state written by a concurrent poll or artifact archive.
func UpdateTaskResponseLog(ctx context.Context, task *Task, snapshot *TaskResponseSnapshot, submission bool) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current Task
		if err := lockForUpdate(tx).First(&current, task.ID).Error; err != nil {
			return err
		}
		if submission {
			if current.PrivateData.SubmissionResponse != nil {
				return nil
			}
			current.PrivateData.SubmissionResponse = snapshot
		} else {
			if current.PrivateData.Response != nil {
				return nil
			}
			current.PrivateData.Response = snapshot
		}
		return tx.Model(&current).Update("private_data", current.PrivateData).Error
	})
}

// UpdateTaskImageLog merges audit fields into the persisted terminal row.
// A protocol observer can hold a stale task after losing the poller's CAS;
// its plugin state, original request and billing context must not be restored.
func UpdateTaskImageLog(ctx context.Context, task *Task) error {
	return DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current Task
		if err := lockForUpdate(tx).First(&current, task.ID).Error; err != nil {
			return err
		}
		if current.Status != TaskStatusSuccess && current.Status != TaskStatusFailure &&
			!(task.Platform == constant.TaskPlatformAsyncImage && task.PrivateData.ImageRequestMode == "asynchronous" && current.Status == task.Status) {
			return nil
		}
		if current.PrivateData.Response == nil {
			current.PrivateData.Response = task.PrivateData.Response
		}
		current.PrivateData.ImageRequestMode = task.PrivateData.ImageRequestMode
		if task.PrivateData.ImageArtifacts != nil && current.Status == task.Status {
			for i := range task.PrivateData.ImageArtifacts {
				for _, stored := range current.PrivateData.ImageArtifacts {
					if stored.Key == task.PrivateData.ImageArtifacts[i].Key && stored.Stored {
						task.PrivateData.ImageArtifacts[i].Stored = true
					}
				}
			}
			current.PrivateData.ImageArtifacts = task.PrivateData.ImageArtifacts
			// A synchronous plugin may have inserted its task before delivery.
			// Keep the verified manifest with the new keys under the same lock.
			if current.PrivateData.ResultDiscarded && current.PrivateData.ArtifactArchive == nil &&
				task.PrivateData.ArtifactArchive != nil && len(task.PrivateData.ArtifactArchive.Artifacts) > 0 &&
				(task.PrivateData.ArtifactArchive.Status == TaskArchiveCompleted || task.PrivateData.ArtifactArchive.Status == TaskArchiveFailed) {
				current.PrivateData.ArtifactArchive = task.PrivateData.ArtifactArchive
			}
		}
		if task.Platform == constant.TaskPlatformAsyncImage && task.PrivateData.ImageRequestMode == "asynchronous" && current.Status == task.Status {
			if task.PrivateData.ArtifactArchive != nil {
				current.PrivateData.ArtifactArchive = task.PrivateData.ArtifactArchive
			}
			current.Quota = task.Quota
			return tx.Model(&current).Updates(map[string]any{"private_data": current.PrivateData, "quota": current.Quota}).Error
		}
		return tx.Model(&current).Update("private_data", current.PrivateData).Error
	})
}

// The retry time is also the lease expiry while a worker owns the video.
const maxVideoArchiveAttempts = 8

func videoArchiveDue(a *TaskArtifactArchive, now, staleBefore int64) bool {
	if a == nil || a.Attempt >= maxVideoArchiveAttempts && a.Status == TaskArchiveFailed {
		return false
	}
	switch a.Status {
	case TaskArchivePending, TaskArchiveFailed:
		return a.RetryAt <= now
	case TaskArchiveRunning:
		if a.RetryAt != 0 {
			return a.RetryAt <= now
		}
		return a.UpdatedAt <= staleBefore // worker from before leases were introduced
	}
	return false
}

// DueVideoArchiveIDs reads only identifiers. No video bodies wait in memory.
// The not-yet-scheduled case repairs an interruption after generation was persisted.
func DueVideoArchiveIDs(ctx context.Context, now time.Time, lease time.Duration) ([]int64, error) {
	field := func(key string) string {
		path := "'$.artifact_archive." + key + "'"
		if key == "result_discarded" {
			path = "'$.result_discarded'"
		}
		if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
			if key == "result_discarded" {
				return "(private_data->>'result_discarded')"
			}
			return "(private_data->'artifact_archive'->>'" + key + "')"
		}
		if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
			return "JSON_UNQUOTE(JSON_EXTRACT(private_data," + path + "))"
		}
		return "json_extract(private_data," + path + ")"
	}
	number := func(key string) string {
		numeric := "BIGINT"
		if common.UsingMainDatabase(common.DatabaseTypeMySQL) {
			numeric = "SIGNED"
		}
		return "COALESCE(CAST(" + field(key) + " AS " + numeric + "),0)"
	}
	status, retry := field("status"), number("retry_at")
	query := DB.WithContext(ctx).Model(&Task{}).Where("status = ? AND action IN ?", TaskStatusSuccess, constant.VideoTaskActions)
	discarded := field("result_discarded")
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		query = query.Where("COALESCE(" + discarded + ",0) = 0")
	} else {
		query = query.Where("COALESCE(" + discarded + ",'false') = 'false'")
	}
	var ids []int64
	err := query.Where("("+status+" IS NULL AND platform = ? AND finish_time >= ?) OR ("+status+" = ?) OR ("+
		status+" = ? AND "+number("attempt")+" < ? AND "+retry+" <= ?) OR ("+status+" = ? AND (("+retry+" > 0 AND "+retry+" <= ?) OR ("+retry+" = 0 AND "+number("updated_at")+" <= ?)))",
		constant.TaskPlatformVideoSpecials, now.Add(-3*time.Hour).Unix(), TaskArchivePending,
		TaskArchiveFailed, maxVideoArchiveAttempts, now.Unix(), TaskArchiveRunning, now.Unix(), now.Add(-lease).Unix()).
		Order("id").Limit(16).Pluck("id", &ids).Error
	return ids, err
}

func ClaimVideoArchive(ctx context.Context, id int64, now time.Time, lease time.Duration) (*Task, error) {
	var claimed *Task
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var task Task
		err := lockForUpdate(tx).First(&task, id).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		if err != nil {
			return err
		}
		if task.Status != TaskStatusSuccess || task.PrivateData.ResultDiscarded || !slices.Contains(constant.VideoTaskActions, task.Action) {
			return nil
		}
		a := task.PrivateData.ArtifactArchive
		if a == nil && task.Platform == constant.TaskPlatformVideoSpecials && task.FinishTime >= now.Add(-3*time.Hour).Unix() {
			a = &TaskArtifactArchive{Status: TaskArchivePending}
			task.PrivateData.ArtifactArchive = a
		}
		if !videoArchiveDue(a, now.Unix(), now.Add(-lease).Unix()) {
			return nil
		}
		a.Attempt++
		a.Status, a.UpdatedAt, a.RetryAt = TaskArchiveRunning, now.Unix(), now.Add(lease).Unix()
		if err := tx.Model(&task).Update("private_data", task.PrivateData).Error; err != nil {
			return err
		}
		claimed = &task
		return nil
	})
	return claimed, err
}

// UpdateTaskArtifactArchive merges only archival metadata against the latest
// row, preserving concurrent response captures, plugin state and settlement.
// A pending transition claims an unstarted archive exactly once.
func UpdateTaskArtifactArchive(ctx context.Context, task *Task, archive TaskArtifactArchive) (bool, error) {
	updated := false
	err := DB.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current Task
		if err := lockForUpdate(tx).First(&current, task.ID).Error; err != nil {
			return err
		}
		if current.Status != TaskStatusSuccess || archive.Status == TaskArchivePending && current.PrivateData.ArtifactArchive != nil {
			if archive.Status == TaskArchivePending {
				task.PrivateData.ArtifactArchive = current.PrivateData.ArtifactArchive
			}
			return nil
		}
		// Merge successful deliveries under the row lock. An older background
		// worker must not erase an on-demand repair with failed placeholders.
		if previous := current.PrivateData.ArtifactArchive; previous != nil {
			if previous.Status == TaskArchiveExpired {
				task.PrivateData.ArtifactArchive = previous
				return nil
			}
			if archive.Attempt > 0 && previous.Attempt != archive.Attempt {
				task.PrivateData.ArtifactArchive = previous
				return nil
			}
			if archive.Status == "" || archive.Attempt == 0 && previous.Attempt > 0 {
				archive.Attempt, archive.RetryAt, archive.Status, archive.UpdatedAt = previous.Attempt, previous.RetryAt, previous.Status, previous.UpdatedAt
			}
			for _, stored := range previous.Artifacts {
				if previous.Status == TaskArchiveCompleted && stored.Type == "video" && stored.Backend == "" {
					stored.Direct = true
				}
				index := slices.IndexFunc(archive.Artifacts, func(item TaskArchivedArtifact) bool { return item.Key == stored.Key })
				if index < 0 {
					archive.Artifacts = append(archive.Artifacts, stored)
				} else if archive.Artifacts[index].Backend == "" && !archive.Artifacts[index].Direct {
					archive.Artifacts[index] = stored
				}
			}
		}
		media, complete := false, true
		for _, artifact := range archive.Artifacts {
			switch artifact.Type {
			case "video":
				media = true
				complete = complete && (artifact.InObjectStore() || artifact.Direct)
			case "image", "audio":
				media = true
				complete = complete && artifact.InObjectStore()
			}
		}
		if media && complete && archive.Status != TaskArchiveExpired {
			archive.Status = TaskArchiveCompleted
			archive.RetryAt = 0
		} else if archive.Status == "" {
			// An on-demand delivery created a partial manifest before a worker was scheduled.
			archive.Status = TaskArchiveFailed
		}
		current.PrivateData.ArtifactArchive = &archive
		for i := range current.PrivateData.ImageArtifacts {
			for _, image := range task.PrivateData.ImageArtifacts {
				if image.Key == current.PrivateData.ImageArtifacts[i].Key && image.Stored {
					current.PrivateData.ImageArtifacts[i].Stored = true
				}
			}
		}
		if err := tx.Model(&current).Update("private_data", current.PrivateData).Error; err != nil {
			return err
		}
		updated = true
		return nil
	})
	if err == nil && updated {
		task.PrivateData.ArtifactArchive = &archive
	}
	return updated, err
}

type ImageLogQuery struct {
	UserID         int
	TaskID         string
	ModelName      string
	Status         string
	ChannelID      string
	StartTimestamp string
	EndTimestamp   string
}

// GetImageLogs paginates the union of task and legacy MJ identities in SQL,
// then loads only this page. Sorting before LIMIT/OFFSET preserves global
// ordering/counts even when records alternate between the two sources.
func GetImageLogs(offset, limit int, params ImageLogQuery) ([]*Task, int64, error) {
	tasks := scopeImageLogTasks(DB.Model(&Task{}), true)
	mj := DB.Model(&Midjourney{})
	if params.UserID > 0 {
		tasks = tasks.Where("user_id = ?", params.UserID)
		mj = mj.Where("user_id = ?", params.UserID)
	}
	if params.ChannelID != "" {
		tasks = tasks.Where("channel_id = ?", params.ChannelID)
		mj = mj.Where("channel_id = ?", params.ChannelID)
	}
	if params.TaskID != "" {
		tasks = tasks.Where("task_id = ?", params.TaskID)
		mj = mj.Where("mj_id = ?", params.TaskID)
	}
	if params.ModelName != "" {
		modelName := taskOriginModelNameExpression()
		tasks = tasks.Where(modelName+" = ?", params.ModelName)
		if action, ok := midjourneyActionForModelName(params.ModelName); ok {
			mj = mj.Where("action = ?", action)
		} else {
			mj = mj.Where("action = ?", "__no_such_midjourney_action__")
		}
	}
	if params.Status != "" {
		tasks = tasks.Where("status = ?", params.Status)
		mj = mj.Where("status = ?", params.Status)
	}
	for _, bound := range []struct{ value, operator string }{{params.StartTimestamp, ">="}, {params.EndTimestamp, "<="}} {
		if bound.value == "" {
			continue
		}
		seconds, err := strconv.ParseInt(bound.value, 10, 64)
		if err != nil || seconds < 0 || seconds > 253402300799 {
			return nil, 0, fmt.Errorf("invalid image log timestamp")
		}
		tasks = tasks.Where("submit_time "+bound.operator+" ?", seconds)
		millis := seconds * 1000
		if bound.operator == "<=" {
			millis += 999
		}
		mj = mj.Where("submit_time "+bound.operator+" ?", millis)
	}
	union := DB.Table("(? UNION ALL ?) AS drawing_rows",
		tasks.Select("id, submit_time * 1000 AS sort_time, 0 AS source"),
		mj.Select("id, submit_time AS sort_time, 1 AS source"))
	var total int64
	if err := union.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	var rows []struct {
		ID       int64
		Source   int
		SortTime int64
	}
	if err := union.Select("id, source, sort_time").Order("sort_time DESC, source ASC, id DESC").Offset(offset).Limit(limit).Scan(&rows).Error; err != nil {
		return nil, 0, err
	}
	ids, mjIDs := make([]int64, 0), make([]int64, 0)
	for _, row := range rows {
		if row.Source == 0 {
			ids = append(ids, row.ID)
		} else {
			mjIDs = append(mjIDs, row.ID)
		}
	}
	byID, mjByID := make(map[int64]*Task), make(map[int64]*Task)
	if len(ids) > 0 {
		var page []*Task
		query := DB.Where("id IN ?", ids).Omit("data")
		if params.UserID > 0 {
			query = query.Where("user_id = ?", params.UserID)
		}
		if err := query.Find(&page).Error; err != nil {
			return nil, 0, err
		}
		for _, task := range page {
			byID[task.ID] = task
		}
	}
	if len(mjIDs) > 0 {
		var page []Midjourney
		query := DB.Where("id IN ?", mjIDs)
		if params.UserID > 0 {
			query = query.Where("user_id = ?", params.UserID)
		}
		if err := query.Find(&page).Error; err != nil {
			return nil, 0, err
		}
		for _, item := range page {
			mjByID[int64(item.Id)] = MidjourneyImageLog(item)
		}
	}
	result := make([]*Task, 0, len(rows))
	for _, row := range rows {
		task := byID[row.ID]
		if row.Source == 1 {
			task = mjByID[row.ID]
		}
		if task != nil {
			task.Data = nil
			result = append(result, task)
		}
	}
	return result, total, nil
}

func MidjourneyImageLog(item Midjourney) *Task {
	task := &Task{ID: -int64(item.Id), TaskID: fmt.Sprintf("mjlog_%d", item.Id), Platform: "mj", UserId: item.UserId, ChannelId: item.ChannelId,
		Action: item.Action, Status: TaskStatus(item.Status), Progress: item.Progress, FailReason: item.FailReason,
		SubmitTime: item.SubmitTime / 1000, StartTime: item.StartTime / 1000, FinishTime: item.FinishTime / 1000, Quota: item.Quota,
		Properties: Properties{Input: item.Prompt, OriginModelName: midjourneyModelName(item.Action)}, PrivateData: TaskPrivateData{UpstreamTaskID: item.MjId, ImageRequestMode: "asynchronous"}}
	if item.ImageUrl != "" {
		task.PrivateData.ImageArtifacts = []TaskImageArtifact{{Key: "image", MimeType: "image/png", SourceURL: item.ImageUrl}}
	}
	task.SetData(map[string]any{"mj_id": item.MjId, "status": item.Status, "progress": item.Progress, "prompt": item.Prompt, "image_url": item.ImageUrl, "fail_reason": item.FailReason})
	return task
}

func GetMidjourneyImageLog(taskID string, userID int, admin bool) (*Task, bool, error) {
	identifier, ok := strings.CutPrefix(taskID, "mjlog_")
	if !ok {
		return nil, false, nil
	}
	id, err := strconv.ParseInt(identifier, 10, 64)
	if err != nil || id <= 0 {
		return nil, false, nil
	}
	query := DB.Where("id = ?", id)
	if !admin {
		query = query.Where("user_id = ?", userID)
	}
	var item Midjourney
	err = query.First(&item).Error
	exists, err := RecordExist(err)
	if err != nil || !exists {
		return nil, exists, err
	}
	return MidjourneyImageLog(item), true, nil
}
