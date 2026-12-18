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
import { t } from 'i18next'

/** Keep the pre-React splash until the first page (including error pages) commits. */
export function watchFirstPage(root: HTMLElement): void {
  const splash = document.querySelector<HTMLElement>('#stolas-splash')
  if (!splash) return

  const label = splash.querySelector('.splash-caption span')
  if (label) label.textContent = t('Loading')

  const observer = new MutationObserver(() => {
    if (!root.firstElementChild) return
    // The home route mounts its header before it knows which content to show.
    if (root.querySelector('[data-startup-pending]')) {
      root.inert = true
      return
    }

    observer.disconnect()
    root.inert = false
    splash.inert = true
    if (
      !splash.animate ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      splash.remove()
      return
    }
    const fade = splash.animate(
      { opacity: [1, 0] },
      { duration: 180, easing: 'ease-out', fill: 'forwards' }
    )
    const dismiss = () => splash.remove()
    fade.addEventListener('finish', dismiss)
    fade.addEventListener('cancel', dismiss)
  })
  observer.observe(root, { childList: true, subtree: true })
}

export function applyFaviconToDom(url: string) {
  if (typeof document === 'undefined' || !url) return
  try {
    const next = new URL(url, window.location.href).href
    const existing =
      document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')
    if (existing.length === 1 && existing[0].href === next) return
    const link = document.createElement('link')
    link.rel = 'icon'
    link.href = url
    existing.forEach((l) => l.remove())
    document.head.appendChild(link)
  } catch {
    // Ignore malformed URLs
  }
}
