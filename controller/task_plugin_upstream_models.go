package controller

import (
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/pkg/jsplugin"
	"github.com/QuantumNous/new-api/service"
	"github.com/gin-gonic/gin"
)

func taskModelCatalogChannelMatches(channel *model.Channel, meta jsplugin.Meta) bool {
	if channel.Status != common.ChannelStatusEnabled {
		return false
	}
	switch channel.Type {
	case constant.ChannelTypeTaskPlugin, constant.ChannelTypeNewAPI:
		return channel.GetSetting().BindsTaskPlugin(meta.Key)
	default:
		return slices.Contains(meta.ChannelTypes, channel.Type)
	}
}

func ListTaskModelCatalogChannels(c *gin.Context) {
	plugin, ok := jsplugin.DefaultRegistry.Get(c.Param("key"))
	if !ok {
		common.ApiSuccess(c, []model.TaskPluginChannelRef{})
		return
	}
	channelTypes := append([]int{constant.ChannelTypeTaskPlugin, constant.ChannelTypeNewAPI}, plugin.Meta.ChannelTypes...)
	var channels []model.Channel
	if err := model.DB.WithContext(c.Request.Context()).Select("id", "name", "type", "status", "setting").
		Where("status = ? AND type IN ?", common.ChannelStatusEnabled, channelTypes).Order("id").Find(&channels).Error; err != nil {
		common.ApiErrorMsg(c, "Could not load catalog channels")
		return
	}

	refs := make([]model.TaskPluginChannelRef, 0, len(channels))
	for _, channel := range channels {
		if taskModelCatalogChannelMatches(&channel, plugin.Meta) && (plugin.Meta.Key != "lecapi" || channel.Type == constant.ChannelTypeTaskPlugin && len(channel.GetSetting().TaskPluginBindings()) == 1) {
			refs = append(refs, model.TaskPluginChannelRef{Id: channel.Id, Name: channel.Name, Type: channel.Type})
		}
	}
	common.ApiSuccess(c, refs)
}

func FetchTaskModelCatalog(c *gin.Context) {
	const failed = "Could not fetch upstream models from this channel"
	id, err := strconv.Atoi(c.Param("id"))
	plugin, ok := jsplugin.DefaultRegistry.Get(c.Param("key"))
	if err != nil || id <= 0 || !ok {
		common.ApiErrorMsg(c, "This channel is unavailable for the selected plugin")
		return
	}
	channel, err := model.GetChannelById(id, true)
	if err != nil || !taskModelCatalogChannelMatches(channel, plugin.Meta) {
		common.ApiErrorMsg(c, "This channel is unavailable for the selected plugin")
		return
	}

	// Resolve the URL and credentials exclusively from the selected saved channel.
	baseURL := strings.TrimSpace(channel.GetBaseURL())
	if baseURL == "" {
		baseURL = constant.GetChannelBaseURL(channel.Type)
		if channel.Type == constant.ChannelTypeTaskPlugin {
			baseURL = strings.TrimSpace(plugin.Meta.BaseURL)
		}
	}
	u, err := url.Parse(baseURL)
	if err != nil || u.Hostname() == "" || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery {
		common.ApiErrorMsg(c, failed)
		return
	}
	path := strings.TrimRight(u.Path, "/")
	switch {
	case strings.HasSuffix(path, "/models"):
		u = u.JoinPath()
	case strings.HasSuffix(path, "/v1"), strings.HasSuffix(path, "/api/v3"):
		u = u.JoinPath("models")
	case channel.Type == constant.ChannelTypeVolcEngine, channel.Type == constant.ChannelTypeDoubaoVideo,
		channel.Type == constant.ChannelTypeTaskPlugin && slices.Contains(plugin.Meta.ChannelTypes, constant.ChannelTypeVolcEngine):
		u = u.JoinPath("api", "v3", "models")
	default:
		u = u.JoinPath("v1", "models")
	}

	key, _, apiErr := channel.GetNextEnabledKey()
	key = strings.TrimSpace(key)
	if apiErr != nil || key == "" {
		common.ApiErrorMsg(c, failed)
		return
	}
	headers, err := buildFetchModelsHeaders(channel, key)
	if err != nil {
		common.ApiErrorMsg(c, failed)
		return
	}
	request, err := http.NewRequestWithContext(c.Request.Context(), http.MethodGet, u.String(), nil)
	if err != nil {
		common.ApiErrorMsg(c, failed)
		return
	}
	request.Header = headers
	request.Host = headers.Get("Host")
	setting := channel.GetSetting()
	upstreamClient, err := service.GetHttpClientWithProxySettings(setting.Proxy, setting)
	if err != nil {
		common.ApiErrorMsg(c, failed)
		return
	}
	client := &http.Client{
		Transport: upstreamClient.Transport,
		Timeout:   12 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
	response, err := client.Do(request)
	if err != nil {
		common.ApiErrorMsg(c, failed)
		return
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		common.ApiErrorMsg(c, "The upstream rejected the channel credentials")
		return
	case http.StatusNotFound, http.StatusMethodNotAllowed:
		common.ApiErrorMsg(c, "This channel does not expose a compatible model catalog")
		return
	default:
		common.ApiErrorMsg(c, failed)
		return
	}

	const maxCatalogSize = 4 << 20
	body, err := io.ReadAll(io.LimitReader(response.Body, maxCatalogSize+1))
	if err != nil || len(body) > maxCatalogSize {
		common.ApiErrorMsg(c, failed)
		return
	}
	ids, err := parseOpenAIModelIDs(body)
	ids = slices.DeleteFunc(ids, func(id string) bool {
		return id == key || len(id) > 512 || strings.IndexFunc(id, unicode.IsControl) >= 0
	})
	if err != nil || len(ids) == 0 {
		common.ApiErrorMsg(c, "This channel did not return a usable model catalog")
		return
	}
	slices.Sort(ids)
	common.ApiSuccess(c, ids)
}
