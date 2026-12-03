import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

const ID_CHARS = '0123456789abcdefghijklmnopqrstuvwxyz'

/** `length` random characters 0-9a-z from the system's cryptographic generator. Use this for ids and keys, never Math.random(). */
export function randomSuffix(length: number): string {
  let text = ''
  while (text.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length - text.length))) {
      // 252 = 7 × 36: the bytes above it would make the first four characters more likely than the rest.
      if (byte < 252) text += ID_CHARS[byte % 36]
    }
  }
  return text
}

/** `bytes` random bytes from the system's cryptographic generator, as lowercase hex. */
export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Kollisionssikkert ID (timestamp + tilfældigt suffiks) — brug ALTID denne frem for rå Date.now() i loops. */
export function newId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${randomSuffix(6)}`
}

/** Giver kontrollen tilbage til browserens event loop et øjeblik, så UI'et (klik, scroll, animationer) forbliver responsivt under tunge synkrone loops. */
export function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

let particleIdCounter = 0
/** Monotont stigende numerisk id til kortlivede visuelle elementer (partikler, projektiler i spillene) — undgår kollisioner fra `Date.now() + Math.random()` når flere spawner i samme millisekund. */
export function nextParticleId(): number {
  particleIdCounter += 1
  return particleIdCounter
}
