// Space theme pieces: the photo-and-quote home screen, the live Mars readout, and the photo backdrop
// used by the sign-in pages.

import { useEffect, useState } from 'react'
import { marsDistanceKm, signalDelay, TRANSMISSIONS } from '../lib/space'
import { formatInt } from '../lib/util'
import { ChevronIcon, OrbitIcon } from './icons'

const PERIOD_S = 12

function useNow(intervalMs = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [intervalMs])
  return now
}

/** "MARS · 202,148,733 KM · 11 MIN 14 S DELAY", updated every second. */
export function MarsTelemetry({ className = '', compact = false }: { className?: string; compact?: boolean }) {
  const km = marsDistanceKm(useNow())
  return (
    <span
      className={`label-mono flex items-center gap-2 tracking-[0.14em] whitespace-nowrap ${className}`}
      title="How far Mars is right now, and how long a radio signal takes to get there. Worked out from the planets' orbits."
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-mars" />
      MARS · {formatInt(Math.round(km))} KM{compact ? '' : ` · ${signalDelay(km)} DELAY`}
    </span>
  )
}

/** One photo filling its positioned parent, with scrims so white text on top stays readable. */
export function PhotoBackdrop({ src, alt, position = '50% 50%' }: { src: string; alt: string; position?: string }) {
  return (
    <>
      <img src={src} alt={alt} className="absolute inset-0 size-full object-cover" style={{ objectPosition: position }} />
      <div
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(90deg, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.3) 55%, rgba(0,0,0,0.45) 100%), linear-gradient(0deg, rgba(0,0,0,0.85) 0%, rgba(0,0,0,0) 32%)',
        }}
      />
    </>
  )
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Rotating NASA photos behind a quote. `step` changes the photo; the parent keeps the index. */
export function useTransmission() {
  const n = TRANSMISSIONS.length
  const [index, setIndex] = useState(0)
  const [tick, setTick] = useState(0)
  const [paused, setPaused] = useState(() => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false)

  useEffect(() => {
    if (paused) return
    const id = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(id)
  }, [paused])

  useEffect(() => {
    if (tick < PERIOD_S) return
    setIndex((i) => (i + 1) % n)
    setTick(0)
  }, [tick, n])

  return {
    index,
    tick,
    paused,
    go: (i: number) => {
      setIndex(((i % n) + n) % n)
      setTick(0)
    },
    togglePause: () => setPaused((p) => !p),
  }
}

/** The photos, stacked and crossfading. Absolutely positioned: put it first inside a `relative isolate` box. */
export function TransmissionPhotos({ index }: { index: number }) {
  return (
    <div aria-hidden className="absolute inset-0 z-0 overflow-hidden bg-black">
      {TRANSMISSIONS.map((t, k) => (
        <img
          key={t.img}
          src={t.img}
          alt=""
          decoding="async"
          className={`hero-photo absolute inset-0 size-full object-cover [object-position:var(--pos-sm)] sm:[object-position:var(--pos)] ${
            t.fit === 'contain' ? 'sm:object-contain' : ''
          }`}
          style={
            {
              '--pos': t.pos,
              '--pos-sm': t.posPhone,
              opacity: k === index ? 1 : 0,
              transform: k === index ? 'scale(1.06)' : 'scale(1)',
            } as React.CSSProperties
          }
        />
      ))}
      <div
        className="absolute inset-0"
        style={{
          background:
            'linear-gradient(90deg, rgba(0,0,0,0.82) 0%, rgba(0,0,0,0.5) 40%, rgba(0,0,0,0) 75%), linear-gradient(0deg, rgba(0,0,0,0.95) 0%, rgba(0,0,0,0.45) 38%, rgba(0,0,0,0) 62%), linear-gradient(180deg, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0) 14%)',
        }}
      />
    </div>
  )
}

const SUGGESTIONS: [string, string][] = [
  ['Plan a Mars base', 'Help me plan a small research base on Mars: power, water, air, habitat, and what the first year looks like.'],
  ['Explain delta-v', 'Explain delta-v like I’m an engineer who has never studied rocketry, with one worked example.'],
  ['Review my code', 'Review this code. Point out bugs first, then anything that would make it simpler:\n\n'],
]

