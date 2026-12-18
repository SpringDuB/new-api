/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import { useTranslation } from 'react-i18next'

export function StoryArt() {
  const { t } = useTranslation()
  return (
    <figure className='stolas-story-art'>
      <img
        src='/stolas/art/collection/home/mountains-1200.webp'
        srcSet='/stolas/art/collection/home/mountains-720.webp 720w, /stolas/art/collection/home/mountains-1200.webp 1200w'
        sizes='(min-width: 1600px) 1200px, (min-width: 640px) 75vw, 100vw'
        width={1200}
        height={675}
        alt={t('Watercolor mountains in mist')}
        fetchPriority='high'
      />
      {/* Align the celestial dial and the route with the peak of the painting. */}
      <svg viewBox='0 0 1200 675' fill='none' aria-hidden='true'>
        <g stroke='currentColor'>
          <path d='M806 254a178 178 0 1 1 338 5' opacity='.35' />
          <path
            d='M825 246a156 156 0 1 1 293-4'
            opacity='.6'
            strokeWidth='5'
            strokeDasharray='1 6'
          />
          <path d='M849 230a130 130 0 1 1 244-1M971 0V185' opacity='.6' />
          <path d='M391 322Q640 32 971 185T1310 110' strokeDasharray='3 5' />
          <path d='M520 344Q878 70 1236 95' opacity='.5' />
        </g>
        <g fill='currentColor'>
          <path d='M971 28Q972 57 996 59Q972 60 971 90Q969 60 946 59Q969 57 971 28Z' />
          <path d='M684 121Q685 137 699 138Q685 139 684 155Q683 139 669 138Q683 137 684 121Z' />
          <circle cx='809' cy='136' r='4' />
          <circle cx='1095' cy='97' r='4' />
          <circle cx='575' cy='173' r='3' />
        </g>
      </svg>
    </figure>
  )
}
