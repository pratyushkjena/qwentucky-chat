import { useEffect } from 'react'
import type { Settings } from '../types'

/** Apply the light/dark/system theme to <html>. */
export function useTheme(theme: Settings['theme']) {
  useEffect(() => {
    const root = document.documentElement
    const apply = (dark: boolean) => {
      root.classList.toggle('dark', dark)
      root.classList.toggle('light', !dark)
    }
    if (theme !== 'system') return apply(theme === 'dark')
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    apply(mq.matches)
    const onChange = (e: MediaQueryListEvent) => apply(e.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [theme])
}