/** The empty-chat screen: quote, controls, photo credit and starter prompts. Sits above TransmissionPhotos. */
export function TransmissionHero({
  state,
  model,
  onPick,
  notice,
}: {
  state: ReturnType<typeof useTransmission>
  model: string
  onPick: (text: string) => void
  notice?: React.ReactNode
}) {
  const { index, tick, paused, go, togglePause } = state
  const t = TRANSMISSIONS[index]
  const n = TRANSMISSIONS.length
  const ctl = 'grid size-11 shrink-0 place-items-center border border-fg/55 bg-black/30 text-fg transition-colors hover:bg-fg hover:text-bg'

  return (
    <div className="relative z-10 flex min-h-full flex-col justify-end px-5 pt-8 pb-6 sm:px-12">
      <div className="max-w-3xl space-y-6">
        <div className="label-mono flex flex-wrap items-center gap-x-4 gap-y-1 text-fg/85">
          <span className="flex items-center gap-2">
            <OrbitIcon width={14} height={14} className="text-earth" />
            {model ? `ONLINE · ${model}` : 'QWENTUCKY'}
          </span>
          <span>
            TRANSMISSION {pad(index + 1)} / {pad(n)}
          </span>
        </div>
        <blockquote aria-live="polite" className="space-y-5">
          <p className="font-display text-[40px] leading-[1.02] font-semibold text-balance text-fg uppercase [text-shadow:0_2px_24px_rgba(0,0,0,0.5)] sm:text-5xl lg:text-6xl">
            {t.quote}
          </p>
          <footer className="font-mono text-xs tracking-[0.16em] text-fg/90 uppercase sm:text-[13px]">— {t.by}</footer>
        </blockquote>
      </div>

      <div className="mt-7 flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex items-center gap-2 sm:gap-3">
          <button type="button" aria-label="Previous quote" onClick={() => go(index - 1)} className={ctl}>
            <ChevronIcon width={18} height={18} className="rotate-180" />
          </button>
          <div className="flex gap-1 sm:gap-1.5">
            {TRANSMISSIONS.map((x, k) => (
              <button
                key={x.img}
                type="button"
                aria-label={`Show quote ${k + 1}`}
                aria-current={k === index ? 'true' : undefined}
                onClick={() => go(k)}
                className="group flex h-11 w-5 items-center sm:w-8"
              >
                <span className="relative block h-0.5 w-full overflow-hidden bg-fg/30 group-hover:bg-fg/55">
                  <span
                    className="absolute inset-y-0 left-0 bg-fg"
                    style={{
                      width: k < index ? '100%' : k === index ? `${(tick / PERIOD_S) * 100}%` : '0%',
                      transition: k === index && tick > 0 ? 'width 1s linear' : 'none',
                    }}
                  />
                </span>
              </button>
            ))}
          </div>
          <button type="button" aria-label="Next quote" onClick={() => go(index + 1)} className={ctl}>
            <ChevronIcon width={18} height={18} />
          </button>
          <button type="button" aria-label={paused ? 'Play quotes' : 'Pause quotes'} aria-pressed={paused} onClick={togglePause} className={ctl}>
            {paused ? (
              <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
                <path d="M7 4l13 8-13 8z" fill="currentColor" />
              </svg>
            ) : (
              <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden>
                <path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor" />
              </svg>
            )}
          </button>
        </div>
        <span className="label-mono max-w-md text-[10px] leading-relaxed tracking-[0.14em] text-fg/75 sm:text-right sm:text-[11px]">PHOTO · {t.credit}</span>
      </div>

      {notice && <div className="mt-6">{notice}</div>}

      <div className="mt-8 flex flex-wrap justify-center gap-2">
        {SUGGESTIONS.map(([label, prompt]) => (
          <button
            key={label}
            type="button"
            onClick={() => onPick(prompt)}
            className="h-11 border border-fg/35 bg-black/55 px-4 text-xs font-semibold tracking-[0.18em] text-fg/90 uppercase transition-colors hover:border-fg hover:text-fg"
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}
