# Stolas R2 媒体存储

主站使用 R2 存储桶 `stolas-media`，并通过已绑定到该桶的原生自定义域名 `media.stolas.cc` 直接读取对象。此方案不部署 Cloudflare Worker。自定义域名下的对象链接是公开链接，对象被生命周期规则删除前，任何拿到链接的人都可以访问。

画布存储保持独立并长期保存。画布继续使用它自己的 R2 存储配置和存储桶，不要把主站的 15 天生命周期规则加到画布存储桶。

## 主站配置

在 R2 控制台将自定义域名绑定到主站存储桶。域名进入「活动」状态并开启访问后，无需再手动添加 DNS 记录。

在主站进入「系统设置 → 站点设置 → 任务结果存储」，选择「Cloudflare R2」，填写以下配置。

| 字段 | 值 |
| --- | --- |
| Endpoint | `https://<account-id>.r2.cloudflarestorage.com` |
| Region | `auto` |
| Bucket | `stolas-media` |
| 对象路径前缀 | `tasks/v1` |
| R2 自定义域名 | `https://media.stolas.cc` |
| AccessKey ID / Secret | 仅限 `stolas-media` 的 R2 S3 API 凭据 |

从控制台复制 S3 API 地址，去掉末尾的 `/stolas-media`，保留包含实际账户 ID 的服务根地址。Bucket 字段单独填写 `stolas-media`。

主站返回给下游的对象链接形式如下。

```text
https://media.stolas.cc/tasks/v1/<object-key>
```

链接中不会包含 R2 S3 endpoint，也不会经过主站代理或 Worker。

## 保留期限与浏览器访问

在 `stolas-media` 上配置仅针对 `tasks/v1/` 前缀的 15 天对象过期规则。R2 的生命周期删除可能异步执行，因此对象在名义到期时间后可能短暂仍可通过已发出的公开链接访问。主站 API 会在任务保留期满后停止返回结果链接。

这条规则只应用于主站的 `stolas-media`。画布存储桶不要添加相同的到期规则。

如果下游浏览器使用 `fetch` 或需要读取 Range 等响应头，请给 `stolas-media` 配置 R2 CORS。已知调用来源时应填写对应来源。需要支持任意网站时可以使用 `*`。

```json
[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["Accept-Ranges", "Content-Length", "Content-Range", "Content-Disposition", "ETag"],
    "MaxAgeSeconds": 86400
  }
]
```

CORS 只控制浏览器是否能读取跨域响应，不会让公开对象变成私有对象。

## 连接测试

主站连接测试会写入临时对象，检查对象过期策略，通过 `media.stolas.cc` 读取对象，然后删除测试对象。测试失败时不会保存新的存储配置。R2 凭据使用持久化的 `CRYPTO_SECRET` 加密保存。

切换前确认主站前缀下只有允许过期的内容。画布需要将长期素材转存到独立的存储桶，不能只保存主站临时链接。切换存储方式不会迁移历史文件，保留原 OSS 存储桶和凭据供历史任务读取。
