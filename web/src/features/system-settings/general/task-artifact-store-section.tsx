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
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'

import { ErrorState } from '@/components/error-state'
import { LoadingState } from '@/components/loading-state'
import { PasswordInput } from '@/components/password-input'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select'
import { api } from '@/lib/api'
import {
  getServerErrorMessage,
  requireServerSuccess,
} from '@/lib/server-error-message'

import { SettingsForm } from '../components/settings-form-layout'
import { SettingsSection } from '../components/settings-section'
import { storeSchema, type StoreForm } from '../lib/task-artifact-store-schema'

type StoreProfile = Omit<StoreForm, 'access_key' | 'secret_key'>

interface StoreSettings extends StoreProfile {
  oss: StoreProfile
  r2: StoreProfile
  media_origin: string
}

function profileForm(
  settings: StoreSettings,
  mode: StoreForm['mode']
): StoreForm {
  const profile = mode === 'r2' ? settings.r2 : (settings.oss ?? settings)
  return {
    mode,
    account_id: profile.account_id ?? '',
    endpoint: profile.endpoint,
    region: profile.region,
    prefix: profile.prefix,
    bucket: profile.bucket,
    media_origin: profile.media_origin ?? settings.media_origin ?? '',
    max_mb: profile.max_mb,
    presign_ttl: profile.presign_ttl,
    credentials_configured: profile.credentials_configured,
    access_key: '',
    secret_key: '',
  }
}
const settingsKey = ['settings', 'task-artifact-store']

function getStoreFieldPlaceholder(
  name: keyof StoreForm,
  isR2: boolean
): string | undefined {
  if (name === 'endpoint') {
    return isR2
      ? 'https://<account-id>.r2.cloudflarestorage.com'
      : 'https://oss-cn-hangzhou.aliyuncs.com'
  }
  if (name === 'region' && isR2) return 'auto'
  if (name === 'media_origin') return 'https://media.stolas.cc'
  return undefined
}

