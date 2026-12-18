/** Video presentation. Every write retains the borrowed frame until completion; teardown stops owned media tracks. */
import type { FrameContentWindow, FrameForwardingFrame } from './api.ts'
import type { ContentState } from './content.ts'
import { contentFrame } from './content.ts'
import { FrameFailureError } from './errors.ts'

/** One mounted media backend's resources. */
export interface MediaPresenter {
  readonly submittedWindow: FrameContentWindow | undefined
  present(frame: FrameForwardingFrame): void | Promise<void>
  resume(): void
  setContent(content: ContentState | undefined): void
  dispose(): void
}

interface VideoTrackGenerator extends MediaStreamTrack { readonly writable: WritableStream<VideoFrame> }

/** Detect Electron < 44 where ImportedSharedTexture lacks RefCountedDeleteOnSequence (Electron PR #53968). */
function usesMainThreadCanvasPresenter(element: HTMLElement): boolean {
  const ua = element.ownerDocument.defaultView?.navigator.userAgent ?? ''
  const match = /\bElectron\/(\d+)\./u.exec(ua)
  return match !== null && Number(match[1]) < 44
}

/**
 * Draw frames synchronously on the renderer main thread into a 2D canvas.
 * Electron 43's `ImportedSharedTexture` is `RefCountedThreadSafe` rather than sequence-affine, so passing a
 * `sharedTexture` `VideoFrame` to `MediaStreamTrackGenerator` lets `VideoFrameCompositor` destroy the last
 * reference off the main thread and crash inside `v8::MicrotasksScope`. Drawing onto a `<canvas>` keeps every
 * `VideoFrame` reference and its `release()` callback on `CrRendererMain`.
 * @param element - Container; its positioned descendants remain above the canvas.
 * @param submitted - Reports the generation painted onto the canvas.
 * @returns Owned canvas display with the same layout and lifecycle contract as the video backend.
 */
export function createCanvasPresenter(
  element: HTMLElement,
  submitted: (generation: number) => void,
): MediaPresenter {
  const canvas = element.ownerDocument.createElement('canvas')
  Object.assign(canvas.style, {
    position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', objectFit: 'fill', pointerEvents: 'none',
  })
  canvas.setAttribute('aria-hidden', 'true')
  const container = element.ownerDocument.createElement('div')
  Object.assign(container.style, {
    position: 'absolute', inset: '0', overflow: 'hidden', borderRadius: 'inherit', pointerEvents: 'none', zIndex: '-1',
  })
  container.setAttribute('aria-hidden', 'true')
  const context = canvas.getContext('2d')
  if (context === null) throw new FrameFailureError('presentation', 'Canvas 2D presentation is unavailable.')
  let disposed = false
  container.append(canvas)
  element.prepend(container)
  let content: ContentState | undefined
  let submittedWindow: FrameContentWindow | undefined
  const place = (): void => {
    const window = submittedWindow ?? content?.windows.at(-1)
    const frame = window === undefined || content === undefined ? undefined : contentFrame(window, content.view)
    canvas.style.width = frame === undefined ? '100%' : `${frame.width}px`
    canvas.style.height = frame === undefined ? '100%' : `${frame.height}px`
    canvas.style.transform = frame === undefined ? '' : `translate(${frame.x}px, ${frame.y}px)`
    canvas.style.objectFit = frame === undefined ? 'fill' : 'contain'
    canvas.style.objectPosition = 'top left'
  }
  return {
    get submittedWindow() { return submittedWindow },
    resume() {},
    setContent(next) {
      content = next
      if (next === undefined) submittedWindow = undefined
      place()
    },
    present({ image, metadata }) {
      if (disposed) return
      const window = content?.windows.find(candidate => candidate.generation === metadata.generation)
      const width = Math.max(1, Math.round(image.displayWidth || image.codedWidth || 1))
      const height = Math.max(1, Math.round(image.displayHeight || image.codedHeight || 1))
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width
        canvas.height = height
      } else {
        context.clearRect(0, 0, width, height)
      }
      context.drawImage(image, 0, 0, width, height)
      submittedWindow = content === undefined ? undefined : window
      place()
      submitted(metadata.generation)
    },
    dispose() {
      if (disposed) return
      disposed = true
      canvas.width = 0
      canvas.height = 0
      container.remove()
    },
  }
}

