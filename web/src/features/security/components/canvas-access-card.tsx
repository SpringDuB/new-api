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
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { TitledCard } from '@/components/ui/titled-card'
import { SecureVerificationDialog } from '@/features/auth/secure-verification'
import { getCanvasStartURL } from '@/features/canvas-connect/connection'
import { useStatus } from '@/hooks/use-status'
import { api } from '@/lib/api'
import { authRequestOptions, authResult } from '@/lib/secure-verification'

import { useAccountSecurity } from '../hooks/use-account-security'

export function CanvasAccessCard() {
  const { t } = useTranslation()
  const { status } = useStatus()
  const security = useAccountSecurity()
  if (status?.canvas_enabled !== true) return null

  async function changeAccess(reconnect: boolean) {
    const updated = await security.run(async (signal) => {
      const proof = await security.verify(
        {
          scope: reconnect
            ? 'canvas.credential.recover'
            : 'canvas.credential.revoke',
          title: reconnect ? t('Reconnect canvas') : t('Disconnect canvas'),
        },
        signal
      )
      await authResult<null>(
        api.request({
          url: '/api/canvas/credential',
          method: reconnect ? 'POST' : 'DELETE',
          ...authRequestOptions,
          headers: { 'X-Security-Proof': proof },
          singleUseAuthorization: true,
          signal,
        }),
        'Failed to save'
      )
      return {}
    })
    if (!updated) return
    if (reconnect) {
      window.location.assign(getCanvasStartURL(status))
    } else {
      toast.success(t('Updated successfully'))
    }
  }

  return (
    <TitledCard title={t('Infinite Canvas')} disableHoverEffect>
      <div className='flex flex-wrap gap-2'>
        <Button
          type='button'
          variant='outline'
          disabled={security.pending}
          onClick={() => void changeAccess(true)}
        >
          {t('Reconnect canvas')}
        </Button>
        <Button
          type='button'
          variant='outline'
          disabled={security.pending}
          onClick={() => void changeAccess(false)}
        >
          {t('Disconnect canvas')}
        </Button>
      </div>
      <SecureVerificationDialog {...security.verificationDialogProps} />
    </TitledCard>
  )
}
