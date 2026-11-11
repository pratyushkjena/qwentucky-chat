// The space theme: NASA photos with quotes for the empty chat, plus live Earth–Mars numbers for the header.
// Photos are NASA's (public domain), resized and saved in public/space/.

export interface Transmission {
  img: string
  alt: string
  /** How the photo fills a wide screen. Planet disks sit to the right; horizon shots fill the frame. */
  fit: 'cover' | 'contain'
  /** object-position on wide screens / on phones. */
  pos: string
  posPhone: string
  quote: string
  by: string
  credit: string
}

// Every quote has been checked against its source.
export const TRANSMISSIONS: Transmission[] = [
  {
    img: '/space/earth-epic-dscovr.jpg',
    alt: 'The full Earth, Africa and Europe in sunlight, seen from a million miles away',
    fit: 'contain',
    pos: 'right -120px top 0px',
    posPhone: '50% 30%',
    quote: 'We came all this way to explore the Moon, and the most important thing is that we discovered the Earth.',
    by: 'Bill Anders, Apollo 8',
    credit: 'Earth from a million miles · DSCOVR EPIC · 6 Jul 2015 · NASA',
  },
  {
    img: '/space/aurora-limb-iss.jpg',
    alt: 'Aurora glowing green over the curve of the Earth under a field of stars',
    fit: 'cover',
    pos: '50% 100%',
    posPhone: '45% 100%',
    quote: 'I can’t think of anything more exciting than going out there and being among the stars.',
    by: 'Elon Musk',
    credit: 'Aurora australis over the Indian Ocean · ISS · 13 Apr 2020 · NASA',
  },
  {
    img: '/space/mars-globe-viking.jpg',
    alt: 'Mars from orbit, the Valles Marineris canyon across its face',
    fit: 'contain',
    pos: 'right -120px top 0px',
    posPhone: '50% 30%',
    quote: 'I would like to die on Mars. Just not on impact.',
    by: 'Elon Musk, SXSW 2013',
    credit: 'Mars, Valles Marineris hemisphere · Viking Orbiter mosaic · NASA/JPL/USGS',
  },
  {
    img: '/space/starship-from-iss.jpg',
    alt: 'The exhaust trail of a Starship launch over the Gulf coast, seen from orbit',
    fit: 'cover',
    pos: '50% 50%',
    posPhone: '52% 40%',
    quote: 'We need to become an interplanetary species. It’s very exciting.',
    by: 'The Qwentucky crew',
    credit: 'Starship Flight 6, seen from the ISS · 19 Nov 2024 · NASA / Don Pettit',
  },
  {
    img: '/space/orbital-sunrise-iss.jpg',
    alt: 'The Sun rising over the thin layered atmosphere of the Earth, seen from orbit',
    fit: 'cover',
    pos: '50% 40%',
    posPhone: '65% 30%',
    quote: 'Learn to sell. Learn to build. If you can do both, you will be unstoppable.',
    by: 'Naval Ravikant',
    credit: 'Sunrise over Earth’s limb · ISS Expedition 28 · 11 Jun 2011 · NASA',
  },
  {
    img: '/space/earthset-artemis2.jpg',
    alt: 'The Earth setting behind the cratered horizon of the Moon',
    fit: 'cover',
    pos: '50% 55%',
    posPhone: '50% 50%',
    quote: 'Earth is the cradle of humanity, but one cannot live in the cradle forever.',
    by: 'Konstantin Tsiolkovsky, 1911',
    credit: 'Earthset from Orion · Artemis II · 6 Apr 2026 · NASA',
  },
  {
    img: '/space/pale-blue-dot.jpg',
    alt: 'A faint blue speck of Earth inside a beam of scattered sunlight',
    fit: 'cover',
    pos: '50% 50%',
    posPhone: '55% 50%',
    quote: 'Look again at that dot. That’s here. That’s home. That’s us.',
    by: 'Carl Sagan, Pale Blue Dot',
    credit: 'Pale Blue Dot · Voyager 1, 6 billion km out · 1990, remastered 2020 · NASA/JPL-Caltech',
  },
]

export const AURORA_PHOTO = '/space/aurora-limb-iss.jpg'

const AU_KM = 149597870.7
const LIGHT_KM_S = 299792.458

// JPL's approximate Keplerian elements (1800–2050): a, e, I, L, long. perihelion, long. node, then rates per century.
const EARTH = [1.00000261, 0.01671123, -0.00001531, 100.46457166, 102.93768193, 0, 0.00000562, -0.00004392, -0.01294668, 35999.37244981, 0.32327364, 0]
const MARS = [1.52371034, 0.0933941, 1.84969142, -4.55343205, -23.94362959, 49.55953891, 0.00001847, 0.00007882, -0.00813131, 19140.30268499, 0.44441088, -0.29257343]

function helio(el: number[], T: number): [number, number, number] {
  const rad = Math.PI / 180
  const a = el[0] + el[6] * T
  const e = el[1] + el[7] * T
  const I = (el[2] + el[8] * T) * rad
  const L = el[3] + el[9] * T
  const w = el[4] + el[10] * T
  const O = el[5] + el[11] * T
  const M = ((L - w) % 360) * rad
  const om = (w - O) * rad
  const Om = O * rad
  let E = M + e * Math.sin(M)
  for (let k = 0; k < 8; k++) E -= (E - e * Math.sin(E) - M) / (1 - e * Math.cos(E))
  const x = a * (Math.cos(E) - e)
  const y = a * Math.sqrt(1 - e * e) * Math.sin(E)
  const [co, so, cO, sO, cI, sI] = [Math.cos(om), Math.sin(om), Math.cos(Om), Math.sin(Om), Math.cos(I), Math.sin(I)]
  return [
    (co * cO - so * sO * cI) * x + (-so * cO - co * sO * cI) * y,
    (co * sO + so * cO * cI) * x + (-so * sO + co * cO * cI) * y,
    so * sI * x + co * sI * y,
  ]
}

const julianDay = (ms: number) => ms / 86400000 + 2440587.5

/** Distance from Earth to Mars right now, in km (good to about 1%). */
export function marsDistanceKm(ms = Date.now()): number {
  const T = (julianDay(ms) - 2451545) / 36525
  const p = helio(EARTH, T)
  const q = helio(MARS, T)
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) * AU_KM
}

/** One-way radio delay to Mars, e.g. "11 MIN 14 S". */
export function signalDelay(km: number): string {
  const s = Math.round(km / LIGHT_KM_S)
  return `${Math.floor(s / 60)} MIN ${String(s % 60).padStart(2, '0')} S`
}

/** Mars Sol Date (Allison & McEwen): days on Mars since 29 Dec 1873. */
export function marsSolDate(ms = Date.now()): number {
  return Math.floor((julianDay(ms) + 69.184 / 86400 - 2405522.0028779) / 1.0274912517)
}

/** "WED 11 NOV 2026" */
export function missionDate(ms: number): string {
  return new Date(ms)
    .toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
    .replace(/,/g, '')
    .toUpperCase()
}
