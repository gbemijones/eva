import type { EvaApi } from '../preload'

declare global {
  interface Window {
    eva: EvaApi
  }
}
