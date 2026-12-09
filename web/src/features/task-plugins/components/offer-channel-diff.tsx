import { useTranslation } from 'react-i18next'

import type { TaskOfferPreview } from '../types'

export function OfferChannelDiff({
  channels,
}: {
  channels: TaskOfferPreview['channels']
}) {
  const { t } = useTranslation()
  if (!channels.length) return <p>{t('Channel model lists are unchanged.')}</p>
  return channels.map((channel) => (
    <div key={channel.id} className='break-all'>
      <strong>
        #{channel.id} {channel.name}
      </strong>
      {channel.remove?.map((id) => (
        <div key={id}>− {id}</div>
      ))}
      {channel.add?.map((id) => (
        <div key={id}>+ {id}</div>
      ))}
    </div>
  ))
}