/** Create a Chromium video display inside the placeholder.
 * @param element - Container; its positioned descendants remain above the media.
 * @param failure - Receives media playback failure while this backend is active.
 * @param submitted - Reports the generation accepted by the video track.
 * @returns Owned media display, released on backend switch or unmount.
 */
export function createMediaPresenter(
  element: HTMLElement, failure: (error: Error) => void,
  submitted: (generation: number) => void,
): MediaPresenter {
  if (usesMainThreadCanvasPresenter(element)) {
    return createCanvasPresenter(element, submitted)
  }
  const video = element.ownerDocument.createElement('video')
  Object.assign(video.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', objectFit: 'fill', pointerEvents: 'none' })
  video.setAttribute('aria-hidden', 'true')
  const container = element.ownerDocument.createElement('div')
  Object.assign(container.style, { position: 'absolute', inset: '0', overflow: 'hidden', borderRadius: 'inherit', pointerEvents: 'none', zIndex: '-1' })
  container.setAttribute('aria-hidden', 'true')
  const Generator = (globalThis as { MediaStreamTrackGenerator?: new (options: { kind: 'video' }) => VideoTrackGenerator }).MediaStreamTrackGenerator
  if (Generator === undefined) throw new FrameFailureError('presentation', 'Video presentation requires MediaStreamTrackGenerator.')
  const track = new Generator({ kind: 'video' })
  const writer = track.writable.getWriter()
  let disposed = false
  video.autoplay = true
  video.muted = true
  video.playsInline = true
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    track.stop()
    video.pause()
    video.srcObject = null
    container.remove()
    void writer.abort().catch((error: unknown) => { console.error('Frame video writer teardown failed', error) })
  }
  const resume = (): void => {
    if (!video.paused || !video.isConnected) return
    void video.play().catch((error: unknown) => {
      // Removing a tab's DOM can interrupt play before the first frame arrives.
      if (!disposed && !(error instanceof DOMException && error.name === 'AbortError'))
        failure(new FrameFailureError('presentation', error instanceof Error ? error.message : String(error)))
    })
  }
  try {
    video.srcObject = new MediaStream([track])
    container.append(video); element.prepend(container)
    resume()
  } catch (error) { dispose(); throw error }
  let content: ContentState | undefined
  let submittedWindow: FrameContentWindow | undefined
  const place = (): void => {
    const window = submittedWindow ?? content?.windows.at(-1)
    const frame = window === undefined || content === undefined ? undefined : contentFrame(window, content.view)
    video.style.width = frame === undefined ? '100%' : `${frame.width}px`
    video.style.height = frame === undefined ? '100%' : `${frame.height}px`
    video.style.transform = frame === undefined ? '' : `translate(${frame.x}px, ${frame.y}px)`
    // Chromium can still display the preceding image after a track write completes.
    video.style.objectFit = frame === undefined ? 'fill' : 'contain'
    video.style.objectPosition = 'top left'
  }
  return {
    get submittedWindow() { return submittedWindow },
    resume,
    setContent(next) {
      content = next
      if (next === undefined) submittedWindow = undefined
      place()
    },
    async present({ image, metadata }) {
      const window = content?.windows.find(candidate => candidate.generation === metadata.generation)
      // The generator consumes its input. A clone leaves the lease's original close with FrameRx.
      const copy = image.clone()
      try {
        await writer.write(copy)
        if (!disposed) {
          submittedWindow = content === undefined ? undefined : window
          place()
          submitted(metadata.generation)
        }
      } catch (error) {
        // Disposal cancels outstanding writes.
        if (!disposed) throw error
      } finally { copy.close() }
    },
    dispose,
  }
}
