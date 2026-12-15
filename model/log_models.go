package model

import (
	"slices"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"gorm.io/gorm"
)

// GetLogModels returns the distinct model names used during the requested
// period across usage, task, and legacy Midjourney logs.
func GetLogModels(userID int, startTimestamp, endTimestamp int64) ([]string, error) {
	models := make(map[string]struct{})
	addModels := func(values []string) {
		for _, value := range values {
			if value != "" {
				models[value] = struct{}{}
			}
		}
	}
	applyRange := func(query *gorm.DB, column string) *gorm.DB {
		if startTimestamp != 0 {
			query = query.Where(column+" >= ?", startTimestamp)
		}
		if endTimestamp != 0 {
			query = query.Where(column+" <= ?", endTimestamp)
		}
		return query
	}

	logQuery := LOG_DB.Model(&Log{}).Where("model_name <> ''")
	if userID > 0 {
		logQuery = logQuery.Where("user_id = ?", userID)
	}
	logQuery = applyRange(logQuery, "created_at")
	var usageModels []string
	if err := logQuery.Distinct("model_name").Pluck("model_name", &usageModels).Error; err != nil {
		return nil, err
	}
	addModels(usageModels)

	taskModel := taskOriginModelNameExpression()
	taskQuery := DB.Model(&Task{}).Where(taskModel + " IS NOT NULL AND " + taskModel + " <> ''")
	if userID > 0 {
		taskQuery = taskQuery.Where("user_id = ?", userID)
	}
	taskQuery = applyRange(taskQuery, "submit_time")
	var taskModels []string
	if err := taskQuery.Distinct(taskModel).Pluck(taskModel, &taskModels).Error; err != nil {
		return nil, err
	}
	addModels(taskModels)

	mjQuery := DB.Model(&Midjourney{}).Where("action <> ''")
	if userID > 0 {
		mjQuery = mjQuery.Where("user_id = ?", userID)
	}
	if startTimestamp != 0 {
		mjQuery = mjQuery.Where("submit_time >= ?", startTimestamp*1000)
	}
	if endTimestamp != 0 {
		mjQuery = mjQuery.Where("submit_time <= ?", endTimestamp*1000+999)
	}
	var actions []string
	if err := mjQuery.Distinct("action").Pluck("action", &actions).Error; err != nil {
		return nil, err
	}
	for _, action := range actions {
		if name := midjourneyModelName(action); name != "" {
			models[name] = struct{}{}
		}
	}

	result := make([]string, 0, len(models))
	for name := range models {
		result = append(result, name)
	}
	slices.Sort(result)
	return result, nil
}

func taskOriginModelNameExpression() string {
	if common.UsingMainDatabase(common.DatabaseTypePostgreSQL) {
		return "(properties::jsonb ->> 'origin_model_name')"
	}
	return databaseJSONTextExpression(common.MainDatabaseType(), "properties", "origin_model_name")
}

func midjourneyModelName(action string) string {
	if action == constant.MjActionSwapFace {
		return "swap_face"
	}
	if action == "" {
		return ""
	}
	return "mj_" + strings.ToLower(action)
}

func midjourneyActionForModelName(name string) (string, bool) {
	for modelName, action := range constant.MidjourneyModel2Action {
		if modelName == name {
			return action, true
		}
	}
	return "", false
}