export function TaskArtifactStoreSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const settings = useQuery({
    queryKey: settingsKey,
    queryFn: async () =>
      requireServerSuccess(
        (
          await api.get<{ success: boolean; data: StoreSettings }>(
            '/api/option/task_artifact_store'
          )
        ).data
      ).data,
  })
  const form = useForm<StoreForm>({
    resolver: zodResolver(storeSchema),
    defaultValues: {
      mode: 'upstream',
      account_id: '',
      endpoint: '',
      bucket: '',
      region: '',
      prefix: 'tasks/v1',
      media_origin: '',
      presign_ttl: 900,
      max_mb: 512,
      access_key: '',
      secret_key: '',
      credentials_configured: false,
    },
  })
  const isDirty = form.formState.isDirty
  useEffect(() => {
    if (settings.data) {
      form.reset(profileForm(settings.data, settings.data.mode))
    }
  }, [settings.data, form])
  const save = useMutation({
    mutationFn: async (value: StoreForm) =>
      requireServerSuccess(
        (
          await api.put<{ success: boolean; data: StoreSettings }>(
            '/api/option/task_artifact_store',
            value
          )
        ).data
      ).data,
    onSuccess: (data) => {
      queryClient.setQueryData(settingsKey, data)
      form.reset(profileForm(data, data.mode))
      probe.reset()
      toast.success(t('Setting updated successfully'))
    },
  })
  const probe = useMutation({
    meta: { errorToast: false },
    mutationFn: async (draft?: StoreForm) => {
      const path = '/api/option/task_artifact_store/test'
      const result = draft ? await api.post(path, draft) : await api.post(path)
      requireServerSuccess(result.data)
    },
  })
  const mode = form.watch('mode')
  const enabled = mode !== 'upstream'
  const r2 = mode === 'r2'
  const bucket = form.watch('bucket')
  const endpoint = form.watch('endpoint')
  const savedR2 = settings.data?.r2
  useEffect(() => {
    if (!r2 || !savedR2) return
    const reusable =
      savedR2.credentials_configured &&
      bucket === savedR2.bucket &&
      endpoint === savedR2.endpoint
    form.setValue('credentials_configured', reusable)
    if (reusable) form.clearErrors(['access_key', 'secret_key'])
  }, [bucket, endpoint, form, r2, savedR2])
  const busy = save.isPending || probe.isPending
  const fields = r2
    ? ([
        ['endpoint', 'R2 endpoint'],
        ['region', 'R2 region'],
        ['bucket', 'Bucket'],
        ['prefix', 'Object key prefix'],
        ['media_origin', 'R2 custom domain'],
      ] as const)
    : ([
        ['endpoint', 'OSS endpoint'],
        ['bucket', 'Bucket'],
        ['region', 'OSS region'],
        ['prefix', 'Object key prefix'],
      ] as const)
  if (settings.isPending) return <LoadingState />
  if (settings.isError) {
    return <ErrorState onRetry={() => void settings.refetch()} />
  }

  return (
    <SettingsSection title={t('Task result storage')}>
      <Form {...form}>
        <SettingsForm
          onChange={() => probe.reset()}
          onSubmit={form.handleSubmit((value) => save.mutate(value))}
        >
          <FormField
            control={form.control}
            name='mode'
            render={({ field }) => (
              <FormItem data-settings-form-span='full'>
                <FormLabel>{t('Storage provider')}</FormLabel>
                <FormControl>
                  <NativeSelect
                    {...field}
                    className='w-full'
                    disabled={busy}
                    onChange={(event) => {
                      const next = event.target.value as StoreForm['mode']
                      form.reset(profileForm(settings.data, next), {
                        keepDefaultValues: true,
                      })
                    }}
                  >
                    <NativeSelectOption value='upstream'>
                      {t('Upstream')}
                    </NativeSelectOption>
                    <NativeSelectOption value='oss'>
                      {t('Aliyun OSS')}
                    </NativeSelectOption>
                    <NativeSelectOption value='r2'>
                      {t('Cloudflare R2')}
                    </NativeSelectOption>
                  </NativeSelect>
                </FormControl>
                {r2 && (
                  <FormDescription>
                    {t(
                      'Enter the S3-compatible R2 endpoint, region, bucket, object prefix, and the public custom domain connected to that bucket'
                    )}
                  </FormDescription>
                )}
              </FormItem>
            )}
          />
          {fields.map(([name, label]) => (
            <FormField
              key={name}
              control={form.control}
              name={name}
              render={({ field }) => {
                let description: string | undefined
                if (name === 'region' && !r2) {
                  description = t(
                    'Use a region ID such as cn-shanghai, without the oss- prefix'
                  )
                } else if (name === 'endpoint' && r2) {
                  description = t(
                    'Use the S3 service root without a bucket or object path. Remove the /<bucket> suffix if copied from the R2 dashboard'
                  )
                } else if (name === 'media_origin') {
                  description = t(
                    'This R2 custom domain serves public object URLs until the bucket lifecycle rule deletes them'
                  )
                }
                return (
                  <FormItem>
                    <FormLabel>{t(label)}</FormLabel>
                    <FormControl>
                      <Input
                        {...field}
                        disabled={!enabled || busy}
                        placeholder={getStoreFieldPlaceholder(name, r2)}
                      />
                    </FormControl>
                    {description ? (
                      <FormDescription>{description}</FormDescription>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )
              }}
            />
          ))}
          {enabled && form.watch('credentials_configured') ? (
            <p className='text-muted-foreground text-xs'>
              {t('Credentials configured; leave blank to keep them')}
            </p>
          ) : null}
          {(
            [
              ['access_key', 'AccessKey ID'],
              ['secret_key', 'AccessKey Secret'],
            ] as const
          ).map(([name, label]) => (
            <FormField
              key={name}
              control={form.control}
              name={name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t(label)}</FormLabel>
                  <FormControl>
                    <PasswordInput
                      {...field}
                      autoComplete='new-password'
                      disabled={!enabled || busy}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
          {(r2
            ? ([['max_mb', 'Maximum object size (MiB)', 1, 4096]] as const)
            : ([
                ['presign_ttl', 'Signed link lifetime (seconds)', 1, 604800],
                ['max_mb', 'Maximum object size (MiB)', 1, 4096],
              ] as const)
          ).map(([name, label, min, max]) => (
            <FormField
              key={name}
              control={form.control}
              name={name}
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t(label)}</FormLabel>
                  <FormControl>
                    <Input
                      {...field}
                      type='number'
                      min={min}
                      max={max}
                      disabled={!enabled || busy}
                      onChange={(event) =>
                        field.onChange(Number(event.target.value))
                      }
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          ))}
          {enabled && (
            <p className='text-muted-foreground text-xs'>
              {r2
                ? t(
                    'R2 custom-domain URLs are public. API media expires after 15 days. Set a 15-day lifecycle rule on the API bucket only. Canvas files are kept.'
                  )
                : t(
                    'Objects are retained until removed by your OSS bucket lifecycle policy'
                  )}
            </p>
          )}
          <div className='flex flex-wrap gap-2'>
            <Button type='submit' disabled={busy}>
              {t(save.isPending ? 'Saving...' : 'Save Changes')}
            </Button>
            <Button
              type='button'
              variant='outline'
              disabled={!enabled || (!r2 && isDirty) || busy}
              onClick={() => {
                if (r2) {
                  void form.handleSubmit((value) => probe.mutate(value))()
                } else {
                  probe.mutate(undefined)
                }
              }}
            >
              {t('Test connection')}
            </Button>
          </div>
          {probe.isSuccess ? (
            <p role='status' className='text-sm'>
              {r2
                ? t('R2 connection test passed')
                : t('OSS connection test passed')}
            </p>
          ) : null}
          {probe.isError ? (
            <Alert variant='destructive'>
              <AlertTitle>{t('Connection failed')}</AlertTitle>
              <AlertDescription>
                {getServerErrorMessage(probe.error)}
              </AlertDescription>
            </Alert>
          ) : null}
        </SettingsForm>
      </Form>
    </SettingsSection>
  )
}
