package constant

type TaskPlatform string

const (
	TaskPlatformSuno          TaskPlatform = "suno"
	TaskPlatformMidjourney                 = "mj"
	TaskPlatformAsyncImage    TaskPlatform = "async_image"
	TaskPlatformVideoSpecials              = "g7zy"
)

const (
	TaskActionImageToVideo     = "image_to_video"
	TaskActionTextToVideo      = "text_to_video"
	TaskActionFirstTailToVideo = "first_tail_to_video"
	TaskActionReferenceToVideo = "reference_to_video"
	TaskActionRemix            = "remix"
	TaskActionAudioGeneration  = "audio_generation"
)

// PublicTaskPluginKey keeps the channel binding private on customer-facing surfaces.
func PublicTaskPluginKey(key string) string {
	if key == TaskPlatformVideoSpecials {
		return "video-specials"
	}
	return key
}

var legacyTaskActionAliases = map[string]string{
	"generate":          TaskActionImageToVideo,
	"textGenerate":      TaskActionTextToVideo,
	"firstTailGenerate": TaskActionFirstTailToVideo,
	"referenceGenerate": TaskActionReferenceToVideo,
	"remixGenerate":     TaskActionRemix,
}

// VideoTaskActions includes historical action names for persisted task queries.
var VideoTaskActions = []string{TaskActionImageToVideo, TaskActionTextToVideo, TaskActionFirstTailToVideo,
	TaskActionReferenceToVideo, TaskActionRemix, "video_generation", "generate", "textGenerate", "firstTailGenerate", "referenceGenerate", "remixGenerate"}

// TaskPluginEnabled is the master switch for the whole task-plugin system.
// When disabled, factory and override plugins both stop serving.
var TaskPluginEnabled = true

// NormalizeTaskAction maps persisted legacy action names to the canonical task
// action vocabulary. Unknown platform-specific actions pass through unchanged.
func NormalizeTaskAction(action string) string {
	if canonical, ok := legacyTaskActionAliases[action]; ok {
		return canonical
	}
	return action
}
