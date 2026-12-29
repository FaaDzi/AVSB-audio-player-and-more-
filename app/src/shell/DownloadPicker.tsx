// §141: Download asks Original or Small, with what each would take on this phone.
import { useSyncExternalStore } from 'react'
import { bytesAs, closeDownloadPicker, downloadSongs, pickedForDownload, subscribeDownloadPicker, type Quality } from './downloads'
import { sizeLabel, type Track } from './library'
import { Dialog, Icon } from './ui'

const total = (tracks: Track[], q: Quality) => sizeLabel(tracks.reduce((n, t) => n + bytesAs(t, q), 0))

export function DownloadPicker() {
  const tracks = useSyncExternalStore(subscribeDownloadPicker, pickedForDownload)
  if (!tracks) return null
  const formats = [...new Set(tracks.map((t) => t.format.toUpperCase()))]
  const choose = (q: Quality) => { closeDownloadPicker(); downloadSongs(tracks, q) }
  return (
    <Dialog title={tracks.length === 1 ? `Download "${tracks[0].title}"` : `Download ${tracks.length} songs`} onClose={closeDownloadPicker}>
      <div className="ms-dl-cards">
        <button type="button" onClick={() => choose('original')}>
          <Icon name="high_quality" fill size={32} />
          <b>Original</b>
          <span>{formats.length === 1 ? formats[0] : 'Same files as the PC'}</span>
          <strong>{total(tracks, 'original')}</strong>
        </button>
        <button type="button" onClick={() => choose('small')}>
          <Icon name="data_saver_on" fill size={32} />
          <b>Small</b>
          <span>Opus 128 kbps</span>
          <strong>~{total(tracks, 'small')}</strong>
        </button>
      </div>
    </Dialog>
  )
}
