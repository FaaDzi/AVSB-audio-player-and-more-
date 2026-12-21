/** Which of the phone's songs is the downloaded copy of which PC song (§139 A8): PC id → phone id. */
const KEY = 'shell.downloads'
let pairs: Record<string, string> | null = null

export function downloadPairs(): Record<string, string> {
  if (!pairs) {
    try { pairs = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string> } catch { pairs = {} }
  }
  return pairs
}
export const downloadedAs = (pcId: string): string | undefined => downloadPairs()[pcId]
export function rememberDownload(pcId: string, phoneId: string) {
  pairs = { ...downloadPairs(), [pcId]: phoneId }
  try { localStorage.setItem(KEY, JSON.stringify(pairs)) } catch { /* full: matched by title and artist instead */ }
}
/** A song's other id on this phone, either way round. */
export const pairOf = (id: string): string | undefined =>
  downloadedAs(id) ?? Object.entries(downloadPairs()).find(([, phone]) => phone === id)?.[0]
